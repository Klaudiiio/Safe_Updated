create or replace function public.assign_incident_responder_tx(
  p_incident_id bigint,
  p_responders_id bigint,
  p_notification_type text default 'incident_assignment',
  p_target text default 'responder',
  p_message text default null,
  p_priority text default 'normal',
  p_delivery_status text default 'PENDING',
  p_incident_status text default 'ACCEPTED'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_incident_exists boolean;
  v_responder_exists boolean;
  v_notification_id bigint;
  v_final_message text;
begin
  select exists(
    select 1 from public.incident where incident_id = p_incident_id
  ) into v_incident_exists;

  if not v_incident_exists then
    raise exception 'INCIDENT_NOT_FOUND: Incident % does not exist', p_incident_id;
  end if;

  select exists(
    select 1 from public.responder where responders_id = p_responders_id
  ) into v_responder_exists;

  if not v_responder_exists then
    raise exception 'RESPONDER_NOT_FOUND: Responder % does not exist', p_responders_id;
  end if;

  -- Close/supersede any prior active responder_notification rows tied to this incident
  update public.responder_notification rn
  set status = 'SUPERSEDED'
  from public.notification n
  where rn.notification_id = n.notification_id
    and n.incident_id = p_incident_id
    and coalesce(upper(rn.status), '') not in ('RESOLVED', 'COMPLETED', 'CANCELLED', 'SUPERSEDED');

  v_final_message := coalesce(
    nullif(trim(p_message), ''),
    format('Assigned to Incident #%s', p_incident_id)
  );

  insert into public.notification (
    incident_id,
    notification_type,
    target,
    message,
    priority,
    delivery_status
  )
  values (
    p_incident_id,
    coalesce(nullif(trim(p_notification_type), ''), 'incident_assignment'),
    coalesce(nullif(trim(p_target), ''), 'responder'),
    v_final_message,
    coalesce(nullif(trim(p_priority), ''), 'normal'),
    coalesce(nullif(trim(p_delivery_status), ''), 'PENDING')
  )
  returning notification_id into v_notification_id;

  insert into public.responder_notification (
    notification_id,
    responders_id,
    status
  )
  values (
    v_notification_id,
    p_responders_id,
    'ASSIGNED'
  );

  update public.incident
  set status = coalesce(nullif(trim(p_incident_status), ''), 'ACCEPTED')
  where incident_id = p_incident_id;

  return jsonb_build_object(
    'notification_id', v_notification_id,
    'incident_id', p_incident_id,
    'responders_id', p_responders_id,
    'status', coalesce(nullif(trim(p_incident_status), ''), 'ACCEPTED')
  );
end;
$$;

revoke all on function public.assign_incident_responder_tx(
  bigint, bigint, text, text, text, text, text, text
) from public, anon, authenticated;

grant execute on function public.assign_incident_responder_tx(
  bigint, bigint, text, text, text, text, text, text
) to service_role;