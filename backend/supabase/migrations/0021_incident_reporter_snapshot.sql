-- Keep the reporter's details on each incident, so a report still shows who filed it
-- after that user account is deleted (deleting a user sets incident.user_id to NULL).
--
-- A trigger copies the details from public."user" whenever an incident is created.
-- It always overwrites what the app sent, so a client cannot fake another reporter.
-- Existing incidents whose reporter still exists are filled in once below.

BEGIN;

ALTER TABLE public.incident
    ADD COLUMN IF NOT EXISTS reporter_name text,
    ADD COLUMN IF NOT EXISTS reporter_username text,
    ADD COLUMN IF NOT EXISTS reporter_email text,
    ADD COLUMN IF NOT EXISTS reporter_student_id text,
    ADD COLUMN IF NOT EXISTS reporter_course text,
    ADD COLUMN IF NOT EXISTS reporter_phone_number text;

CREATE OR REPLACE FUNCTION public.incident_snapshot_reporter()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    reporter public."user"%ROWTYPE;
BEGIN
    NEW.reporter_name := NULL;
    NEW.reporter_username := NULL;
    NEW.reporter_email := NULL;
    NEW.reporter_student_id := NULL;
    NEW.reporter_course := NULL;
    NEW.reporter_phone_number := NULL;

    IF NEW.user_id IS NOT NULL THEN
        SELECT * INTO reporter FROM public."user" WHERE user_id = NEW.user_id;
        IF FOUND THEN
            NEW.reporter_name := NULLIF(trim(reporter.name), '');
            NEW.reporter_username := NULLIF(trim(reporter.username), '');
            NEW.reporter_email := NULLIF(trim(reporter.email), '');
            NEW.reporter_student_id := NULLIF(trim(reporter.student_id), '');
            NEW.reporter_course := NULLIF(trim(reporter.course), '');
            NEW.reporter_phone_number := NULLIF(trim(reporter.phone_number), '');
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.incident_snapshot_reporter() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS incident_snapshot_reporter ON public.incident;
CREATE TRIGGER incident_snapshot_reporter
    BEFORE INSERT ON public.incident
    FOR EACH ROW
    EXECUTE FUNCTION public.incident_snapshot_reporter();

-- Fill in existing incidents (reports of already-deleted users cannot be recovered).
UPDATE public.incident AS i
SET reporter_name = NULLIF(trim(u.name), ''),
    reporter_username = NULLIF(trim(u.username), ''),
    reporter_email = NULLIF(trim(u.email), ''),
    reporter_student_id = NULLIF(trim(u.student_id), ''),
    reporter_course = NULLIF(trim(u.course), ''),
    reporter_phone_number = NULLIF(trim(u.phone_number), '')
FROM public."user" AS u
WHERE u.user_id = i.user_id
  AND i.reporter_username IS NULL
  AND i.reporter_name IS NULL;

COMMIT;
