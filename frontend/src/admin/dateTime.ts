// Readable report dates and times, always in Philippine time (e.g. "Dec 6, 2026" and "7:11 PM").
const TIME_ZONE = 'Asia/Manila';

const dateFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const timeFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  hour: 'numeric',
  minute: '2-digit',
});

function toDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatReportDate(value: unknown): string | null {
  const date = toDate(value);
  return date ? dateFormat.format(date) : null;
}

export function formatReportTime(value: unknown): string | null {
  const date = toDate(value);
  return date ? timeFormat.format(date) : null;
}

/** "Dec 6, 2026, 7:11 PM", or null when the value is not a date. */
export function formatReportDateTime(value: unknown): string | null {
  const date = toDate(value);
  return date ? `${dateFormat.format(date)}, ${timeFormat.format(date)}` : null;
}
