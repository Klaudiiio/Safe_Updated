/**
 * USTP-CDO clinic contacts shown on the kiosk tab.
 * Edit this list to change what the kiosk displays; it needs a new build
 * (or a reload in Expo Go) to show up.
 */
export interface ClinicContact {
  /** Who to reach, e.g. "University Clinic" or "Campus Nurse on Duty". */
  name: string;
  /** Phone numbers or local extensions, shown exactly as written. */
  numbers: string[];
  /** Optional extra line: room, building, or office hours. */
  details?: string;
}

export const CLINIC_CONTACTS: ClinicContact[] = [
  {
    name: 'Clinic',
    numbers: ['09xxxxxxxxx'], // TODO: replace with the clinic's real number
    details: 'USTP-CDO Clinic',
  },
];
