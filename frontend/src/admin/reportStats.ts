// The numbers behind the printable reports. Dates always count in Philippine time.
import type { Incident } from './data/mockData';

export type ReportIncident = Pick<
  Incident,
  'id' | 'type' | 'building' | 'location' | 'reportedAt' | 'status'
>;

/** A month of a year, or the whole year when month is null. month is 1 to 12. */
export interface ReportPeriod {
  year: number;
  month: number | null;
}

export interface CountRow {
  label: string;
  count: number;
}

export interface ReportStats {
  total: number;
  pending: number;
  assigned: number;
  resolved: number;
  /** Whole percent, or null when there were no incidents. */
  resolvedPercent: number | null;
  /** One entry per day of the month, or per month of the year. */
  trend: CountRow[];
  byType: CountRow[];
  byLocation: CountRow[];
  byTimeOfDay: CountRow[];
}

export const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

// The Philippines is UTC+8 all year.
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;

/** The Philippine calendar parts of a moment. */
export function manilaParts(ms: number) {
  const shifted = new Date(ms + MANILA_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
  };
}

export function periodLabel({ year, month }: ReportPeriod): string {
  return month === null ? String(year) : `${MONTH_NAMES[month - 1]} ${year}`;
}

export function previousPeriod({ year, month }: ReportPeriod): ReportPeriod {
  if (month === null) return { year: year - 1, month: null };
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
}

/** Start (included) and end (not included) of a period. */
export function periodRange({ year, month }: ReportPeriod): { startMs: number; endMs: number } {
  const start = month === null ? Date.UTC(year, 0, 1) : Date.UTC(year, month - 1, 1);
  const end = month === null ? Date.UTC(year + 1, 0, 1) : Date.UTC(year, month, 1);
  return { startMs: start - MANILA_OFFSET_MS, endMs: end - MANILA_OFFSET_MS };
}

export function incidentsInPeriod<T extends { reportedAt?: string }>(
  incidents: T[],
  period: ReportPeriod
): T[] {
  const { startMs, endMs } = periodRange(period);
  return incidents.filter((incident) => {
    const ms = Date.parse(incident.reportedAt ?? '');
    return ms >= startMs && ms < endMs;
  });
}

export function incidentPlace(incident: Pick<ReportIncident, 'building' | 'location'>): string {
  const parts = [incident.building, incident.location]
    .map((part) => (part ?? '').trim())
    .filter((part) => part && part !== '—');
  return parts.join(', ') || 'Not specified';
}

/** Counts labels, treating different capitals and spacing as the same; most frequent first. */
function countLabels(labels: string[]): CountRow[] {
  const rows = new Map<string, CountRow>();
  for (const raw of labels) {
    const label = raw.trim().replace(/\s+/g, ' ');
    const key = label.toLowerCase();
    const row = rows.get(key);
    if (row) row.count += 1;
    else rows.set(key, { label, count: 1 });
  }
  return [...rows.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** Keeps the largest rows and adds the rest up as one, so the counts still match the total. */
export function topRows(rows: CountRow[], limit: number): CountRow[] {
  if (rows.length <= limit) return rows;
  const rest = rows.slice(limit - 1);
  return [
    ...rows.slice(0, limit - 1),
    {
      label: `All others (${rest.length})`,
      count: rest.reduce((sum, row) => sum + row.count, 0),
    },
  ];
}

const TIMES_OF_DAY = [
  'Midnight to 6 AM',
  '6 AM to noon',
  'Noon to 6 PM',
  '6 PM to midnight',
];

/** Statistics for incidents that all belong to the given period. */
export function buildReportStats(incidents: ReportIncident[], period: ReportPeriod): ReportStats {
  const trend: CountRow[] =
    period.month === null
      ? MONTH_NAMES.map((name) => ({ label: name.slice(0, 3), count: 0 }))
      : Array.from(
          { length: new Date(Date.UTC(period.year, period.month, 0)).getUTCDate() },
          (_, index) => ({ label: String(index + 1), count: 0 })
        );
  const byTimeOfDay = TIMES_OF_DAY.map((label) => ({ label, count: 0 }));

  for (const incident of incidents) {
    const parts = manilaParts(Date.parse(incident.reportedAt ?? ''));
    trend[(period.month === null ? parts.month : parts.day) - 1].count += 1;
    byTimeOfDay[Math.floor(parts.hour / 6)].count += 1;
  }

  const total = incidents.length;
  const countStatus = (status: Incident['status']) =>
    incidents.filter((incident) => incident.status === status).length;
  const resolved = countStatus('resolved');

  return {
    total,
    pending: countStatus('pending'),
    assigned: countStatus('assigned'),
    resolved,
    resolvedPercent: total ? Math.round((resolved / total) * 100) : null,
    trend,
    byType: countLabels(incidents.map((incident) => incident.type)),
    byLocation: countLabels(incidents.map(incidentPlace)),
    byTimeOfDay,
  };
}
