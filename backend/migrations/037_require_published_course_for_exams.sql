-- Require a published course (is_published = true) before starting a new
-- teacher-code exam attempt, while preserving active in-progress attempts and
-- completed assessment history if a course is later unpublished.
-- Apply after 036.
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
  v_course_published boolean;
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

  SELECT EXISTS (
    SELECT 1 FROM public.quiz_attempts
    WHERE user_id = p_student_id AND quiz_id = p_quiz_id
      AND topic_id IS NULL AND status = 'in-progress'
  ) INTO v_has_active;

  IF EXISTS (
    SELECT 1 FROM public.quiz_attempts
    WHERE user_id = p_student_id AND quiz_id = p_quiz_id
      AND topic_id IS NULL AND status = 'completed'
  ) THEN
    RAISE EXCEPTION 'You have already submitted this exam';
  END IF;

  IF v_quiz.course_id IS NOT NULL THEN
    SELECT course_row.is_published
    INTO v_course_published
    FROM public.courses course_row
    JOIN public.enrollments enrollment ON enrollment.course_id = course_row.id
    WHERE course_row.id = v_quiz.course_id
      AND enrollment.user_id = p_student_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Course access is unavailable';
    END IF;

    -- Block new exam starts when the course is unpublished; allow resuming an
    -- already active in-progress attempt so students mid-exam aren't cut off.
    IF v_course_published IS DISTINCT FROM true AND NOT v_has_active THEN
      RAISE EXCEPTION 'Course is not published';
    END IF;
  END IF;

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

REVOKE ALL ON FUNCTION public.start_teacher_attempt(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_teacher_attempt(uuid, uuid) TO service_role;

COMMENT ON FUNCTION public.start_teacher_attempt(uuid, uuid) IS
  'Start/resume a teacher-code exam for an enrolled student; requires a published course for new starts and enforces remaining scheduled window.';
NOTIFY pgrst, 'reload schema';
COMMIT;
