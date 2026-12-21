/**
 * The buildings and floors people can pick when they report an incident.
 * From the USTP directory and published campus documents. To add a building, add it here.
 */

export interface CampusFloor {
  name: string;
  /** Known offices on this floor, shown to help people recognise it. */
  offices?: string;
}

export interface CampusBuilding {
  number: string;
  name: string;
  floors: CampusFloor[];
}

export const FIRST_FLOOR = '1st Floor (Ground)';

function floorsUpTo(top: number, offices: Record<number, string> = {}): CampusFloor[] {
  const names = [FIRST_FLOOR, '2nd Floor', '3rd Floor', '4th Floor', '5th Floor'];
  return names.slice(0, top).map((name, index) => ({ name, offices: offices[index + 1] }));
}

/** Used where the real number of floors is not confirmed yet. Lower it once it is. */
const UNCONFIRMED_FLOORS = 5;

export const CAMPUS_BUILDINGS: CampusBuilding[] = [
  {
    number: '3',
    name: 'Integrated Technology Building (ITB)',
    floors: floorsUpTo(UNCONFIRMED_FLOORS, {
      1: 'Office of Student Affairs, Guidance Services Unit (Room 03-103)',
    }),
  },
  {
    number: '9',
    name: 'Information and Communications Technology (ICT) Building',
    floors: floorsUpTo(UNCONFIRMED_FLOORS),
  },
  {
    number: '23',
    name: 'Learning Resource Center (LRC)',
    floors: floorsUpTo(4, {
      2: 'Graduate Library, Electronic Library',
      3: 'Main Library',
      4: 'Center for Entrepreneurship and Technology',
    }),
  },
  {
    number: '41',
    name: 'Science Complex',
    floors: floorsUpTo(5, {
      1: 'Medical Clinic (Room 41-101)',
      5: 'College of Science and Mathematics (Room 507)',
    }),
  },
  {
    number: '42',
    name: 'College of Science and Technology Education',
    floors: floorsUpTo(5, { 5: 'College office (Room 501)' }),
  },
  {
    number: '43',
    name: 'Engineering Building',
    floors: floorsUpTo(UNCONFIRMED_FLOORS, { 1: 'College of Engineering and Architecture' }),
  },
  {
    number: '47',
    name: 'College of Technology Building',
    floors: floorsUpTo(UNCONFIRMED_FLOORS, { 1: 'College of Technology' }),
  },
];

/** Picked when the place is not in the list; the person then types it. */
export const OTHER_PLACE = 'other';
export const FLOOR_NOT_SURE = 'Floor not sure';

export interface CampusLocation {
  /** A building number, OTHER_PLACE, or '' when nothing is picked yet. */
  building: string;
  floor: string;
  /** Room or landmark; for OTHER_PLACE, the place itself. */
  detail: string;
}

export const EMPTY_LOCATION: CampusLocation = { building: '', floor: '', detail: '' };

/** The text saved with the report, or '' while something required is still missing. */
export function formatCampusLocation({ building, floor, detail }: CampusLocation): string {
  const typed = detail.trim();
  if (building === OTHER_PLACE) return typed;
  const match = CAMPUS_BUILDINGS.find((item) => item.number === building);
  if (!match || !floor) return '';
  return [`Building ${match.number} - ${match.name}`, floor, typed].filter(Boolean).join(', ');
}
