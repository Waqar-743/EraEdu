-- Short-answer questions are always teacher-graded and must never be
-- auto-graded by exact text match or marked incorrect at submission time.
-- Preserves migration 036 scheduled remaining-window deadlines and migration
-- 039 weighted question-point totals. Safe and idempotent. Apply after 039.
BEGIN;

CREATE OR REPLACE FUNCTION public.teacher_attempt_action(
  p_student_id uuid,
  p_attempt_id uuid,
  p_action text,
  p_question_id text DEFAULT NULL,
  p_answers jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.quiz_attempts;
  v_attempt_user_id uuid;
  v_attempt_quiz_id uuid;
  v_now timestamptz;
  v_overall_deadline timestamptz;
  v_scheduled_start timestamptz;
  v_scheduled_end timestamptz;
  v_raw_minutes text;
  v_state jsonb;
  v_answer jsonb;
  v_question jsonb;
  v_question_id text;
  v_question_index_text text;
  v_question_index integer;
  v_question_seconds integer;
  v_deadline timestamptz;
  v_selected integer;
  v_is_short boolean;
  v_canonical jsonb;
BEGIN
  IF p_action NOT IN ('read', 'activate', 'answer', 'submit') THEN
    RAISE EXCEPTION 'Invalid teacher exam action';
  END IF;

  SELECT user_id, quiz_id
  INTO v_attempt_user_id, v_attempt_quiz_id
  FROM public.quiz_attempts
  WHERE id = p_attempt_id AND user_id = p_student_id AND topic_id IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam attempt not found';
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtext(v_attempt_user_id::text),
    hashtext(v_attempt_quiz_id::text)
  );

  SELECT * INTO v_attempt
  FROM public.quiz_attempts
  WHERE id = p_attempt_id AND user_id = p_student_id AND topic_id IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam attempt not found';
  END IF;

  v_now := clock_timestamp();
  IF v_attempt.teacher_quiz_snapshot IS NULL THEN
    RAISE EXCEPTION 'Legacy teacher exam attempt requires administrator review';
  END IF;
  IF jsonb_typeof(v_attempt.teacher_quiz_snapshot -> 'questions') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Teacher exam snapshot is invalid';
  END IF;
  IF v_attempt.status <> 'in-progress' THEN
    IF p_action = 'answer' THEN
      RAISE EXCEPTION 'Exam already submitted';
    END IF;
    RETURN to_jsonb(v_attempt) || jsonb_build_object('serverNow', v_now, 'expired', false, 'newlyCompleted', false);
  END IF;

  v_raw_minutes := v_attempt.teacher_quiz_snapshot ->> 'time_limit';
  IF v_raw_minutes ~ '^[0-9]{1,5}$' AND v_raw_minutes::integer BETWEEN 1 AND 10080 THEN
    v_overall_deadline := v_attempt.started_at + make_interval(mins => v_raw_minutes::integer);
    IF NULLIF(v_attempt.teacher_quiz_snapshot ->> 'scheduled_start', '') IS NOT NULL THEN
      BEGIN
        v_scheduled_start := (v_attempt.teacher_quiz_snapshot ->> 'scheduled_start')::timestamptz;
        v_scheduled_end := v_scheduled_start + make_interval(mins => v_raw_minutes::integer);
        v_overall_deadline := LEAST(v_overall_deadline, v_scheduled_end);
      EXCEPTION WHEN OTHERS THEN
        v_scheduled_end := NULL;
      END;
    END IF;
  END IF;

  -- At the overall deadline (including a scheduled exam's global end time for
  -- late joiners), finalize existing saved answers atomically.
  IF v_overall_deadline IS NOT NULL AND v_now >= v_overall_deadline THEN
    RETURN public.finish_teacher_attempt(v_attempt.id, 'time_expired')
      || jsonb_build_object('expired', true, 'overallDeadlineAt', v_overall_deadline);
  END IF;

  v_state := CASE
    WHEN jsonb_typeof(v_attempt.teacher_question_state) = 'object'
      THEN v_attempt.teacher_question_state
    ELSE '{}'::jsonb
  END;

  IF p_action = 'activate' THEN
    v_question_index_text := substring(COALESCE(p_question_id, '') FROM '-q([0-9]{1,6})$');
    IF v_question_index_text IS NULL THEN
      RAISE EXCEPTION 'Question does not belong to this attempt';
    END IF;
    v_question_index := v_question_index_text::integer;
    IF p_question_id <> (v_attempt.quiz_id::text || '-q' || v_question_index::text)
       OR v_question_index < 0
       OR v_question_index >= jsonb_array_length(v_attempt.teacher_quiz_snapshot -> 'questions') THEN
      RAISE EXCEPTION 'Question does not belong to this attempt';
    END IF;
    IF NOT (v_state ? p_question_id) THEN
      v_question := v_attempt.teacher_quiz_snapshot -> 'questions' -> v_question_index;
      v_question_seconds := CASE
        WHEN (v_question ->> 'timeLimit') ~ '^[0-9]{1,5}$'
          AND (v_question ->> 'timeLimit')::integer BETWEEN 1 AND 86400
        THEN (v_question ->> 'timeLimit')::integer
        ELSE 60
      END;
      v_deadline := LEAST(
        v_now + make_interval(secs => v_question_seconds),
        COALESCE(v_overall_deadline, 'infinity'::timestamptz)
      );
      v_state := v_state || jsonb_build_object(
        p_question_id,
        jsonb_build_object('activatedAt', v_now, 'deadlineAt', v_deadline)
      );
      UPDATE public.quiz_attempts
      SET teacher_question_state = v_state
      WHERE id = v_attempt.id
      RETURNING * INTO v_attempt;
    END IF;
  ELSIF p_action = 'answer' THEN
    IF jsonb_typeof(p_answers) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Answers must be an array';
    END IF;
    IF jsonb_array_length(p_answers) > jsonb_array_length(v_attempt.teacher_quiz_snapshot -> 'questions') THEN
      RAISE EXCEPTION 'Too many answers for this exam';
    END IF;
    IF (SELECT COUNT(*) <> COUNT(DISTINCT value ->> 'questionId')
        FROM jsonb_array_elements(p_answers)) THEN
      RAISE EXCEPTION 'Each question can only be answered once';
    END IF;

    FOR v_answer IN SELECT value FROM jsonb_array_elements(p_answers) LOOP
      IF jsonb_typeof(v_answer) <> 'object' THEN
        RAISE EXCEPTION 'Each answer must be an object';
      END IF;
      v_question_id := v_answer ->> 'questionId';
      v_question_index_text := substring(COALESCE(v_question_id, '') FROM '-q([0-9]{1,6})$');
      IF v_question_index_text IS NULL THEN
        RAISE EXCEPTION 'Question does not belong to this attempt';
      END IF;
      v_question_index := v_question_index_text::integer;
      IF v_question_id <> (v_attempt.quiz_id::text || '-q' || v_question_index::text)
         OR v_question_index < 0
         OR v_question_index >= jsonb_array_length(v_attempt.teacher_quiz_snapshot -> 'questions') THEN
        RAISE EXCEPTION 'Question does not belong to this attempt';
      END IF;
      IF NOT (v_state ? v_question_id) THEN
        RAISE EXCEPTION 'Question has not been activated';
      END IF;

      v_question := v_attempt.teacher_quiz_snapshot -> 'questions' -> v_question_index;
      v_is_short := v_question ->> 'questionType' = 'shortAnswer'
        OR CASE
          WHEN jsonb_typeof(v_question -> 'options') = 'array'
            THEN jsonb_array_length(v_question -> 'options')
          ELSE 0
        END = 0;

      IF (v_state -> v_question_id -> 'answer') = v_answer
         OR (
           v_is_short
           AND (v_state -> v_question_id -> 'answer' ->> 'questionType') = 'shortAnswer'
           AND jsonb_typeof(v_answer -> 'selectedAnswer') = 'string'
           AND (v_state -> v_question_id -> 'answer' ->> 'selectedAnswer') IS NOT DISTINCT FROM (v_answer ->> 'selectedAnswer')
         ) THEN
        CONTINUE;
      END IF;
      IF (v_state -> v_question_id ->> 'deadlineAt')::timestamptz <= v_now THEN
        RAISE EXCEPTION 'Question deadline has passed';
      END IF;

      IF v_is_short THEN
        IF jsonb_typeof(v_answer -> 'selectedAnswer') <> 'string' THEN
          RAISE EXCEPTION 'Short-answer responses must be text';
        END IF;
        -- Short-answer questions are always manually graded by the teacher.
        v_canonical := jsonb_build_object(
          'questionId', v_question_id,
          'selectedAnswer', v_answer ->> 'selectedAnswer',
          'isCorrect', NULL,
          'questionType', 'shortAnswer',
          'answerVersion', 2
        );
      ELSE
        IF jsonb_typeof(v_answer -> 'selectedAnswer') = 'null' THEN
          v_canonical := jsonb_build_object(
            'questionId', v_question_id,
            'selectedAnswer', NULL,
            'isCorrect', false,
            'questionType', 'multipleChoice',
            'answerVersion', 2
          );
        ELSIF jsonb_typeof(v_answer -> 'selectedAnswer') = 'number'
          AND (v_answer ->> 'selectedAnswer') ~ '^[0-9]{1,6}$' THEN
          v_selected := (v_answer ->> 'selectedAnswer')::integer;
          IF jsonb_typeof(v_question -> 'options') <> 'array'
             OR COALESCE(v_question ->> 'correctAnswer', '') !~ '^[0-9]{1,6}$'
             OR v_selected < 0
             OR v_selected >= jsonb_array_length(v_question -> 'options')
             OR (v_question ->> 'correctAnswer')::integer >= jsonb_array_length(v_question -> 'options') THEN
            RAISE EXCEPTION 'Selected option is out of range';
          END IF;
          v_canonical := jsonb_build_object(
            'questionId', v_question_id,
            'selectedAnswer', v_selected,
            'isCorrect', v_selected = (v_question ->> 'correctAnswer')::integer,
            'questionType', 'multipleChoice',
            'answerVersion', 2
          );
        ELSE
          RAISE EXCEPTION 'Selected option is out of range';
        END IF;
      END IF;
      v_state := jsonb_set(v_state, ARRAY[v_question_id, 'answer'], v_canonical, true);
    END LOOP;

    UPDATE public.quiz_attempts
    SET teacher_question_state = v_state
    WHERE id = v_attempt.id
    RETURNING * INTO v_attempt;
  ELSIF p_action = 'submit' THEN
    RETURN public.finish_teacher_attempt(v_attempt.id, 'student');
  END IF;

  RETURN to_jsonb(v_attempt) || jsonb_build_object(
    'serverNow', v_now,
    'overallDeadlineAt', v_overall_deadline,
    'expired', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_teacher_attempt(
  p_attempt_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt public.quiz_attempts;
  v_attempt_user_id uuid;
  v_attempt_quiz_id uuid;
  v_answers jsonb;
  v_score integer;
  v_max_score integer;
  v_now timestamptz;
BEGIN
  IF p_reason NOT IN ('student', 'time_expired', 'excessive_violations') THEN
    RAISE EXCEPTION 'Invalid exam completion reason';
  END IF;

  SELECT user_id, quiz_id
  INTO v_attempt_user_id, v_attempt_quiz_id
  FROM public.quiz_attempts
  WHERE id = p_attempt_id AND topic_id IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam attempt not found';
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtext(v_attempt_user_id::text),
    hashtext(v_attempt_quiz_id::text)
  );

  SELECT * INTO v_attempt
  FROM public.quiz_attempts
  WHERE id = p_attempt_id AND topic_id IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam attempt not found';
  END IF;
  v_now := clock_timestamp();
  IF v_attempt.teacher_quiz_snapshot IS NULL THEN
    RAISE EXCEPTION 'Legacy teacher exam attempt requires administrator review';
  END IF;
  IF jsonb_typeof(v_attempt.teacher_quiz_snapshot -> 'questions') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Teacher exam snapshot is invalid';
  END IF;
  IF v_attempt.status <> 'in-progress' THEN
    RETURN to_jsonb(v_attempt) || jsonb_build_object('serverNow', v_now, 'newlyCompleted', false);
  END IF;

  SELECT
    COALESCE(jsonb_agg(answer ORDER BY question_index), '[]'::jsonb),
    COALESCE(SUM(CASE
      WHEN NOT is_short_answer AND COALESCE(answer ->> 'isCorrect', 'false') = 'true'
      THEN question_points
      ELSE 0
    END), 0)::integer,
    COALESCE(SUM(question_points), 0)::integer
  INTO v_answers, v_score, v_max_score
  FROM (
    SELECT
      ordinality - 1 AS question_index,
      (
        item ->> 'questionType' = 'shortAnswer'
        OR CASE
          WHEN jsonb_typeof(item -> 'options') = 'array'
            THEN jsonb_array_length(item -> 'options')
          ELSE 0
        END = 0
      ) AS is_short_answer,
      CASE
        WHEN (item ->> 'points') ~ '^[0-9]{1,4}$' AND (item ->> 'points')::integer BETWEEN 1 AND 1000
        THEN (item ->> 'points')::integer
        ELSE 1
      END AS question_points,
      CASE
        WHEN (
          item ->> 'questionType' = 'shortAnswer'
          OR CASE
            WHEN jsonb_typeof(item -> 'options') = 'array'
              THEN jsonb_array_length(item -> 'options')
            ELSE 0
          END = 0
        ) THEN
          jsonb_build_object(
            'questionId', v_attempt.quiz_id::text || '-q' || (ordinality - 1)::text,
            'selectedAnswer', COALESCE(
              v_attempt.teacher_question_state
                -> (v_attempt.quiz_id::text || '-q' || (ordinality - 1)::text)
                -> 'answer'
                -> 'selectedAnswer',
              'null'::jsonb
            ),
            'isCorrect', NULL,
            'questionType', 'shortAnswer',
            'answerVersion', 2
          )
        ELSE
          COALESCE(
            v_attempt.teacher_question_state
              -> (v_attempt.quiz_id::text || '-q' || (ordinality - 1)::text)
              -> 'answer',
            jsonb_build_object(
              'questionId', v_attempt.quiz_id::text || '-q' || (ordinality - 1)::text,
              'selectedAnswer', NULL,
              'isCorrect', false,
              'questionType', 'multipleChoice',
              'answerVersion', 2
            )
          )
      END AS answer
    FROM jsonb_array_elements(v_attempt.teacher_quiz_snapshot -> 'questions')
      WITH ORDINALITY AS question(item, ordinality)
  ) AS materialized_answers;

  UPDATE public.quiz_attempts
  SET status = 'completed',
      completed_at = v_now,
      answers = v_answers,
      score = COALESCE(v_score, 0),
      max_score = COALESCE(v_max_score, 0),
      total_questions = jsonb_array_length(v_attempt.teacher_quiz_snapshot -> 'questions'),
      auto_submitted = p_reason <> 'student',
      submission_reason = p_reason,
      teacher_answers_finalized_at = v_now
  WHERE id = v_attempt.id AND status = 'in-progress'
  RETURNING * INTO v_attempt;

  RETURN to_jsonb(v_attempt) || jsonb_build_object('serverNow', v_now, 'newlyCompleted', true);
END;
$$;

REVOKE ALL ON FUNCTION public.finish_teacher_attempt(uuid, text),
  public.teacher_attempt_action(uuid, uuid, text, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.teacher_attempt_action(uuid, uuid, text, text, jsonb)
  TO service_role;

COMMENT ON FUNCTION public.finish_teacher_attempt(uuid, text) IS
  'Finalize a teacher-code exam attempt: auto-scores multiple-choice questions by points and leaves short-answer questions pending manual teacher grading (isCorrect = null).';

NOTIFY pgrst, 'reload schema';
COMMIT;
