-- Remove the five free assessment creation cap for both independent teachers
-- and institution organizations so educators can create unlimited exams/quizzes.
-- Safe and idempotent to run in Supabase SQL Editor.
BEGIN;

DROP TRIGGER IF EXISTS enforce_free_assessment_trial_limit_on_create ON public.teacher_quizzes;
DROP FUNCTION IF EXISTS public.enforce_free_assessment_trial_limit();

ALTER TABLE public.users
  DROP CONSTRAINT IF EXISTS users_free_assessment_trials_used_check;

ALTER TABLE public.organizations
  DROP CONSTRAINT IF EXISTS organizations_free_assessment_trials_used_check;

NOTIFY pgrst, 'reload schema';
COMMIT;
