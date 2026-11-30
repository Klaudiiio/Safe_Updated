BEGIN;

REVOKE DELETE ON TABLE public.responder FROM anon;
GRANT DELETE ON TABLE public.responder TO authenticated;

DROP POLICY IF EXISTS "Admins delete responders" ON public.responder;
CREATE POLICY "Admins delete responders"
    ON public.responder FOR DELETE TO authenticated
    USING ((auth.jwt() ->> 'app_role') = 'admin');

COMMIT;
