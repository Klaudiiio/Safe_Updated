update public.earthquake_monitoring
set alert_display_active = true
where classification = 'earthquake_alert'
  and coalesce(acknowledged, false) = false;

notify pgrst, 'reload schema';
