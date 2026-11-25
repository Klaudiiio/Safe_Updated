-- 1. Verify nullable incident_id and all earthquake notification columns
SELECT
  column_name,
  data_type,
  is_nullable,
  column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'notification'
  AND column_name IN (
    'incident_id',
    'sent_at',
    'earthquake_event_id',
    'title',
    'audience',
    'magnitude',
    'place',
    'distance_from_cdo_km',
    'dedup_key'
  )
ORDER BY column_name;

-- 2. Verify check constraint and unique/lookup indexes from 0004_earthquake_notifications.sql
SELECT conname, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid = 'public.notification'::regclass
  AND conname = 'notification_audience_check';

SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename = 'notification'
  AND indexname IN (
    'notification_dedup_key_unique_idx',
    'notification_audience_sent_idx',
    'notification_earthquake_event_id_idx'
  );

-- 3. Verify `public.notification` is published to `supabase_realtime`
SELECT schemaname, tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND schemaname = 'public'
  AND tablename = 'notification';