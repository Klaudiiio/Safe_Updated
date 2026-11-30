BEGIN;

ALTER TABLE public.notification
    ALTER COLUMN incident_id DROP NOT NULL,
    ALTER COLUMN audience SET DEFAULT 'admin';

ALTER TABLE public.responder_notification
    ADD COLUMN IF NOT EXISTS incident_id bigint REFERENCES public.incident(incident_id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS notification_type text,
    ADD COLUMN IF NOT EXISTS target text,
    ADD COLUMN IF NOT EXISTS title text,
    ADD COLUMN IF NOT EXISTS message text,
    ADD COLUMN IF NOT EXISTS priority text,
    ADD COLUMN IF NOT EXISTS delivery_status text NOT NULL DEFAULT 'PENDING',
    ADD COLUMN IF NOT EXISTS audience text,
    ADD COLUMN IF NOT EXISTS earthquake_event_id text,
    ADD COLUMN IF NOT EXISTS magnitude numeric,
    ADD COLUMN IF NOT EXISTS place text,
    ADD COLUMN IF NOT EXISTS distance_from_cdo_km numeric,
    ADD COLUMN IF NOT EXISTS dedup_key text,
    ADD COLUMN IF NOT EXISTS sent_at timestamptz;

UPDATE public.responder_notification rn
SET
    incident_id = n.incident_id,
    notification_type = n.notification_type,
    target = n.target,
    title = n.title,
    message = n.message,
    priority = n.priority,
    delivery_status = n.delivery_status,
    audience = CASE
        WHEN rn.recipient_type = 'clinic' THEN 'clinic_staff'
        ELSE 'responder'
    END,
    earthquake_event_id = n.earthquake_event_id,
    magnitude = n.magnitude,
    place = n.place,
    distance_from_cdo_km = n.distance_from_cdo_km,
    dedup_key = CASE
        WHEN rn.recipient_type = 'clinic' THEN n.dedup_key
        ELSE NULL
    END,
    sent_at = n.sent_at
FROM public.notification n
WHERE rn.notification_id = n.notification_id;

UPDATE public.responder_notification
SET
    title = coalesce(title, notification_type, 'Notification'),
    message = coalesce(message, ''),
    audience = coalesce(audience, CASE
        WHEN recipient_type = 'clinic' THEN 'clinic_staff'
        ELSE 'responder'
    END),
    sent_at = coalesce(sent_at, assigned_at, now());

WITH duplicate_clinic_keys AS (
    SELECT
        responder_notification_id,
        row_number() OVER (
            PARTITION BY dedup_key
            ORDER BY responder_notification_id
        ) AS duplicate_number
    FROM public.responder_notification
    WHERE dedup_key IS NOT NULL
)
UPDATE public.responder_notification rn
SET dedup_key = NULL
FROM duplicate_clinic_keys d
WHERE d.responder_notification_id = rn.responder_notification_id
  AND d.duplicate_number > 1;

CREATE UNIQUE INDEX IF NOT EXISTS responder_notification_dedup_key_uidx
    ON public.responder_notification (dedup_key);

CREATE INDEX IF NOT EXISTS responder_notification_incident_recipient_idx
    ON public.responder_notification (incident_id, recipient_type, sent_at DESC);

DROP POLICY IF EXISTS "Clinic staff read assigned notifications" ON public.notification;
DROP POLICY IF EXISTS "Clinic portal reads notifications" ON public.notification;

DROP POLICY IF EXISTS "Clinic staff read assigned incidents" ON public.incident;
CREATE POLICY "Clinic staff read assigned incidents"
    ON public.incident FOR SELECT TO authenticated
    USING (
        (auth.jwt() ->> 'app_role') = 'clinic_staff'
        AND EXISTS (
            SELECT 1
            FROM public.responder_notification rn
            JOIN public.responder r ON r.responders_id = rn.responders_id
            WHERE rn.incident_id = incident.incident_id
              AND rn.recipient_type = 'responder'
              AND r.user_id::text = (auth.jwt() ->> 'sub')
        )
    );

DROP POLICY IF EXISTS "Clinic staff read own assignments" ON public.responder_notification;
CREATE POLICY "Clinic staff read own assignments"
    ON public.responder_notification FOR SELECT TO authenticated
    USING (
        (auth.jwt() ->> 'app_role') = 'clinic_staff'
        AND (
            recipient_type = 'clinic'
            OR EXISTS (
                SELECT 1
                FROM public.responder r
                WHERE r.responders_id = responder_notification.responders_id
                  AND r.user_id::text = (auth.jwt() ->> 'sub')
            )
        )
    );

DROP POLICY IF EXISTS "Clinic portal reads assignments" ON public.responder_notification;
CREATE POLICY "Clinic portal reads assignments"
    ON public.responder_notification FOR SELECT TO authenticated
    USING ((auth.jwt() ->> 'app_role') = 'clinic_portal');

DROP TRIGGER IF EXISTS notification_add_clinic_recipient ON public.notification;
DROP FUNCTION IF EXISTS public.add_clinic_notification_recipient();
DROP TRIGGER IF EXISTS incident_create_clinic_notification ON public.incident;
DROP FUNCTION IF EXISTS public.create_clinic_incident_notification();

CREATE OR REPLACE FUNCTION public.log_responder_assignment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_action text;
BEGIN
    IF to_regclass('public.logs') IS NULL
       OR NEW.recipient_type <> 'responder'
       OR NEW.responders_id IS NULL
       OR NEW.incident_id IS NULL THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' THEN
        v_action := format(
            'Responder #%s assigned%s',
            NEW.responders_id,
            CASE
                WHEN NEW.status IS NOT NULL AND trim(NEW.status) <> ''
                    THEN format(' (%s)', trim(NEW.status))
                ELSE ''
            END
        );
    ELSIF TG_OP = 'UPDATE'
          AND coalesce(NEW.status, '') IS DISTINCT FROM coalesce(OLD.status, '') THEN
        v_action := format(
            'Responder #%s assignment status changed to %s',
            NEW.responders_id,
            coalesce(nullif(trim(NEW.status), ''), 'updated')
        );
    ELSE
        RETURN NEW;
    END IF;

    INSERT INTO public.logs (incident_id, responders_id, action, action_time)
    VALUES (NEW.incident_id, NEW.responders_id, v_action, now());

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_responder_assignment ON public.responder_notification;
CREATE TRIGGER trg_log_responder_assignment
    AFTER INSERT OR UPDATE ON public.responder_notification
    FOR EACH ROW
    EXECUTE FUNCTION public.log_responder_assignment();

DO $$
DECLARE
    v_constraint record;
BEGIN
    FOR v_constraint IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.responder_notification'::regclass
          AND contype = 'f'
          AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (notification_id)%'
    LOOP
        EXECUTE format(
            'ALTER TABLE public.responder_notification DROP CONSTRAINT %I',
            v_constraint.conname
        );
    END LOOP;

    FOR v_constraint IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.responder_notification'::regclass
          AND contype = 'u'
          AND pg_get_constraintdef(oid) LIKE 'UNIQUE (notification_id%'
    LOOP
        EXECUTE format(
            'ALTER TABLE public.responder_notification DROP CONSTRAINT %I',
            v_constraint.conname
        );
    END LOOP;
END;
$$;

DROP INDEX IF EXISTS public.responder_notification_clinic_notification_uidx;
ALTER TABLE public.responder_notification
    DROP COLUMN notification_id;

DELETE FROM public.notification
WHERE audience = 'clinic_staff'
  AND lower(coalesce(notification_type, '')) LIKE 'earthquake_%';

WITH duplicate_admin_keys AS (
    SELECT
        notification_id,
        row_number() OVER (
            PARTITION BY dedup_key
            ORDER BY notification_id
        ) AS duplicate_number
    FROM public.notification
    WHERE dedup_key IS NOT NULL
)
UPDATE public.notification n
SET dedup_key = NULL
FROM duplicate_admin_keys d
WHERE d.notification_id = n.notification_id
  AND d.duplicate_number > 1;

CREATE UNIQUE INDEX IF NOT EXISTS notification_dedup_key_uidx
    ON public.notification (dedup_key);

UPDATE public.notification
SET audience = 'admin'
WHERE audience IS DISTINCT FROM 'admin';

ALTER TABLE public.notification
    ALTER COLUMN audience SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.notification'::regclass
          AND conname = 'notification_admin_audience_check'
    ) THEN
        ALTER TABLE public.notification
            ADD CONSTRAINT notification_admin_audience_check
            CHECK (audience = 'admin');
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_admin_and_clinic_incident_notifications()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_incident_name text;
    v_priority text;
    v_location text := coalesce(nullif(trim(NEW.location_description), ''), 'Campus');
    v_title text;
    v_message text;
