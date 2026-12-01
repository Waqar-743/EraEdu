-- Revoke direct browser-role grants on optional legacy stripe_webhook_events table
-- and lock search_path on assessment_history_protection_ready() to clear Supabase
-- Security Advisor warnings. Safe and idempotent.
BEGIN;

DO $$
DECLARE
  column_list text;
BEGIN
  IF to_regclass('public.stripe_webhook_events') IS NOT NULL THEN
    ALTER TABLE public.stripe_webhook_events ENABLE ROW LEVEL SECURITY;
    REVOKE ALL PRIVILEGES ON TABLE public.stripe_webhook_events FROM PUBLIC, anon, authenticated;

    SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum)
    INTO column_list
    FROM pg_attribute
    WHERE attrelid = 'public.stripe_webhook_events'::regclass
      AND attnum > 0
      AND NOT attisdropped;

    IF column_list IS NOT NULL THEN
      EXECUTE format(
        'REVOKE ALL PRIVILEGES (%s) ON TABLE public.stripe_webhook_events FROM PUBLIC, anon, authenticated',
        column_list
      );
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.stripe_webhook_events TO service_role;
    END IF;
  END IF;

  IF to_regprocedure('public.assessment_history_protection_ready()') IS NOT NULL THEN
    ALTER FUNCTION public.assessment_history_protection_ready() SET search_path = public;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
