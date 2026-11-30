BEGIN;

GRANT DELETE ON TABLE public.responder_notification TO authenticated;

DROP POLICY IF EXISTS "Clinic portal deletes clinic notifications"
    ON public.responder_notification;
CREATE POLICY "Clinic portal deletes clinic notifications"
    ON public.responder_notification
    FOR DELETE TO authenticated
    USING (
        (auth.jwt() ->> 'app_role') = 'clinic_portal'
        AND recipient_type = 'clinic'
        AND audience = 'clinic_staff'
    );

COMMIT;