BEGIN
    SELECT
        nullif(trim(incident_name::text), ''),
        nullif(trim(priority_level::text), '')
    INTO v_incident_name, v_priority
    FROM public.incident_types
    WHERE incident_types_id = NEW.incident_types_id;

    v_title := format('New Incident Report - Incident #%s', NEW.incident_id);
    v_message := format(
        '%s reported at %s.',
        coalesce(v_incident_name, 'Incident'),
        v_location
    );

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
        'admin',
        v_title,
        v_message,
        coalesce(v_priority, 'normal'),
        'admin',
        'PENDING',
        coalesce(NEW.reported_at, now())
    );

    INSERT INTO public.responder_notification (
        incident_id,
        notification_type,
        target,
        title,
        message,
        priority,
        delivery_status,
        audience,
        recipient_type,
        responders_id,
        status,
        sent_at,
        assigned_at
    )
    VALUES (
        NEW.incident_id,
        'incident_report',
        'clinic',
        v_title,
        v_message,
        coalesce(v_priority, 'normal'),
        'PENDING',
        'clinic_staff',
        'clinic',
        NULL,
        'PENDING',
        coalesce(NEW.reported_at, now()),
        coalesce(NEW.reported_at, now())
    );

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS incident_create_clinic_notification ON public.incident;
CREATE TRIGGER incident_create_admin_and_clinic_notifications
    AFTER INSERT ON public.incident
    FOR EACH ROW
    EXECUTE FUNCTION public.create_admin_and_clinic_incident_notifications();

