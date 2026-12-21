/**
 * What the earthquake alert tells people to do once the shaking stops.
 * Keep this file the same in the mobile and kiosk apps.
 */

export interface EvacuationArea {
  /** The name people on campus know, as used in the official evacuation plan. */
  name: string;
  /** Optional: who should go there or how to find it, e.g. "For Buildings 1 to 9". */
  note?: string;
}

/**
 * The designated evacuation areas of the USTP CDO campus. Only add areas confirmed by the
 * campus DRRM or safety office. While this is empty, the alert shows the general directions
 * below without naming a place.
 *
 * Example: { name: 'Name of the area', note: 'For Buildings 1 to 9' },
 */
export const EVACUATION_AREAS: EvacuationArea[] = [
  {
    name: 'Dr. Ricardo E. Rotoras (DRER) Memorial Hall',
    note: 'Formerly known as the USTP Gymnasium',
  },
];

export const EVACUATION_STEPS: string[] = [
  'When the shaking stops, leave the building calmly. Use the stairs, never the elevator.',
  EVACUATION_AREAS.length > 0
    ? `Go to the ${EVACUATION_AREAS.length > 1 ? 'nearest ' : ''}USTP CDO evacuation area shown below.`
    : 'Go to the nearest designated evacuation area on the USTP CDO campus. Follow the evacuation signs and campus safety staff.',
  'If you cannot reach it, stay in an open space away from buildings, glass, trees, and power lines.',
  'Expect aftershocks. Do not go back inside until campus officials say it is safe.',
];
