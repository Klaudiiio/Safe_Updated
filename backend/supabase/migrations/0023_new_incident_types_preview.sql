-- PREVIEW ONLY (changes nothing). Run this before 0023_new_incident_types.sql.
-- Lists every current incident type, how many reports use it, and the new type those
-- reports will be moved to. Types marked "(deleted)" are removed after their reports move.

WITH new_types(name) AS (
    VALUES
        ('Suicide attempt'), ('Earthquake'), ('Cardiac arrest'), ('Fire'), ('Flooding'),
        ('Asthma attack'), ('Seizure'), ('Severe allergic reaction'), ('Fainting'),
        ('Severe bleeding'), ('Poisoning'), ('Food poisoning'), ('Heat stroke'),
        ('Electrical shock'), ('Chemical spill'), ('Gas leak'), ('Physical assault'),
        ('Sexual assault'), ('Serious bullying incident'), ('Weapon-related threat'),
        ('Building collapse'), ('Respiratory distress'), ('Others'), ('Emergency')
),
mapping(old_name, new_name) AS (
    VALUES
        ('cardiac arrest / collapse', 'Cardiac arrest'),
        ('severe difficulty breathing', 'Respiratory distress'),
        ('choking / airway obstruction', 'Respiratory distress'),
        ('seizure lasting >5 minutes', 'Seizure'),
        ('anaphylaxis (severe allergy)', 'Severe allergic reaction'),
        ('severe bleeding', 'Severe bleeding'),
        ('unconscious / unresponsive student', 'Fainting'),
        ('fainting / temporary loss of consciousness', 'Fainting'),
        ('poisoning / overdose', 'Poisoning'),
        ('severe heatstroke', 'Heat stroke'),
        ('asthma attack', 'Asthma attack'),
        ('suicide', 'Suicide attempt')
)
SELECT
    t.incident_types_id,
    t.incident_name AS current_type,
    (SELECT count(*) FROM public.incident i WHERE i.incident_types_id = t.incident_types_id) AS reports,
    CASE
        WHEN t.incident_name IN (SELECT name FROM new_types) THEN '(kept)'
        ELSE COALESCE((SELECT m.new_name FROM mapping m WHERE m.old_name = lower(t.incident_name)), 'Others')
             || '  (deleted)'
    END AS reports_move_to
FROM public.incident_types t
ORDER BY (t.incident_name IN (SELECT name FROM new_types)), t.incident_name;
