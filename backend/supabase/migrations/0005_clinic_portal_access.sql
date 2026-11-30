BEGIN;

DROP POLICY IF EXISTS "Clinic portal reads responders" ON public.responder;
CREATE POLICY "Clinic portal reads responders"
    ON public.responder FOR SELECT TO authenticated
    USING ((auth.jwt() ->> 'app_role') = 'clinic_portal');

DROP POLICY IF EXISTS "Clinic portal updates responder availability" ON public.responder;
CREATE POLICY "Clinic portal updates responder availability"
    ON public.responder FOR UPDATE TO authenticated
    USING ((auth.jwt() ->> 'app_role') = 'clinic_portal')
    WITH CHECK ((auth.jwt() ->> 'app_role') = 'clinic_portal');

DROP POLICY IF EXISTS "Clinic portal reads assignments" ON public.responder_notification;
CREATE POLICY "Clinic portal reads assignments"
    ON public.responder_notification FOR SELECT TO authenticated
    USING ((auth.jwt() ->> 'app_role') = 'clinic_portal');

DROP POLICY IF EXISTS "Clinic portal reads notifications" ON public.notification;
CREATE POLICY "Clinic portal reads notifications"
    ON public.notification FOR SELECT TO authenticated
    USING ((auth.jwt() ->> 'app_role') = 'clinic_portal');

DROP POLICY IF EXISTS "Clinic portal reads incidents" ON public.incident;
CREATE POLICY "Clinic portal reads incidents"
    ON public.incident FOR SELECT TO authenticated
    USING ((auth.jwt() ->> 'app_role') = 'clinic_portal');

DROP POLICY IF EXISTS "Clinic portal reads logs" ON public.logs;
CREATE POLICY "Clinic portal reads logs"
    ON public.logs FOR SELECT TO authenticated
    USING ((auth.jwt() ->> 'app_role') = 'clinic_portal');

DROP POLICY IF EXISTS "Clinic portal reads incident attachments" ON storage.objects;
CREATE POLICY "Clinic portal reads incident attachments"
    ON storage.objects FOR SELECT TO authenticated
    USING (
        bucket_id = 'incident-attachments'
        AND (auth.jwt() ->> 'app_role') = 'clinic_portal'
    );

COMMIT;
