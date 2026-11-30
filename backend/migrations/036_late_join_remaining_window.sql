-- Allow students to join an in-progress scheduled exam at any time until the
-- scheduled exam window closes, while capping their attempt and per-question
-- deadlines to the remaining time in that scheduled window.
-- Apply after 027 / 034.
BEGIN;

CREATE OR REPLACE FUNCTION public.start_teacher_attempt(
  p_student_id uuid,
  p_quiz_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_quiz public.teacher_quizzes;
  v_attempt public.quiz_attempts;
  v_now timestamptz;
  v_window_seconds integer;
  v_scheduled_end timestamptz;
  v_overall_deadline timestamptz;
  v_has_active boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtext(p_student_id::text),
    hashtext(p_quiz_id::text)
  );

  IF NOT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = p_student_id AND role = 'student' AND COALESCE(is_suspended, false) = false
  ) THEN
    RAISE EXCEPTION 'Student account is unavailable';
  END IF;

  SELECT * INTO v_quiz
  FROM public.teacher_quizzes
  WHERE id = p_quiz_id
  FOR UPDATE;
  IF NOT FOUND OR v_quiz.is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'Exam is unavailable';
  END IF;

  v_now := clock_timestamp();
  IF v_quiz.scheduled_start IS NOT NULL AND v_quiz.scheduled_start > v_now THEN
    RAISE EXCEPTION 'Exam has not started';
  END IF;
  IF jsonb_typeof(v_quiz.questions) IS DISTINCT FROM 'array' OR jsonb_array_length(v_quiz.questions) = 0 THEN
    RAISE EXCEPTION 'Exam has no questions';
  END IF;

  -- Compute overall exam duration in seconds (explicit time_limit minutes, or sum of question seconds).
  IF v_quiz.time_limit IS NOT NULL AND v_quiz.time_limit > 0 THEN
    v_window_seconds := v_quiz.time_limit * 60;
  ELSE
    SELECT GREATEST(60, COALESCE(SUM(
      CASE
        WHEN (q ->> 'timeLimit') ~ '^[0-9]{1,5}$' AND (q ->> 'timeLimit')::integer BETWEEN 1 AND 86400
        THEN (q ->> 'timeLimit')::integer
        ELSE 60
      END
    )::integer, 1800))
    INTO v_window_seconds
    FROM jsonb_array_elements(v_quiz.questions) AS q;
  END IF;

  IF v_quiz.scheduled_start IS NOT NULL THEN
    v_scheduled_end := v_quiz.scheduled_start + make_interval(secs => v_window_seconds);
  END IF;

  IF v_quiz.course_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.courses course_row
    JOIN public.enrollments enrollment ON enrollment.course_id = course_row.id
    WHERE course_row.id = v_quiz.course_id
      AND enrollment.user_id = p_student_id
  ) THEN
    RAISE EXCEPTION 'Course access is unavailable';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.quiz_attempts
    WHERE user_id = p_student_id AND quiz_id = p_quiz_id
      AND topic_id IS NULL AND status = 'completed'
  ) THEN
    RAISE EXCEPTION 'You have already submitted this exam';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.quiz_attempts
    WHERE user_id = p_student_id AND quiz_id = p_quiz_id
      AND topic_id IS NULL AND status = 'in-progress'
  ) INTO v_has_active;

  -- Allow late joiners anytime while the scheduled window is still open; only
  -- reject new starts once the global window has fully closed.
  IF v_scheduled_end IS NOT NULL AND v_now >= v_scheduled_end AND NOT v_has_active THEN
    RAISE EXCEPTION 'Exam has expired';
  END IF;

  INSERT INTO public.quiz_attempts (
    user_id, quiz_id, started_at, status, max_score,
    teacher_quiz_snapshot, teacher_question_state
  ) VALUES (
    p_student_id, p_quiz_id, v_now, 'in-progress',
    jsonb_array_length(v_quiz.questions), to_jsonb(v_quiz), '{}'::jsonb
  )
  ON CONFLICT (user_id, quiz_id)
    WHERE topic_id IS NULL AND status = 'in-progress'
  DO UPDATE SET id = public.quiz_attempts.id
  RETURNING * INTO v_attempt;

  v_overall_deadline := LEAST(
    v_attempt.started_at + make_interval(secs => v_window_seconds),
    COALESCE(v_scheduled_end, 'infinity'::timestamptz)
  );

  RETURN to_jsonb(v_attempt) || jsonb_build_object(
    'serverNow', v_now,
    'overallDeadlineAt', v_overall_deadline
  );
END;
$$;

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
  v_expected text;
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
      IF (v_state -> v_question_id -> 'answer') = v_answer THEN
        CONTINUE;
      END IF;
      IF (v_state -> v_question_id ->> 'deadlineAt')::timestamptz <= v_now THEN
        RAISE EXCEPTION 'Question deadline has passed';
      END IF;

      v_question := v_attempt.teacher_quiz_snapshot -> 'questions' -> v_question_index;
      v_is_short := v_question ->> 'questionType' = 'shortAnswer'
        OR CASE
          WHEN jsonb_typeof(v_question -> 'options') = 'array'
            THEN jsonb_array_length(v_question -> 'options')
          ELSE 0
        END = 0;
      IF v_is_short THEN
        IF jsonb_typeof(v_answer -> 'selectedAnswer') <> 'string' THEN
          RAISE EXCEPTION 'Short-answer responses must be text';
        END IF;
        v_expected := lower(btrim(COALESCE(v_question ->> 'answerText', '')));
        v_canonical := jsonb_build_object(
          'questionId', v_question_id,
          'selectedAnswer', v_answer ->> 'selectedAnswer',
          'isCorrect', length(btrim(v_answer ->> 'selectedAnswer')) > 0
            AND v_expected <> ''
            AND lower(btrim(v_answer ->> 'selectedAnswer')) = v_expected,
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

REVOKE ALL ON FUNCTION public.start_teacher_attempt(uuid, uuid),
  public.teacher_attempt_action(uuid, uuid, text, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_teacher_attempt(uuid, uuid),
  public.teacher_attempt_action(uuid, uuid, text, text, jsonb)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
