-- Add per-question points (1..1000, default 1) to public.questions and update
-- start_teacher_attempt / finish_teacher_attempt so teacher-code exams total
-- per-question points into score and max_score while tracking total_questions.
-- Safe and idempotent. Apply after 034.
BEGIN;

ALTER TABLE public.questions
  ADD COLUMN IF NOT EXISTS points INTEGER NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.questions'::regclass
      AND conname = 'questions_points_check'
  ) THEN
    ALTER TABLE public.questions
      ADD CONSTRAINT questions_points_check CHECK (points BETWEEN 1 AND 1000);
  END IF;
END $$;

REVOKE ALL PRIVILEGES (points) ON TABLE public.questions FROM PUBLIC, anon, authenticated;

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
  v_max_score integer;
BEGIN
  -- Serialize starts with finalization for this exact student/exam pair.
  -- The partial unique index alone is not sufficient when a final submit
  -- races a second-tab start.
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
  -- Take the timestamp only after any quiz-row lock wait. That timestamp is
  -- the authoritative attempt start and overall-deadline origin.
  v_now := clock_timestamp();
  IF v_quiz.scheduled_start IS NOT NULL AND v_quiz.scheduled_start > v_now THEN
    RAISE EXCEPTION 'Exam has not started';
  END IF;
  IF jsonb_typeof(v_quiz.questions) IS DISTINCT FROM 'array' OR jsonb_array_length(v_quiz.questions) = 0 THEN
    RAISE EXCEPTION 'Exam has no questions';
  END IF;
  -- Code exams require course membership, independently of catalog publication.
  -- Keep the course join: a dangling course reference must still fail closed.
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

  SELECT COALESCE(SUM(
    CASE
      WHEN (q ->> 'points') ~ '^[0-9]{1,4}$' AND (q ->> 'points')::integer BETWEEN 1 AND 1000
      THEN (q ->> 'points')::integer
      ELSE 1
    END
  )::integer, jsonb_array_length(v_quiz.questions))
  INTO v_max_score
  FROM jsonb_array_elements(v_quiz.questions) AS q;

  INSERT INTO public.quiz_attempts (
    user_id, quiz_id, started_at, status, max_score, total_questions,
    teacher_quiz_snapshot, teacher_question_state
  ) VALUES (
    p_student_id, p_quiz_id, v_now, 'in-progress',
    v_max_score, jsonb_array_length(v_quiz.questions), to_jsonb(v_quiz), '{}'::jsonb
  )
  ON CONFLICT (user_id, quiz_id)
    WHERE topic_id IS NULL AND status = 'in-progress'
  DO UPDATE SET id = public.quiz_attempts.id
  RETURNING * INTO v_attempt;

  RETURN to_jsonb(v_attempt) || jsonb_build_object('serverNow', v_now);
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
    COALESCE(SUM(CASE WHEN COALESCE(answer ->> 'isCorrect', 'false') = 'true' THEN question_points ELSE 0 END), 0)::integer,
    COALESCE(SUM(question_points), 0)::integer
  INTO v_answers, v_score, v_max_score
  FROM (
    SELECT
      ordinality - 1 AS question_index,
      CASE
        WHEN (item ->> 'points') ~ '^[0-9]{1,4}$' AND (item ->> 'points')::integer BETWEEN 1 AND 1000
        THEN (item ->> 'points')::integer
        ELSE 1
      END AS question_points,
      COALESCE(
        v_attempt.teacher_question_state
          -> (v_attempt.quiz_id::text || '-q' || (ordinality - 1)::text)
          -> 'answer',
        jsonb_build_object(
          'questionId', v_attempt.quiz_id::text || '-q' || (ordinality - 1)::text,
          'selectedAnswer', NULL,
          'isCorrect', false,
          'questionType', CASE
            WHEN item ->> 'questionType' = 'shortAnswer'
              OR CASE
                WHEN jsonb_typeof(item -> 'options') = 'array'
                  THEN jsonb_array_length(item -> 'options')
                ELSE 0
              END = 0
            THEN 'shortAnswer'
            ELSE 'multipleChoice'
          END,
          'answerVersion', 2
        )
      ) AS answer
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
  public.start_teacher_attempt(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_teacher_attempt(uuid, uuid) TO service_role;

COMMENT ON FUNCTION public.start_teacher_attempt(uuid, uuid) IS
  'Start/resume a teacher-code exam for an enrolled student; course catalog publication is independent and max_score totals per-question points.';
NOTIFY pgrst, 'reload schema';
COMMIT;
