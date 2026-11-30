BEGIN;

ALTER TABLE public.earthquake_monitoring
    ADD COLUMN IF NOT EXISTS cdo_intensity text,
    ADD COLUMN IF NOT EXISTS locality_intensities jsonb
        NOT NULL DEFAULT '[]'::jsonb;

NOTIFY pgrst, 'reload schema';

COMMIT;
