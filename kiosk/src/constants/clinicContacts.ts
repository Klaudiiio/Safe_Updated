/**
 * USTP-CDO clinic contacts shown on the kiosk tab.
 * Edit this list to change what the kiosk displays; it needs a new build
 * (or a reload in Expo Go) to show up.
 */
export interface ClinicContact {
  /** Who to reach, e.g. "University Clinic" or "Campus Nurse on Duty". */
  name: string;
  /**
   * Phone numbers or local extensions, shown exactly as written. Give an object
   * with a label (e.g. the network, "Smart" or "Globe") to show that label
   * right beside its number.
   */
  numbers: (string | { label: string; number: string })[];
  /** Optional extra line: room, building, or office hours. */
  details?: string;
}

export const CLINIC_CONTACTS: ClinicContact[] = [
  {
    name: 'Clinic',
    numbers: ['09xxxxxxxxx'], // TODO: replace with the clinic's real number
    details: 'USTP-CDO Clinic',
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
