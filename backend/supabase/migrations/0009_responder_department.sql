BEGIN;

UPDATE public.responder
SET department = 'Responders'
WHERE department IS DISTINCT FROM 'Responders';

ALTER TABLE public.responder
    ALTER COLUMN department SET DEFAULT 'Responders',
    ALTER COLUMN department SET NOT NULL;

COMMIT;
