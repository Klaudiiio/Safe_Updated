-- 0004_fix_incident_and_assignment_triggers.sql
-- Corrective migration:
-- 1. Removes legacy trigger/function that referenced non-existent assigned_responder_id on public.incident.
-- 2. Logs incident creation and status changes using only columns present on public.incident.
-- 3. Logs responder assignments from public.responder_notification -> public.notification.
-- 4. Ensures clinic staff can read public.logs via the `app_role` JWT claim.

DROP TRIGGER IF EXISTS trg_log_incident_activity ON public.incident;
DROP FUNCTION IF EXISTS public.log_incident_activity();

DO $$
BEGIN
  IF to_regclass('public.logs') IS NOT NULL THEN
    ALTER TABLE public.logs ENABLE ROW LEVEL SECURITY;

    DROP POLICY IF EXISTS "Clinic staff can read incident logs" ON public.logs;

    CREATE POLICY "Clinic staff can read incident logs"
      ON public.logs
      FOR SELECT
      TO authenticated
      USING (
        lower(coalesce(auth.jwt() ->> 'app_role', ''))
          IN ('clinic_staff', 'clinic', 'staff', 'admin')
      );
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.log_incident_status_and_creation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_action text;
  v_time timestamptz;
BEGIN
  IF to_regclass('public.logs') IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_time := COALESCE(NEW.reported_at, now());
    v_action := format(
      'Incident reported (%s) at %s',
      COALESCE(NULLIF(TRIM(NEW.status), ''), 'pending'),
      COALESCE(NULLIF(TRIM(NEW.location_description), ''), 'Campus')
    );

    INSERT INTO public.logs (incident_id, responders_id, action, action_time)
    VALUES (NEW.incident_id, NULL, v_action, v_time);

    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF COALESCE(NEW.status, '') IS DISTINCT FROM COALESCE(OLD.status, '') THEN
      v_action := format(
        'Status changed from %s to %s',
        COALESCE(NULLIF(TRIM(OLD.status), ''), 'pending'),
        COALESCE(NULLIF(TRIM(NEW.status), ''), 'pending')
      );

      INSERT INTO public.logs (incident_id, responders_id, action, action_time)
      VALUES (NEW.incident_id, NULL, v_action, now());
    END IF;
  END IF;

  RETURN NEW;
END
$$;

DO $$
BEGIN
  IF to_regclass('public.incident') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_log_incident_status_and_creation ON public.incident;

    CREATE TRIGGER trg_log_incident_status_and_creation
      AFTER INSERT OR UPDATE ON public.incident
      FOR EACH ROW
      EXECUTE FUNCTION public.log_incident_status_and_creation();
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.log_responder_assignment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_incident_id bigint;
  v_action text;
BEGIN
  IF to_regclass('public.logs') IS NULL THEN
    RETURN NEW;
  END IF;

  IF to_regclass('public.notification') IS NOT NULL THEN
    SELECT n.incident_id
      INTO v_incident_id
    FROM public.notification n
    WHERE n.notification_id = NEW.notification_id
    LIMIT 1;
  END IF;

  IF v_incident_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_action := format(
      'Responder #%s assigned%s',
      NEW.responders_id,
      CASE
        WHEN NEW.status IS NOT NULL AND TRIM(NEW.status) <> ''
          THEN format(' (%s)', TRIM(NEW.status))
        ELSE ''
      END
    );
  ELSIF TG_OP = 'UPDATE' AND COALESCE(NEW.status, '') IS DISTINCT FROM COALESCE(OLD.status, '') THEN
    v_action := format(
      'Responder #%s assignment status changed to %s',
      NEW.responders_id,
      COALESCE(NULLIF(TRIM(NEW.status), ''), 'updated')
    );
  ELSE
    RETURN NEW;
  END IF;

  INSERT INTO public.logs (incident_id, responders_id, action, action_time)
  VALUES (v_incident_id, NEW.responders_id, v_action, now());

  RETURN NEW;
END
$$;

DO $$
BEGIN
  IF to_regclass('public.responder_notification') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_log_responder_assignment ON public.responder_notification;

    CREATE TRIGGER trg_log_responder_assignment
      AFTER INSERT OR UPDATE ON public.responder_notification
      FOR EACH ROW
      EXECUTE FUNCTION public.log_responder_assignment();
  END IF;
END
$$;