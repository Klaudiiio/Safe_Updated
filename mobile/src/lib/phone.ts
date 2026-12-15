export const PHONE_HELP = 'Please enter a valid mobile number, like 0917 123 4567.';

/**
 * Returns the number as 09XXXXXXXXX, or null when it is not a Philippine mobile number.
 * Accepts 0917…, 917…, 63917… and +63917…, with or without spaces and dashes.
 */
export function normalizeMobileNumber(value: string): string | null {
  const compact = value.replace(/[\s().-]/g, '');
  const match = /^(?:\+?63|0)?(9\d{9})$/.exec(compact);
  return match ? `0${match[1]}` : null;
}
