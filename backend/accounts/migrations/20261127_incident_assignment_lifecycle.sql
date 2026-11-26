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
SET search_path = public
AS $$
DECLARE
  v_incident_status text;
  v_responder_status text;
  v_notification_id bigint;
  v_final_message text;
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
    'ACCEPTED',
    'ASSIGNED',
    'ACTIVE',
    'RESPONDING',
    'IN_PROGRESS',
    'IN PROGRESS',
    'DISPATCHED'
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

  UPDATE public.responder_notification rn
  SET status = 'SUPERSEDED'
  FROM public.notification n
  WHERE rn.notification_id = n.notification_id
    AND n.incident_id = p_incident_id
    AND coalesce(upper(rn.status), '') NOT IN (
      'RESOLVED',
      'COMPLETED',
      'CANCELLED',
      'SUPERSEDED'
    );

  v_final_message := coalesce(
    nullif(trim(p_message), ''),
    format('Assigned to Incident #%s', p_incident_id)
  );

  INSERT INTO public.notification (
    incident_id,
    notification_type,
    target,
    message,
    priority,
    delivery_status
  )
  VALUES (
    p_incident_id,
    coalesce(nullif(trim(p_notification_type), ''), 'incident_assignment'),
    coalesce(nullif(trim(p_target), ''), 'responder'),
    v_final_message,
    coalesce(nullif(trim(p_priority), ''), 'normal'),
    coalesce(nullif(trim(p_delivery_status), ''), 'PENDING')
  )
  RETURNING notification_id INTO v_notification_id;

  INSERT INTO public.responder_notification (
    notification_id,
    responders_id,
    status
  )
  VALUES (
    v_notification_id,
    p_responders_id,
    'ASSIGNED'
  );

  UPDATE public.incident
  SET status = coalesce(nullif(trim(p_incident_status), ''), 'ACCEPTED')
  WHERE incident_id = p_incident_id;

  UPDATE public.responder
  SET availability_status = 'busy'
  WHERE responders_id = p_responders_id;

  RETURN jsonb_build_object(
    'notification_id', v_notification_id,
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

CREATE OR REPLACE FUNCTION public.resolve_incident_tx(
  p_incident_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_incident_status text;
  v_responders_id bigint;
  v_notification_id bigint;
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

  SELECT rn.responders_id, rn.notification_id
    INTO v_responders_id, v_notification_id
  FROM public.responder_notification rn
  JOIN public.notification n
    ON n.notification_id = rn.notification_id
  WHERE n.incident_id = p_incident_id
    AND coalesce(upper(rn.status), '') NOT IN (
      'RESOLVED',
      'COMPLETED',
      'CANCELLED',
      'SUPERSEDED'
    )
  ORDER BY n.sent_at DESC NULLS LAST, rn.notification_id DESC
  LIMIT 1
  FOR UPDATE OF rn;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING MESSAGE = 'ACTIVE_ASSIGNMENT_NOT_FOUND';
  END IF;

  UPDATE public.incident
  SET status = 'resolved'
  WHERE incident_id = p_incident_id;

  UPDATE public.responder_notification
  SET status = 'RESOLVED'
  WHERE notification_id = v_notification_id
    AND responders_id = v_responders_id;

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
