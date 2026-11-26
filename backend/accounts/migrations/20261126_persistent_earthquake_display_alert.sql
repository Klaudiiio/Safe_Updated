alter table public.earthquake_monitoring
  add column if not exists alert_display_active boolean not null default false;

update public.earthquake_monitoring
set alert_display_active = true
where classification = 'earthquake_alert'
  and coalesce(acknowledged, false) = false
  and coalesce(alert_active, false) = true;

notify pgrst, 'reload schema';
