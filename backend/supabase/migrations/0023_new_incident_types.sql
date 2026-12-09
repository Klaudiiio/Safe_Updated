-- Replace all incident types with the clinic's new list.
--
-- 1. Adds the 22 new types, plus "Others" (users type their own incident) and keeps
--    "Emergency" (used by the big emergency button; hidden from the dropdown).
-- 2. Moves every past report from an old type to the closest new type; reports with no
--    close match go to "Others". (Run 0023_new_incident_types_preview.sql first to see this.)
-- 3. Deletes all the old types.
--
-- Moving reports only UPDATEs incident rows; the report triggers fire on INSERT only,
-- so no notifications or logs are created. Everything runs in one DO block (one
-- transaction): if any step fails, nothing is changed. Safe to run again.

DO $$
DECLARE
    names text[] := ARRAY[
        'Suicide attempt', 'Earthquake', 'Cardiac arrest', 'Fire', 'Flooding',
        'Asthma attack', 'Seizure', 'Severe allergic reaction', 'Fainting',
        'Severe bleeding', 'Poisoning', 'Food poisoning', 'Heat stroke',
        'Electrical shock', 'Chemical spill', 'Gas leak', 'Physical assault',
        'Sexual assault', 'Serious bullying incident', 'Weapon-related threat',
        'Building collapse', 'Respiratory distress', 'Others'
    ];
    descriptions text[] := ARRAY[
        'Self-harm or an attempt to end one''s life',
        'Injury or danger caused by an earthquake',
        'Collapsed, not breathing normally, no pulse',
        'Fire or smoke in a building or area',
        'Flooded room, building or pathway',
        'Wheezing, tight chest, hard to breathe',
        'Shaking, stiffening or not responding',
        'Swelling of face or throat, hives, trouble breathing',
        'Sudden loss of consciousness or collapse',
        'Bleeding that will not stop or is spurting',
        'Swallowed, inhaled or touched a harmful substance',
        'Vomiting, diarrhea or cramps after eating',
        'Hot skin, confusion or collapse from heat',
        'Contact with live electricity',
        'Hazardous chemical spilled or leaking',
        'Smell of gas or a suspected gas leak',
        'Someone was physically attacked',
        'Sexual assault or harassment',
        'Serious bullying, threats or intimidation',
        'A weapon was seen or used to threaten',
        'Part of a building fell or is unsafe',
        'Severe difficulty breathing or choking',
        'Another incident; the reporter types what happened'
    ];
    -- Old type (lower-case) -> new type. Anything not listed moves to "Others".
    old_names text[] := ARRAY[
        'cardiac arrest / collapse',
        'severe difficulty breathing',
        'choking / airway obstruction',
        'seizure lasting >5 minutes',
        'anaphylaxis (severe allergy)',
        'severe bleeding',
        'unconscious / unresponsive student',
        'fainting / temporary loss of consciousness',
        'poisoning / overdose',
        'severe heatstroke',
        'asthma attack',
        'suicide'
    ];
    mapped_to text[] := ARRAY[
        'Cardiac arrest',
        'Respiratory distress',
        'Respiratory distress',
        'Seizure',
        'Severe allergic reaction',
        'Severe bleeding',
        'Fainting',
        'Fainting',
        'Poisoning',
        'Heat stroke',
        'Asthma attack',
        'Suicide attempt'
    ];
    keep text[];
    others_id bigint;
    i integer;
