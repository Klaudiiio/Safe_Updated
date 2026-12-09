/**
 * Emergency hotlines near USTP-CDO shown in the mobile app (Profile tab).
 * Keep in step with kiosk/src/constants/clinicContacts.ts. Numbers containing
 * "x" are placeholders and are hidden until a real number is filled in.
 */
export interface EmergencyHotline {
  /** Office name, e.g. "BFP (Fire)". */
  name: string;
  /** Numbers as written; give a label (e.g. "Smart", "Globe") to show it beside the number. */
  numbers: (string | { label: string; number: string })[];
  /** Optional short note, e.g. "Rescue & ambulance". */
  details?: string;
}

export const EMERGENCY_HOTLINES: EmergencyHotline[] = [
  {
    name: 'USTP-CDO Clinic',
    numbers: ['09xxxxxxxxx'], // TODO: replace with the clinic's real number
  },
  // Cagayan de Oro City 24/7 emergency hotlines (Operation Kahusay ug Kalinaw),
  // from the city's official poster: https://www.cagayandeoro.gov.ph/index.php/item/1822-24-7-okk-emergency-hotlines.html
  {
    name: 'Oro Rescue (CDRRMD)',
    numbers: ['911'],
    details: 'Rescue & ambulance',
  },
  {
    name: 'COCPO (Police)',
    numbers: [
      { label: 'Smart', number: '0969 465 7689' },
      { label: 'Globe', number: '0927 409 4841' },
    ],
  },
  {
    name: 'BFP (Fire)',
    numbers: ['0926 752 0623'],
  },
  {
    name: 'CSWD (Social Welfare)',
    numbers: ['0915 726 4360'],
  },
  {
    name: 'RTA (Roads & Traffic)',
    numbers: ['0906 667 0806'],
  },
];
