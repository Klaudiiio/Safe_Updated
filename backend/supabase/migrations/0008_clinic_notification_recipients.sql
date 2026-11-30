BEGIN;

ALTER TABLE public.notification
    ALTER COLUMN incident_id DROP NOT NULL;

ALTER TABLE public.notification
    ADD COLUMN IF NOT EXISTS title text,
    ADD COLUMN IF NOT EXISTS audience text,
    ADD COLUMN IF NOT EXISTS earthquake_event_id text,
    ADD COLUMN IF NOT EXISTS magnitude numeric,
    ADD COLUMN IF NOT EXISTS place text,
    ADD COLUMN IF NOT EXISTS distance_from_cdo_km numeric,
    ADD COLUMN IF NOT EXISTS dedup_key text;

ALTER TABLE public.responder_notification
    ALTER COLUMN responders_id DROP NOT NULL;

ALTER TABLE public.responder_notification
    ADD COLUMN IF NOT EXISTS recipient_type text NOT NULL DEFAULT 'responder';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.responder_notification'::regclass
          AND conname = 'responder_notification_recipient_type_check'
    ) THEN
        ALTER TABLE public.responder_notification
            ADD CONSTRAINT responder_notification_recipient_type_check
            CHECK (
                (recipient_type = 'responder' AND responders_id IS NOT NULL)
                OR (recipient_type = 'clinic' AND responders_id IS NULL)
            );
    END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS responder_notification_clinic_notification_uidx
    ON public.responder_notification (notification_id)
    WHERE recipient_type = 'clinic';

CREATE INDEX IF NOT EXISTS responder_notification_recipient_type_assigned_idx
    ON public.responder_notification (recipient_type, assigned_at DESC);

CREATE OR REPLACE FUNCTION public.add_clinic_notification_recipient()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_notification_type text := lower(coalesce(NEW.notification_type, ''));
BEGIN
    IF lower(coalesce(NEW.audience, '')) = 'clinic_staff'
       OR lower(coalesce(NEW.target, '')) IN ('clinic', 'clinic_staff')
       OR v_notification_type IN ('incident_assignment', 'incident_report') THEN
        INSERT INTO public.responder_notification (
            notification_id,
            responders_id,
            status,
            recipient_type
        )
        VALUES (
            NEW.notification_id,
            NULL,
            CASE
                WHEN v_notification_type = 'incident_assignment' THEN 'ASSIGNED'
                ELSE 'PENDING'
            END,
            'clinic'
        )
        ON CONFLICT (notification_id) WHERE recipient_type = 'clinic'
        DO NOTHING;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS notification_add_clinic_recipient ON public.notification;
CREATE TRIGGER notification_add_clinic_recipient
    AFTER INSERT ON public.notification
    FOR EACH ROW
    EXECUTE FUNCTION public.add_clinic_notification_recipient();

CREATE OR REPLACE FUNCTION public.create_clinic_incident_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_incident_name text;
    v_priority text;
    v_location text := coalesce(nullif(trim(NEW.location_description), ''), 'Campus');
BEGIN
    SELECT
        nullif(trim(incident_name::text), ''),
        nullif(trim(priority_level::text), '')
    INTO v_incident_name, v_priority
    FROM public.incident_types
    WHERE incident_types_id = NEW.incident_types_id;

    INSERT INTO public.notification (
        incident_id,
        notification_type,
        target,
        title,
        message,
        priority,
        audience,
        delivery_status,
        sent_at
    )
    VALUES (
        NEW.incident_id,
        'incident_report',
        'clinic_staff',
        format('New Incident Report - Incident #%s', NEW.incident_id),
        format(
            '%s reported at %s.',
            coalesce(v_incident_name, 'Incident'),
            v_location
        ),
        coalesce(v_priority, 'normal'),
        'clinic_staff',
        'PENDING',
        coalesce(NEW.reported_at, now())
    );

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS incident_create_clinic_notification ON public.incident;
CREATE TRIGGER incident_create_clinic_notification
    AFTER INSERT ON public.incident
    FOR EACH ROW
    EXECUTE FUNCTION public.create_clinic_incident_notification();

INSERT INTO public.notification (
    incident_id,
    notification_type,
    target,
    title,
    message,
    priority,
    audience,
    delivery_status,
    sent_at
)
SELECT
    i.incident_id,
    'incident_report',
    'clinic_staff',
    format('New Incident Report - Incident #%s', i.incident_id),
    format(
        '%s reported at %s.',
        coalesce(nullif(trim(it.incident_name::text), ''), 'Incident'),
        coalesce(nullif(trim(i.location_description), ''), 'Campus')
    ),
    coalesce(nullif(trim(it.priority_level::text), ''), 'normal'),
    'clinic_staff',
    'PENDING',
    coalesce(i.reported_at, now())
FROM public.incident i
LEFT JOIN public.incident_types it
    ON it.incident_types_id = i.incident_types_id
WHERE NOT EXISTS (
    SELECT 1
    FROM public.notification existing
    WHERE existing.incident_id = i.incident_id
      AND existing.notification_type = 'incident_report'
);

INSERT INTO public.notification (
    incident_id,
    notification_type,
    earthquake_event_id,
    title,
    message,
    priority,
    audience,
    magnitude,
    place,
    distance_from_cdo_km,
    dedup_key,
    delivery_status,
    sent_at
)
SELECT
    NULL,
    'earthquake_advisory',
    e.external_event_id,
    format('Earthquake Advisory: M%s - %s', e.magnitude, e.place),
    format(
        '[%s] Earthquake advisory near %s (%s km from USTP CDO).',
        coalesce(nullif(trim(e.source), ''), 'PHIVOLCS'),
        e.place,
        e.distance_from_cdo_km
    ),
    'normal',
    'clinic_staff',
    e.magnitude,
    e.place,
    e.distance_from_cdo_km,
    'eq_advisory:' || e.external_event_id || ':clinic_staff',
    'PENDING',
    coalesce(e.evaluated_at, e.event_occurred_at, now())
FROM public.earthquake_monitoring e
WHERE lower(coalesce(e.classification, '')) = 'advisory'
  AND nullif(trim(e.external_event_id), '') IS NOT NULL
  AND lower(coalesce(e.source, '')) NOT LIKE '%simulation%'
  AND NOT EXISTS (
      SELECT 1
      FROM public.notification existing
      WHERE existing.earthquake_event_id = e.external_event_id
        AND existing.audience = 'clinic_staff'
        AND existing.notification_type = 'earthquake_advisory'
  );

INSERT INTO public.responder_notification (
    notification_id,
    responders_id,
    status,
    recipient_type
)
SELECT
    n.notification_id,
    NULL,
    CASE
        WHEN lower(coalesce(n.notification_type, '')) = 'incident_assignment' THEN 'ASSIGNED'
        ELSE 'PENDING'
    END,
    'clinic'
FROM public.notification n
WHERE lower(coalesce(n.audience, '')) = 'clinic_staff'
   OR lower(coalesce(n.target, '')) IN ('clinic', 'clinic_staff')
   OR lower(coalesce(n.notification_type, '')) IN ('incident_assignment', 'incident_report')
ON CONFLICT (notification_id) WHERE recipient_type = 'clinic'
DO NOTHING;

COMMIT;