BEGIN
    ALTER TABLE public.incident_types
        ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS sort_order integer,
        ADD COLUMN IF NOT EXISTS is_custom boolean NOT NULL DEFAULT false;

    -- 1. The new list (shown in the apps, in this order).
    FOR i IN 1 .. array_length(names, 1) LOOP
        INSERT INTO public.incident_types (incident_name, priority_level, description, is_active, sort_order)
        VALUES (names[i], 'URGENT', descriptions[i], true, i)
        ON CONFLICT (incident_name) DO UPDATE
        SET priority_level = EXCLUDED.priority_level,
            description = EXCLUDED.description,
            is_active = true,
            sort_order = EXCLUDED.sort_order;
    END LOOP;

    -- "Emergency" stays for the big emergency button, hidden from the dropdown.
    INSERT INTO public.incident_types (incident_name, priority_level, description, is_active, sort_order)
    VALUES ('Emergency', 'URGENT', 'Emergency button report', false, NULL)
    ON CONFLICT (incident_name) DO UPDATE SET is_active = false, sort_order = NULL;

    keep := names || ARRAY['Emergency']
        || ARRAY(SELECT incident_name FROM public.incident_types WHERE is_custom);

    -- 2a. Move reports of old types that have a close match.
    FOR i IN 1 .. array_length(old_names, 1) LOOP
        UPDATE public.incident AS inc
        SET incident_types_id = (
            SELECT incident_types_id FROM public.incident_types WHERE incident_name = mapped_to[i]
        )
        FROM public.incident_types AS t
        WHERE inc.incident_types_id = t.incident_types_id
          AND lower(t.incident_name) = old_names[i]
          AND NOT (t.incident_name = ANY (keep));
    END LOOP;

    -- 2b. Everything else still on an old type goes to "Others".
    SELECT incident_types_id INTO others_id FROM public.incident_types WHERE incident_name = 'Others';
    UPDATE public.incident AS inc
    SET incident_types_id = others_id
    FROM public.incident_types AS t
    WHERE inc.incident_types_id = t.incident_types_id
      AND NOT (t.incident_name = ANY (keep));

    -- 3. Delete the old types (no report uses them any more).
    DELETE FROM public.incident_types
    WHERE NOT (incident_name = ANY (keep));
END
$$;

-- 4. "Others": the type a reporter types becomes the report's incident type.
-- The apps call this function with the typed text; it returns the id of a type with that
-- name, creating it if needed. Created types are hidden from the app lists (is_active =
-- false) and marked is_custom. Only signed-in app users and kiosks may call it.
CREATE OR REPLACE FUNCTION public.get_or_create_custom_incident_type(p_name text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
    clean_name text := left(regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'), 80);
    type_id bigint;
BEGIN
    IF coalesce(auth.jwt() ->> 'app_role', '') NOT IN ('user', 'kiosk') THEN
        RAISE EXCEPTION 'Not allowed to add incident types.' USING ERRCODE = '42501';
    END IF;
    IF clean_name = '' THEN
        RAISE EXCEPTION 'Please type the kind of incident.' USING ERRCODE = '22023';
    END IF;

    -- Reuse a type with the same name (any capitalisation), listed or typed before.
    SELECT incident_types_id INTO type_id
    FROM public.incident_types
    WHERE lower(incident_name) = lower(clean_name)
    ORDER BY is_active DESC, incident_types_id
    LIMIT 1;
    IF type_id IS NOT NULL THEN
        RETURN type_id;
    END IF;

    INSERT INTO public.incident_types (incident_name, priority_level, description, is_active, sort_order, is_custom)
    VALUES (clean_name, 'URGENT', 'Typed by the reporter under "Others"', false, NULL, true)
    ON CONFLICT (incident_name) DO UPDATE SET incident_name = EXCLUDED.incident_name
    RETURNING incident_types_id INTO type_id;
    RETURN type_id;
END
$fn$;

REVOKE ALL ON FUNCTION public.get_or_create_custom_incident_type(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_or_create_custom_incident_type(text) TO authenticated;

-- Check: all incident types now (24 rows: the 22 + "Others" shown in the apps, and
-- "Emergency" hidden, plus any typed by reporters), with how many reports use each.
SELECT t.sort_order, t.incident_name, t.is_active,
       (SELECT count(*) FROM public.incident i WHERE i.incident_types_id = t.incident_types_id) AS reports
FROM public.incident_types t
ORDER BY t.sort_order NULLS LAST, t.incident_name;
