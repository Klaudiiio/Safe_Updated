BEGIN;

-- Django's UserProfile model is stored in this same public."user" table, and
-- Django's migrations created it without the username/email columns that the
-- admin dashboard (user?select=...,username) and accounts.utils
-- sync_user_to_supabase() read and write. Without them the dashboard fails
-- with "column user.username does not exist" and every login's Supabase sync
-- is rejected. Columns are nullable so Django's own inserts keep working.
ALTER TABLE public."user" ADD COLUMN IF NOT EXISTS username text;
ALTER TABLE public."user" ADD COLUMN IF NOT EXISTS email text;

-- Backfill from Django's auth_user when it lives in this database.
DO $$
BEGIN
    IF to_regclass('public.auth_user') IS NOT NULL THEN
        UPDATE public."user" AS u
        SET username = a.username,
            email = NULLIF(a.email, '')
        FROM public.auth_user AS a
        WHERE a.id = u.user_id
          AND (u.username IS DISTINCT FROM a.username
               OR u.email IS DISTINCT FROM NULLIF(a.email, ''));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS user_username_idx ON public."user" (username);

-- Make PostgREST pick up the new columns immediately.
NOTIFY pgrst, 'reload schema';

COMMIT;
