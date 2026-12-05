// Degree programs offered at USTP Cagayan de Oro, grouped by college.
// Edit this list to add, rename or remove programs; the sign-up and
// profile screens both read from it.

export interface ProgramGroup {
  college: string;
  programs: string[];
}

export const USTP_PROGRAM_GROUPS: ProgramGroup[] = [
  {
    college: 'College of Engineering and Architecture (CEA)',
    programs: [
      'BS Architecture',
      'BS Civil Engineering',
      'BS Computer Engineering',
      'BS Electrical Engineering',
      'BS Electronics Engineering',
      'BS Geodetic Engineering',
      'BS Mechanical Engineering',
    ],
  },
  {
    college: 'College of Technology (COT)',
    programs: [
      'BS Autotronics',
      'BS Electro-Mechanical Technology',
    ],
  },
  {
    college: 'College of Information Technology and Computing (CITC)',
    programs: [
      'BS Information Technology',
      'BS Computer Science',
      'BS Data Science',
      'BS Technology Communication Management',
    ],
  },
  {
    college: 'College of Science and Mathematics (CSM)',
    programs: [
      'BS Applied Mathematics',
      'BS Applied Physics',
      'BS Chemistry',
      'BS Environmental Science',
      'BS Food Technology',
    ],
  },
  {
    college: 'College of Science and Technology Education (CSTE)',
    programs: [
      'Bachelor of Secondary Education - Mathematics',
      'Bachelor of Secondary Education - Science',
      'Bachelor of Technology and Livelihood Education',
      'Bachelor of Technical-Vocational Teacher Education',
    ],
  },
  {
    college: 'College of Medicine',
    programs: ['Doctor of Medicine'],
  },
  {
    college: 'Non-student',
    programs: ['Faculty / Staff'],
  },
];
