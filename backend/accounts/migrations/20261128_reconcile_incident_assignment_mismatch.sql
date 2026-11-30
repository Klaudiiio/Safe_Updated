CREATE OR REPLACE FUNCTION public.unassign_incident_responder_tx(
  p_incident_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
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
    'ACCEPTED',
    'ASSIGNED',
    'ACTIVE',
    'RESPONDING',
    'IN_PROGRESS',
    'IN PROGRESS',
    'DISPATCHED'
  );

  SELECT EXISTS (
    SELECT 1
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
  JOIN public.notification n
    ON n.notification_id = rn.notification_id
  WHERE n.incident_id = p_incident_id
    AND coalesce(upper(rn.status), '') NOT IN (
      'RESOLVED',
      'COMPLETED',
      'CANCELLED',
      'SUPERSEDED'
    );

  PERFORM responders_id
  FROM public.responder
  WHERE responders_id = ANY(v_responder_ids)
  ORDER BY responders_id
  FOR UPDATE;

  WITH superseded AS (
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
      )
    RETURNING rn.responder_notification_id
  )
  SELECT count(*)::integer
    INTO v_superseded_count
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
        AND coalesce(upper(rn.status), '') NOT IN (
          'RESOLVED',
          'COMPLETED',
          'CANCELLED',
          'SUPERSEDED'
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
