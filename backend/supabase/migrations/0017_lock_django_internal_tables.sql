BEGIN;

-- Django stores its own tables (auth_user with password hashes, sessions,
-- kiosk device secrets, the database cache holding password-reset OTPs, ...)
-- in the same public schema that Supabase exposes through its REST API.
-- Enable RLS with no policies and revoke client grants so the anon and
-- authenticated roles cannot read them. Django connects as the table owner,
-- which bypasses RLS, so the backend is unaffected.
--
-- Run this after every `python manage.py migrate` / `createcachetable` that
-- adds new Django tables; it is safe to re-run.
DO $$
DECLARE
    tbl record;
BEGIN
    FOR tbl IN
        SELECT schemaname, tablename
        FROM pg_tables
        WHERE schemaname = 'public'
          AND (
              tablename LIKE 'auth\_%'
              OR tablename LIKE 'django\_%'
              OR tablename LIKE 'accounts\_%'
          )
    LOOP
        EXECUTE format(
            'ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY',
            tbl.schemaname,
            tbl.tablename
        );
        EXECUTE format(
            'REVOKE ALL ON %I.%I FROM anon, authenticated',
            tbl.schemaname,
            tbl.tablename
        );
    END LOOP;
END $$;

COMMIT;
