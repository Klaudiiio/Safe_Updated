BEGIN;

INSERT INTO public.incident_types (incident_name, priority_level, description)
VALUES
    ('Cardiac Arrest / Collapse', 'URGENT', 'Unconscious, not breathing normally, no pulse'),
    ('Severe Difficulty Breathing', 'URGENT', 'Asthma attack, choking, turning blue'),
    ('Seizure Lasting >5 Minutes', 'URGENT', 'Repeated seizures or not waking up afterward'),
    ('Anaphylaxis (Severe Allergy)', 'URGENT', 'Swollen throat, wheezing, collapse after food, sting, or medicine'),
    ('Severe Bleeding', 'URGENT', 'Blood soaking clothing or spurting from a wound'),
    ('Unconscious / Unresponsive Student', 'URGENT', 'Fainting that does not resolve quickly'),
    ('Suspected Stroke', 'URGENT', 'Face drooping, arm weakness, speech difficulty'),
    ('Major Head or Neck Injury', 'URGENT', 'Fall from height, sports collision, possible spinal injury'),
    ('Severe Burns', 'URGENT', 'Electrical burns, large-area burns, facial burns'),
    ('Poisoning / Overdose', 'URGENT', 'Ingesting chemicals, medications, or unknown substances'),
    ('Severe Chest Pain', 'URGENT', 'Severe or persistent chest pain or pressure'),
    ('Severe Heatstroke', 'URGENT', 'Confusion or collapse after heat exposure'),
    ('Severe Hypothermia', 'URGENT', 'Confusion or collapse after cold exposure'),
    ('Choking / Airway Obstruction', 'URGENT', 'Unable to breathe, speak, or cough effectively'),
    ('Small Cuts or Abrasions', 'MINOR', 'Clean and bandage'),
    ('Minor Sprain or Strain', 'MINOR', 'Rest, ice, compression'),  
    ('Small Bruise', 'MINOR', 'Ice pack and rest'),
    ('Suspected Fracture / Broken Bone', 'MINOR', 'Suspected broken bone after an injury'),
    ('Dislocated Joint', 'MINOR', 'Possible dislocation or abnormal joint position'),
    ('Eye Injury', 'MINOR', 'Eye injury or sudden change in vision'),
    ('Dental Injury', 'MINOR', 'Broken or knocked-out tooth'),
    ('Minor Head Injury', 'MINOR', 'Minor bump or impact to the head'),
    ('Minor Burns', 'MINOR', 'Small or superficial burn'),
    ('Brief Dizziness', 'MINOR', 'Hydration and observation'),
    ('Mild Fever', 'MINOR', 'Clinic assessment'),
    ('Headache', 'MINOR', 'Rest and evaluation'),
    ('Stomachache / Nausea', 'MINOR', 'Observe and hydrate'),
    ('Nosebleed', 'MINOR', 'First aid and monitoring'),
    ('Minor Allergic Rash', 'MINOR', 'Monitor for worsening symptoms'),
    ('Fainting / Temporary Loss of Consciousness', 'MINOR', 'Brief fainting with recovery'),
    ('Vomiting', 'MINOR', 'Vomiting or difficulty keeping fluids down'),
    ('Diarrhea', 'MINOR', 'Diarrhea or related stomach symptoms'),
    ('Asthma Attack', 'MINOR', 'Mild asthma symptoms; severe breathing difficulty is an emergency'),
    ('Severe Menstrual Pain', 'MINOR', 'Severe menstrual pain requiring clinic assessment'),
    ('Suicide', 'URGENT', 'Immediate suicide or self-harm concern requiring urgent support')
ON CONFLICT (incident_name) DO NOTHING;

COMMIT;
