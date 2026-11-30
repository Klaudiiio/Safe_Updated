BEGIN;

ALTER TABLE public.responder_notification
    ADD COLUMN IF NOT EXISTS dismissed_at timestamptz;

CREATE OR REPLACE FUNCTION public.dismiss_clinic_notifications(
    p_notification_ids bigint[] DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    dismissed_count integer;
BEGIN
    IF coalesce(auth.jwt() ->> 'app_role', '') <> 'clinic_portal' THEN
        RAISE EXCEPTION 'Clinic portal role required'
            USING ERRCODE = '42501';
    END IF;

    UPDATE public.responder_notification
    SET dismissed_at = now()
    WHERE recipient_type = 'clinic'
      AND audience = 'clinic_staff'
      AND dismissed_at IS NULL
      AND (
          p_notification_ids IS NULL
          OR responder_notification_id = ANY(p_notification_ids)
      );

    GET DIAGNOSTICS dismissed_count = ROW_COUNT;
    RETURN dismissed_count;
END;
$$;

REVOKE ALL ON FUNCTION public.dismiss_clinic_notifications(bigint[])
    FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dismiss_clinic_notifications(bigint[])
    TO authenticated;

REVOKE DELETE ON TABLE public.responder_notification
    FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS "Clinic portal deletes clinic notifications"
    ON public.responder_notification;

NOTIFY pgrst, 'reload schema';

COMMIT;
