BEGIN;

ALTER TABLE public.responder
    DROP COLUMN IF EXISTS department;

COMMIT;