CREATE OR REPLACE FUNCTION public.assign_incident_responder_tx(
    p_incident_id bigint,
    p_responders_id bigint,
    p_notification_type text DEFAULT 'incident_assignment',
    p_target text DEFAULT 'responder',
    p_message text DEFAULT NULL,
    p_priority text DEFAULT 'normal',
    p_delivery_status text DEFAULT 'PENDING',
    p_incident_status text DEFAULT 'ACCEPTED'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_incident_status text;
    v_responder_status text;
    v_notification_id bigint;
    v_responder_notification_id bigint;
    v_final_message text;
    v_final_type text;
    v_final_priority text;
    v_final_delivery_status text;
BEGIN
    SELECT upper(coalesce(status, ''))
    INTO v_incident_status
    FROM public.incident
    WHERE incident_id = p_incident_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING MESSAGE = format(
            'INCIDENT_NOT_FOUND: Incident %s does not exist',
            p_incident_id
        );
    END IF;

    IF v_incident_status IN ('RESOLVED', 'COMPLETED', 'CLOSED') THEN
        RAISE EXCEPTION USING MESSAGE = 'INCIDENT_ALREADY_RESOLVED';
    END IF;

    IF v_incident_status IN (
        'ACCEPTED', 'ASSIGNED', 'ACTIVE', 'RESPONDING',
        'IN_PROGRESS', 'IN PROGRESS', 'DISPATCHED'
    ) THEN
        RAISE EXCEPTION USING MESSAGE = 'INCIDENT_ALREADY_ASSIGNED';
    END IF;

    SELECT lower(coalesce(availability_status, ''))
    INTO v_responder_status
    FROM public.responder
    WHERE responders_id = p_responders_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING MESSAGE = format(
            'RESPONDER_NOT_FOUND: Responder %s does not exist',
            p_responders_id
        );
    END IF;

    IF v_responder_status <> 'available' THEN
        RAISE EXCEPTION USING MESSAGE = 'RESPONDER_NOT_AVAILABLE';
    END IF;

    UPDATE public.responder_notification
    SET status = 'SUPERSEDED'
    WHERE incident_id = p_incident_id
      AND coalesce(upper(status), '') NOT IN (
          'RESOLVED', 'COMPLETED', 'CANCELLED', 'SUPERSEDED'
      );

    v_final_message := coalesce(
        nullif(trim(p_message), ''),
        format('Assigned to Incident #%s', p_incident_id)
    );
    v_final_type := coalesce(nullif(trim(p_notification_type), ''), 'incident_assignment');
    v_final_priority := coalesce(nullif(trim(p_priority), ''), 'normal');
    v_final_delivery_status := coalesce(nullif(trim(p_delivery_status), ''), 'PENDING');

    INSERT INTO public.notification (
        incident_id,
        notification_type,
        target,
        title,
        message,
        priority,
        audience,
        delivery_status
    )
    VALUES (
        p_incident_id,
        v_final_type,
        'admin',
        format('Incident Assignment - Incident #%s', p_incident_id),
        v_final_message,
        v_final_priority,
        'admin',
        v_final_delivery_status
    )
    RETURNING notification_id INTO v_notification_id;

    INSERT INTO public.responder_notification (
        incident_id,
        responders_id,
        notification_type,
        target,
        title,
        message,
        priority,
        delivery_status,
        audience,
        recipient_type,
        status,
        sent_at
    )
    VALUES (
        p_incident_id,
        p_responders_id,
        v_final_type,
        'responder',
        format('Incident Assignment - Incident #%s', p_incident_id),
        v_final_message,
        v_final_priority,
        v_final_delivery_status,
        'responder',
        'responder',
        'ASSIGNED',
        now()
    )
    RETURNING responder_notification_id INTO v_responder_notification_id;

    INSERT INTO public.responder_notification (
        incident_id,
        notification_type,
        target,
        title,
        message,
        priority,
        delivery_status,
        audience,
        recipient_type,
        status,
        sent_at,
        assigned_at
    )
    VALUES (
        p_incident_id,
        v_final_type,
        'clinic',
        format('Incident Assignment - Incident #%s', p_incident_id),
        v_final_message,
        v_final_priority,
        v_final_delivery_status,
        'clinic_staff',
        'clinic',
        'ASSIGNED',
        now(),
        now()
    );

    UPDATE public.incident
    SET status = coalesce(nullif(trim(p_incident_status), ''), 'ACCEPTED')
    WHERE incident_id = p_incident_id;

    UPDATE public.responder
    SET availability_status = 'busy'
    WHERE responders_id = p_responders_id;

    RETURN jsonb_build_object(
        'notification_id', v_notification_id,
        'responder_notification_id', v_responder_notification_id,
        'incident_id', p_incident_id,
        'responders_id', p_responders_id,
        'status', coalesce(nullif(trim(p_incident_status), ''), 'ACCEPTED'),
        'availability_status', 'busy'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.assign_incident_responder_tx(
    bigint, bigint, text, text, text, text, text, text
) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assign_incident_responder_tx(
    bigint, bigint, text, text, text, text, text, text
) TO service_role;

CREATE OR REPLACE FUNCTION public.resolve_incident_tx(p_incident_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_incident_status text;
    v_responders_id bigint;
    v_responder_notification_id bigint;
BEGIN
    SELECT upper(coalesce(status, ''))
    INTO v_incident_status
    FROM public.incident
    WHERE incident_id = p_incident_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING MESSAGE = format(
            'INCIDENT_NOT_FOUND: Incident %s does not exist',
            p_incident_id
        );
    END IF;

    IF v_incident_status IN ('RESOLVED', 'COMPLETED', 'CLOSED') THEN
        RAISE EXCEPTION USING MESSAGE = 'INCIDENT_ALREADY_RESOLVED';
    END IF;

    SELECT rn.responders_id, rn.responder_notification_id
    INTO v_responders_id, v_responder_notification_id
    FROM public.responder_notification rn
    WHERE rn.incident_id = p_incident_id
      AND rn.recipient_type = 'responder'
      AND coalesce(upper(rn.status), '') NOT IN (
          'RESOLVED', 'COMPLETED', 'CANCELLED', 'SUPERSEDED'
      )
    ORDER BY rn.sent_at DESC NULLS LAST, rn.responder_notification_id DESC
    LIMIT 1
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING MESSAGE = 'ACTIVE_ASSIGNMENT_NOT_FOUND';
    END IF;

    UPDATE public.incident
    SET status = 'resolved'
    WHERE incident_id = p_incident_id;

    UPDATE public.responder_notification
    SET status = 'RESOLVED'
    WHERE responder_notification_id = v_responder_notification_id;

    UPDATE public.responder
    SET availability_status = 'available'
    WHERE responders_id = v_responders_id;

    RETURN jsonb_build_object(
        'incident_id', p_incident_id,
        'responders_id', v_responders_id,
        'status', 'resolved',
        'availability_status', 'available'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_incident_tx(bigint)
    FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_incident_tx(bigint)
    TO service_role;

CREATE OR REPLACE FUNCTION public.unassign_incident_responder_tx(p_incident_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_incident_status text;
    v_has_assignment boolean;
    v_is_assigned_status boolean;
    v_responder_ids bigint[];
    v_superseded_count integer;
BEGIN
    SELECT upper(coalesce(status, ''))
    INTO v_incident_status
    FROM public.incident
    WHERE incident_id = p_incident_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING MESSAGE = format(
            'INCIDENT_NOT_FOUND: Incident %s does not exist',
            p_incident_id
        );
    END IF;

    IF v_incident_status IN ('RESOLVED', 'COMPLETED', 'CLOSED', 'CANCELLED') THEN
        RAISE EXCEPTION USING MESSAGE = 'INCIDENT_ALREADY_RESOLVED';
    END IF;

    v_is_assigned_status := v_incident_status IN (
        'ACCEPTED', 'ASSIGNED', 'ACTIVE', 'RESPONDING',
        'IN_PROGRESS', 'IN PROGRESS', 'DISPATCHED'
    );

    SELECT EXISTS (
        SELECT 1
        FROM public.responder_notification rn
        WHERE rn.incident_id = p_incident_id
          AND rn.recipient_type = 'responder'
          AND coalesce(upper(rn.status), '') NOT IN (
              'RESOLVED', 'COMPLETED', 'CANCELLED', 'SUPERSEDED'
          )
    )
    INTO v_has_assignment;

    IF v_is_assigned_status AND v_has_assignment THEN
        RETURN jsonb_build_object(
            'incident_id', p_incident_id,
            'status', v_incident_status,
            'has_responder_assignment', true,
            'repaired', false
        );
    END IF;

    IF NOT v_is_assigned_status AND NOT v_has_assignment THEN
        RETURN jsonb_build_object(
            'incident_id', p_incident_id,
            'status', 'PENDING',
            'has_responder_assignment', false,
            'repaired', false
        );
    END IF;

    SELECT coalesce(array_agg(DISTINCT rn.responders_id), ARRAY[]::bigint[])
    INTO v_responder_ids
    FROM public.responder_notification rn
    WHERE rn.incident_id = p_incident_id
      AND rn.recipient_type = 'responder'
      AND rn.responders_id IS NOT NULL
      AND coalesce(upper(rn.status), '') NOT IN (
          'RESOLVED', 'COMPLETED', 'CANCELLED', 'SUPERSEDED'
      );

    PERFORM responders_id
    FROM public.responder
    WHERE responders_id = ANY(v_responder_ids)
    ORDER BY responders_id
    FOR UPDATE;

    WITH superseded AS (
        UPDATE public.responder_notification
        SET status = 'SUPERSEDED'
        WHERE incident_id = p_incident_id
          AND recipient_type IN ('responder', 'clinic')
          AND coalesce(upper(status), '') NOT IN (
              'RESOLVED', 'COMPLETED', 'CANCELLED', 'SUPERSEDED'
          )
        RETURNING responder_notification_id
    )
    SELECT count(*)::integer INTO v_superseded_count
    FROM superseded;

    UPDATE public.incident
    SET status = 'PENDING'
    WHERE incident_id = p_incident_id;

    UPDATE public.responder r
    SET availability_status = 'available'
    WHERE r.responders_id = ANY(v_responder_ids)
      AND lower(coalesce(r.availability_status, '')) = 'busy'
      AND NOT EXISTS (
          SELECT 1
          FROM public.responder_notification rn
          WHERE rn.responders_id = r.responders_id
            AND rn.recipient_type = 'responder'
            AND coalesce(upper(rn.status), '') NOT IN (
                'RESOLVED', 'COMPLETED', 'CANCELLED', 'SUPERSEDED'
            )
      );

    RETURN jsonb_build_object(
        'incident_id', p_incident_id,
        'status', 'PENDING',
        'has_responder_assignment', false,
        'repaired', true,
        'superseded_assignments', v_superseded_count
    );
END;
$$;

REVOKE ALL ON FUNCTION public.unassign_incident_responder_tx(bigint)
    FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unassign_incident_responder_tx(bigint)
    TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
