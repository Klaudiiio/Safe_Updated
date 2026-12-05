-- Kiosk tablets now have their own role ("kiosk") instead of sharing "user" with
-- students, so they no longer appear as users or sign in to the mobile app.
-- Kiosks still submit incident reports straight to Supabase, so allow that role here.
-- Run this in the Supabase SQL editor BEFORE deploying the backend that adds the role.

DROP POLICY IF EXISTS "Users submit own pending incidents" ON public.incident;
CREATE POLICY "Users submit own pending incidents"
    ON public.incident FOR INSERT TO authenticated
    WITH CHECK (
        (auth.jwt() ->> 'app_role') IN ('user', 'kiosk')
        AND user_id::text = (auth.jwt() ->> 'sub')
        AND upper(status) = 'PENDING'
    );
