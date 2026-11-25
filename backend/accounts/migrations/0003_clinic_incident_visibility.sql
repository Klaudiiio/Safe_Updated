-- Allow authenticated clinic_staff users to view incident reports in the clinic portal.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'incident'
      AND policyname = 'clinic_staff_select_incidents'
  ) THEN
    CREATE POLICY clinic_staff_select_incidents
      ON public.incident
      FOR SELECT
      TO authenticated
      USING (
        COALESCE(
          auth.jwt() -> 'app_metadata' ->> 'role',
          auth.jwt() -> 'user_metadata' ->> 'role',
          ''
        ) = 'clinic_staff'
      );
  END IF;
END
$$;