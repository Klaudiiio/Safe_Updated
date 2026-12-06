-- Fill public."user".username and email from Django's auth_user.
--
-- Django saves each profile row in public."user" without a username (its model has no
-- such field). The username was only copied in later by the Supabase sync at sign-in,
-- so accounts whose sync never ran show an empty username in the admin Users tab.
-- These triggers copy it in the database itself, on every insert or update, and keep
-- it in step when the auth_user's username or email changes.

BEGIN;

CREATE OR REPLACE FUNCTION public.user_fill_username_from_auth()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    auth_username text;
    auth_email text;
BEGIN
    IF NEW.user_id IS NULL
       OR (NULLIF(trim(NEW.username), '') IS NOT NULL AND NULLIF(trim(NEW.email), '') IS NOT NULL) THEN
        RETURN NEW;
    END IF;

    SELECT a.username, NULLIF(a.email, '') INTO auth_username, auth_email
    FROM public.auth_user AS a
    WHERE a.id = NEW.user_id;

    IF FOUND THEN
        IF NULLIF(trim(NEW.username), '') IS NULL THEN
            NEW.username := auth_username;
        END IF;
        IF NULLIF(trim(NEW.email), '') IS NULL THEN
            NEW.email := auth_email;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.auth_user_push_username()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    UPDATE public."user"
    SET username = NEW.username,
        email = NULLIF(NEW.email, '')
    WHERE user_id = NEW.id
      AND (username IS DISTINCT FROM NEW.username
           OR email IS DISTINCT FROM NULLIF(NEW.email, ''));
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.user_fill_username_from_auth() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auth_user_push_username() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS user_fill_username_from_auth ON public."user";
CREATE TRIGGER user_fill_username_from_auth
    BEFORE INSERT OR UPDATE ON public."user"
    FOR EACH ROW
    EXECUTE FUNCTION public.user_fill_username_from_auth();

DROP TRIGGER IF EXISTS auth_user_push_username ON public.auth_user;
CREATE TRIGGER auth_user_push_username
    AFTER UPDATE OF username, email ON public.auth_user
    FOR EACH ROW
    EXECUTE FUNCTION public.auth_user_push_username();

-- Fill in every account that is missing a username or email now.
UPDATE public."user" AS u
SET username = COALESCE(NULLIF(trim(u.username), ''), a.username),
    email = COALESCE(NULLIF(trim(u.email), ''), NULLIF(a.email, ''))
FROM public.auth_user AS a
WHERE a.id = u.user_id
  AND (NULLIF(trim(u.username), '') IS NULL OR NULLIF(trim(u.email), '') IS NULL);

-- Reports filed by those accounts also get the username they were missing.
UPDATE public.incident AS i
SET reporter_username = u.username
FROM public."user" AS u
WHERE u.user_id = i.user_id
  AND i.reporter_username IS NULL
  AND u.username IS NOT NULL;

COMMIT;

-- Check: accounts still without a username (should be 0 rows).
SELECT user_id, name, user_type FROM public."user" WHERE NULLIF(trim(username), '') IS NULL;
