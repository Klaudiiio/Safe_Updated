DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_publication
        WHERE pubname = 'supabase_realtime'
    ) THEN
        IF to_regclass('public.notification') IS NOT NULL
           AND NOT EXISTS (
               SELECT 1
               FROM pg_publication_tables
               WHERE pubname = 'supabase_realtime'
                 AND schemaname = 'public'
                 AND tablename = 'notification'
           ) THEN
            EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.notification';
        END IF;

        IF to_regclass('public.responder_notification') IS NOT NULL
           AND NOT EXISTS (
               SELECT 1
               FROM pg_publication_tables
               WHERE pubname = 'supabase_realtime'
                 AND schemaname = 'public'
                 AND tablename = 'responder_notification'
           ) THEN
            EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.responder_notification';
        END IF;
    END IF;
END;
$$;
