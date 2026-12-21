import { useCallback, useEffect, useState, useMemo, useRef } from 'react';
import { type SupabaseClient } from '@supabase/supabase-js';
import {
  Activity,
  Bell,
  CheckCircle2,
  CircleAlert,
  ChevronRight,
  ClipboardList,
  Download,
  FileText,
  History,
  LogOut,
  MapPin,
  Menu,
  Navigation,
  Search,
  AlertTriangle,
  X,
  RefreshCw,
  ExternalLink,
  User,
  Users,
  Trash2,
  Phone,
} from 'lucide-react';
import { getGlobalRealtimeClient } from './App';
import { diagnoseConnection, friendlyError, trackedFetch } from './connection';
import { ReporterPhone, formatPhone } from './ReporterPhone';
import { playReportSound, unlockReportSound, watchReportSound } from './reportSound';

interface StaffDashboardProps {
  displayName: string;
  onLogout: () => void;
  globalRealtimeStatus?: 'disconnected' | 'connecting' | 'connected' | 'error';
  latestGlobalEvent?: {
    id: string;
    sourceTable: 'earthquake_monitoring' | 'notification' | 'responder_notification';
    eventType: string;
    receivedAt: string;
    payload: Record<string, any>;
  } | null;
}

interface IncidentReport {
  incident_id: number;
  description?: string;
  location_description?: string;
  location_id?: number;
  building?: string;
  floor?: string;
  priority_level?: string;
  priority?: string;
  severity?: string;
  status?: string;
  reported_at?: string;
  created_at?: string;
  incident_types_id?: number;
  incident_name?: string;
  user_id?: number;
  reporter_name?: string;
  reporter_phone_number?: string | null;
  reporterUsername?: string;
  username?: string;
  assigned_responder_id?: number | null;
  assigned_responder_name?: string | null;
  // Who handled a resolved case. They are free again, so this is not a current assignment.
  resolved_responder_name?: string | null;
  has_responder_assignment?: boolean;
  assignment_state?: 'assigned' | 'unassigned';
  assignment_mismatch?: boolean;
}

interface IncidentLogEntry {
  log_id?: number | string;
  id?: number | string;
  incident_id: number | null;
  responders_id: number | null;
  responder_name?: string;
  incident_label?: string;
  type?: string;
  reporter?: string;
  reporterUsername?: string;
  username?: string;
  building?: string;
  floor?: string;
  status?: string;
  priority?: string;
  action: string;
  action_time: string;
  isFallbackReport?: boolean;
}

type ClinicIncidentStatus = 'PENDING' | 'ASSIGNED' | 'RESOLVED';

interface IncidentLogTableRow {
  id: string | number;
  incidentId: string | number;
  type: string;
  action: string;
  reporter: string;
  reporterPhone: string;
  timestamp: string;
  building: string;
  floor: string;
  assignedResponder: string;
  status: ClinicIncidentStatus;
  priority: string;
}

interface IncidentAlertItem {
  incidentId: string;
  typeLabel: string;
  locationDescription: string;
  description: string;
  status: string;
  reporterName: string;
  reporterPhone: string;
  reportedAt?: string;
}

interface Responder {
  responders_id?: number;
  responder_id?: number;
  id?: number;
  name: string;
  availability_status: string;
  user_type?: string;
  contact_number?: string;
  email?: string;
}

interface NotificationItem {
  id: string | number;
  responderNotificationId?: number;
  title: string;
  message: string;
  time: string;
  type: string;
  unread: boolean;
  incidentId?: number;
  earthquakeEvent?: EarthquakeEvent;
  earthquakeEventId?: string;
  status?: string;
  sortTimestamp?: number;
  details: Array<{ label: string; value: string }>;
}

const FLOOR_NOT_GIVEN = 'Floor not specified';

/** The floor named in a reported location, e.g. "Building 23, 3rd Floor" gives "3rd Floor". */
function floorFromLocation(location: unknown): string {
  const match = String(location ?? '').match(/\b(?:(?:ground|\d+(?:st|nd|rd|th))\s+floor|floor\s+\d+)\b/i);
  return match ? match[0] : FLOOR_NOT_GIVEN;
}

function formatNotificationDetail(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  const formatted = String(value).trim();
  return formatted || null;
}

// Readable dates and times, always in Philippine time: "Dec 6, 2026" and "7:11 PM".
const REPORT_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Manila',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const REPORT_TIME_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Manila',
  hour: 'numeric',
  minute: '2-digit',
});

function toValidDate(value: unknown): Date | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatReportDate(value: unknown): string | null {
  const date = toValidDate(value);
  return date ? REPORT_DATE_FORMAT.format(date) : null;
}

function formatReportTime(value: unknown): string | null {
  const date = toValidDate(value);
  return date ? REPORT_TIME_FORMAT.format(date) : null;
}

function formatNotificationDate(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const date = toValidDate(value);
  return date
    ? `${REPORT_DATE_FORMAT.format(date)}, ${REPORT_TIME_FORMAT.format(date)}`
    : formatNotificationDetail(value);
}

function createNotificationDetails(
  entries: Array<[string, unknown]>
): Array<{ label: string; value: string }> {
  return entries.flatMap(([label, value]) => {
    const formatted = formatNotificationDetail(value);
    return formatted ? [{ label, value: formatted }] : [];
  });
}

export type EarthquakeClassification = 'monitoring' | 'advisory' | 'earthquake_alert';

type ClinicDashboardTab =
  | 'dashboard'
  | 'active-incidents'
  | 'assignments'
  | 'accepted'
  | 'logs'
  | 'notifications'
  | 'roster';

const CLINIC_DASHBOARD_TABS: ClinicDashboardTab[] = [
  'dashboard',
  'active-incidents',
  'assignments',
  'accepted',
  'logs',
  'notifications',
  'roster',
];
const CLINIC_DASHBOARD_TAB_STORAGE_KEY = 'clinic_staff_current_tab';

function getInitialClinicDashboardTab(): ClinicDashboardTab {
  if (typeof window === 'undefined') return 'dashboard';
  const savedTab = window.localStorage.getItem(CLINIC_DASHBOARD_TAB_STORAGE_KEY);
  return CLINIC_DASHBOARD_TABS.find((tab) => tab === savedTab) ?? 'dashboard';
}

interface MagnitudeMonitoringBand {
  min_magnitude: number;
  max_magnitude: number;
  radius_km: number;
}

interface EarthquakeFeedMetadata {
  center?: { latitude: number; longitude: number } | null;
  radius_km: number;
  blind_zone_km: number;
  magnitude_monitoring_radii: MagnitudeMonitoringBand[];
}

interface EarthquakeEvent {
  id: string;
  external_event_id?: string;
  magnitude: number | null;
  place: string;
  time: number | string;
  event_occurred_at?: string;
  evaluated_at?: string;
  url?: string;
  depth_km: number | null;
  distance_from_cdo_km: number;
  reported_intensity?: string | null;
  classification?: EarthquakeClassification;
  source: string;
  alert_detected_at?: string | null;
  alert_expires_at?: string | null;
  alert_active?: boolean;
  acknowledged?: boolean;
  is_simulation?: boolean;
  isOptimistic?: boolean;
}

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL?.replace(/\/+$/, '');
const SUPABASE_KEY =
  import.meta.env.VITE_SUPABASE_ANON_KEY ??
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

const EARTHQUAKE_POLLING_FALLBACK_MS = 5 * 1000;
const SUCCESS_NOTICE_MS = 6 * 1000;
const READ_NOTIFICATIONS_KEY = 'clinic_read_notification_ids';
const MAX_READ_NOTIFICATIONS = 2000;

// Which notifications were marked as read is remembered in this browser only.
function loadReadNotificationIds(): Set<number> {
  try {
    const saved = JSON.parse(localStorage.getItem(READ_NOTIFICATIONS_KEY) || '[]');
    return new Set(Array.isArray(saved) ? saved.filter((id) => Number.isSafeInteger(id)) : []);
  } catch {
    return new Set();
  }
}
/** A check with no answer after this long is stopped, so it cannot block the next ones. */
const EARTHQUAKE_REQUEST_TIMEOUT_MS = 20 * 1000;
/** Pauses before the Refresh button's second and third try. */
const EARTHQUAKE_REFRESH_RETRY_DELAYS_MS = [1000, 3000];

/** A failed earthquake check that may work when tried again (no connection, server busy). */
class EarthquakeFeedUnavailableError extends Error {}
const MAX_REGIONAL_EARTHQUAKE_DISTANCE_KM = 600;
// Fixed 60-second active duration for earthquake alerts
const EARTHQUAKE_ALERT_DURATION_MS = 60 * 1000;

const ASSIGNED_LIKE_STATUSES = new Set([
  'assigned',
  'accepted',
  'active',
  'responding',
  'in_progress',
  'in progress',
  'dispatched',
]);

const RESOLVED_LIKE_STATUSES = new Set([
  'resolved',
  'completed',
  'closed',
  'cancelled',
  'canceled',
]);

function getNonEmptyString(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function getResponderId(resp: Responder | null | undefined): number {
  if (!resp) return 0;
  const rawId = resp.responders_id ?? resp.responder_id ?? resp.id;
  const num = Number(rawId);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function getResponderStatusLabel(status: string | null | undefined): string {
  const normalized = String(status ?? '').trim().toLowerCase();
  if (normalized === 'available') return 'On Duty';
  if (normalized === 'offline') return 'Off Duty';
  if (normalized === 'all') return 'All';
  return normalized ? `${normalized[0].toUpperCase()}${normalized.slice(1)}` : 'Unknown';
}

function hasValidResponderAssignment(inc: IncidentReport | null | undefined): boolean {
  if (!inc) return false;
  if (typeof inc.has_responder_assignment === 'boolean') {
    return inc.has_responder_assignment;
  }
  const rid = Number(inc.assigned_responder_id ?? 0);
  return Number.isFinite(rid) && rid > 0;
}

function isIncidentAssignmentMismatch(inc: IncidentReport | null | undefined): boolean {
  if (!inc) return false;
  if (typeof inc.assignment_mismatch === 'boolean') {
    return inc.assignment_mismatch;
  }
  const normalized = normalizeClinicStatus(inc.status);
  return normalized === 'ASSIGNED' && !hasValidResponderAssignment(inc);
}

function normalizeClinicStatus(rawStatus?: string): ClinicIncidentStatus {
  const cleaned = String(rawStatus || 'pending').trim().toLowerCase();
  if (RESOLVED_LIKE_STATUSES.has(cleaned)) {
    return 'RESOLVED';
  }
  if (ASSIGNED_LIKE_STATUSES.has(cleaned)) {
    return 'ASSIGNED';
  }
  return 'PENDING';
}

function formatClinicStatusLabel(rawStatus?: string): 'Pending' | 'Assigned' | 'Resolved' {
  const normalized = normalizeClinicStatus(rawStatus);
  if (normalized === 'RESOLVED') return 'Resolved';
  if (normalized === 'ASSIGNED') return 'Assigned';
  return 'Pending';
}

function getAdminLogBadgeClass(status: string): string {
  const normalized = normalizeClinicStatus(status);
  if (normalized === 'RESOLVED') {
    return 'bg-emerald-100 text-emerald-700 border border-emerald-200 font-bold';
  }
  if (normalized === 'ASSIGNED') {
    return 'bg-blue-100 text-blue-700 border border-blue-200 font-bold';
  }
  return 'bg-sky-100 text-sky-800 border border-sky-200 font-bold';
}

function buildIncidentLogTableRows(
  sourceIncidents: IncidentReport[],
  sourceLogs: IncidentLogEntry[]
): IncidentLogTableRow[] {
  const logByIncidentKey = new Map<string, IncidentLogEntry>();
  for (const logItem of sourceLogs || []) {
    const logKey = String(logItem?.incident_id ?? '').trim();
    if (logKey && !logByIncidentKey.has(logKey)) {
      logByIncidentKey.set(logKey, logItem);
    }
  }

  return (sourceIncidents || []).map((inc, index) => {
    const incidentId = inc?.incident_id ?? index + 1;
    const incidentKey = String(incidentId).trim();
    const matchingLog =
      logByIncidentKey.get(incidentKey) ??
      (sourceLogs || []).find((logItem) => String(logItem?.id ?? '').trim() === incidentKey);

    const rawStatus = inc?.status || matchingLog?.status || 'pending';
    const normalizedStatus = normalizeClinicStatus(rawStatus);

    const incidentType =
      inc?.incident_name ||
      matchingLog?.type ||
      'Medical Emergency';

    const fallbackIdLabel =
      inc?.user_id != null && String(inc.user_id).trim() !== ''
        ? `User #${inc.user_id}`
        : 'anonymous';

    const reporter =
      getNonEmptyString(inc?.username) ||
      getNonEmptyString(inc?.reporterUsername) ||
      getNonEmptyString(inc?.reporter_name) ||
      getNonEmptyString(matchingLog?.username) ||
      getNonEmptyString(matchingLog?.reporterUsername) ||
      getNonEmptyString(matchingLog?.reporter) ||
      fallbackIdLabel;

    const timestamp =
      inc?.reported_at ||
      matchingLog?.action_time ||
      'Today';

    const building = inc?.building || matchingLog?.building || 'Main Campus';
    const floor =
      inc?.floor ||
      inc?.location_description ||
      matchingLog?.floor ||
      FLOOR_NOT_GIVEN;
    const assignedResponder =
      getNonEmptyString(inc?.assigned_responder_name) ||
      getNonEmptyString(inc?.resolved_responder_name) ||
      getNonEmptyString(matchingLog?.responder_name) ||
      '—';

    const priority =
      inc?.severity ||
      inc?.priority ||
      inc?.priority_level ||
      matchingLog?.priority ||
      'urgent';

    return {
      id: inc?.incident_id ?? matchingLog?.id ?? index + 1,
      incidentId,
      type: incidentType,
      action: matchingLog?.action || `Reported ${incidentType}`,
      reporter,
      reporterPhone: formatPhone(inc?.reporter_phone_number),
      timestamp,
      building,
      floor,
      assignedResponder,
      status: normalizedStatus,
      priority,
    };
  });
}

function isUrgentIncident(incident: IncidentReport | undefined): boolean {
  const priority = String(
    incident?.priority_level || incident?.priority || incident?.severity || ''
  ).toLowerCase();
  return ['critical', 'urgent', 'high', 'severe'].some((value) => priority.includes(value));
}

/**
 * New-incident reports, all in one popup. One report is open; the others are listed on the
 * same card, urgent ones first, so a report is never hidden behind another one. The open
 * report only changes when the staff member picks another or finishes with it, so a new
 * arrival cannot swap the card while they are assigning. The popup stays on every tab.
 */
function useIncidentAlertQueue(incidents: IncidentReport[]) {
  const [alertQueue, setAlertQueue] = useState<IncidentAlertItem[]>([]);
  const [openIncidentId, setOpenIncidentId] = useState<string | null>(null);
  const seenIncidentIdsRef = useRef<Set<string>>(new Set());

  const waitingAlerts = useMemo(() => {
    const rowsById = new Map(incidents.map((row) => [String(row.incident_id), row]));
    return alertQueue
      .filter((item) => {
        // Handled elsewhere in the meantime: drop it, unless it is the one being looked at.
        const row = rowsById.get(item.incidentId);
        return (
          item.incidentId === openIncidentId ||
          !row ||
          normalizeClinicStatus(row.status) === 'PENDING'
        );
      })
      .map((item) => ({ ...item, urgent: isUrgentIncident(rowsById.get(item.incidentId)) }))
      .sort((a, b) => Number(b.urgent) - Number(a.urgent));
  }, [alertQueue, incidents, openIncidentId]);

  const activeIncidentAlert =
    waitingAlerts.find((item) => item.incidentId === openIncidentId) ?? waitingAlerts[0] ?? null;
  const activeIncidentId = activeIncidentAlert?.incidentId ?? null;

  // Keep the open report open when more arrive.
  useEffect(() => {
    setOpenIncidentId(activeIncidentId);
  }, [activeIncidentId]);

  // Sound the siren when a report arrives, also while another one is open. Each sounds once.
  useEffect(() => {
    alertQueue.forEach((item) => playReportSound(item.incidentId));
  }, [alertQueue]);

  const dismissIncidentAlert = useCallback((incidentId: string) => {
    setAlertQueue((prev) => prev.filter((item) => item.incidentId !== incidentId));
  }, []);

  const dismissAllIncidentAlerts = useCallback(() => setAlertQueue([]), []);

  const enqueueInsertIncident = useCallback((row: Record<string, any> | null | undefined) => {
    if (!row || typeof row !== 'object') return;

    const rawId = row.incident_id ?? row.id;
    if (rawId === undefined || rawId === null || String(rawId).trim() === '') {
      return;
    }

    const incidentId = String(rawId).trim();
    if (seenIncidentIdsRef.current.has(incidentId)) {
      return;
    }
    seenIncidentIdsRef.current.add(incidentId);

    const rawType =
      (typeof row.incident_name === 'string' && row.incident_name.trim()) ||
      (typeof (row.incident_types as any)?.incident_name === 'string' &&
        (row.incident_types as any).incident_name.trim()) ||
      (typeof row.incident_type === 'string' && row.incident_type.trim()) ||
      (row.incident_types_id != null ? `Type #${row.incident_types_id}` : 'Emergency');

    const nextAlert: IncidentAlertItem = {
      incidentId,
      typeLabel: String(rawType),
      locationDescription:
        typeof row.location_description === 'string' && row.location_description.trim()
          ? row.location_description.trim()
          : 'Campus',
      description:
        typeof row.description === 'string' && row.description.trim()
          ? row.description.trim()
          : 'New incident submitted',
      status:
        typeof row.status === 'string' && row.status.trim()
          ? formatClinicStatusLabel(row.status.trim())
          : 'Pending',
      reporterName:
        getNonEmptyString(row.reporter_username) || getNonEmptyString(row.reporter_name) || '',
      reporterPhone: getNonEmptyString(row.reporter_phone_number) || '',
      reportedAt:
        typeof row.reported_at === 'string' && row.reported_at.trim()
          ? row.reported_at.trim()
          : undefined,
    };

    setAlertQueue((prev) => [...prev, nextAlert]);
  }, []);

  return {
    activeIncidentAlert,
    waitingAlerts,
    openIncidentAlert: setOpenIncidentId,
    enqueueInsertIncident,
    dismissIncidentAlert,
    dismissAllIncidentAlerts,
  };
}

interface NotificationGroup {
  key: string;
  latest: NotificationItem;
  items: NotificationItem[];
  unread: boolean;
}

/**
 * One row per incident or earthquake, so repeated updates do not push other notifications out
 * of view. New ones that still need action come first, then other new ones, then the rest.
 * Expects the newest notification first.
 */
function groupNotifications(
  items: NotificationItem[],
  pendingIncidentIds: Set<number>
): NotificationGroup[] {
  const groups = new Map<string, NotificationGroup>();
  for (const item of items) {
    const key = item.incidentId
      ? `incident-${item.incidentId}`
      : item.earthquakeEventId
      ? `earthquake-${item.earthquakeEventId}`
      : String(item.id);
    const group = groups.get(key);
    if (group) {
      group.items.push(item);
      group.unread = group.unread || item.unread;
    } else {
      groups.set(key, { key, latest: item, items: [item], unread: item.unread });
    }
  }

  const rank = ({ unread, latest }: NotificationGroup) => {
    if (!unread) return 2;
    const needsAction =
      Boolean(latest.earthquakeEventId) ||
      (latest.incidentId !== undefined && pendingIncidentIds.has(latest.incidentId));
    return needsAction ? 0 : 1;
  };
  // Sorting is stable, so each part stays newest first.
  return [...groups.values()].sort((a, b) => rank(a) - rank(b));
}

type NotificationFilter = 'all' | 'new' | 'incidents' | 'earthquakes';

const NOTIFICATION_FILTERS: Array<{
  id: NotificationFilter;
  label: string;
  matches: (item: NotificationItem) => boolean;
}> = [
  { id: 'all', label: 'All', matches: () => true },
  { id: 'new', label: 'New', matches: (item) => item.unread },
  { id: 'incidents', label: 'Incidents', matches: (item) => Boolean(item.incidentId) },
  { id: 'earthquakes', label: 'Earthquakes', matches: (item) => Boolean(item.earthquakeEventId) },
];

function getEventTimestampMs(eq: EarthquakeEvent): number {
  if (typeof eq.time === 'number' && Number.isFinite(eq.time)) return eq.time;
  if (typeof eq.time === 'string') {
    const parsed = Date.parse(eq.time);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (eq.event_occurred_at) {
    const parsed = Date.parse(eq.event_occurred_at);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function formatEarthquakeAge(eq: EarthquakeEvent): string {
  const timestampMs = eq.event_occurred_at
    ? Date.parse(eq.event_occurred_at)
    : getEventTimestampMs(eq);

  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return 'Time unavailable';

  const elapsedMinutes = Math.max(0, Math.floor((Date.now() - timestampMs) / 60_000));

  if (elapsedMinutes === 0) return 'Just now';
  if (elapsedMinutes < 60) return `${elapsedMinutes} min ago`;

  const elapsedHours = Math.floor(elapsedMinutes / 60);
  if (elapsedHours < 24) return `${elapsedHours} hr ago`;

  return `${Math.floor(elapsedHours / 24)} d ago`;
}

function getEarthquakeEventKey(eq: EarthquakeEvent | null | undefined): string {
  if (!eq) return '';
  return String(eq.external_event_id || eq.id || '').trim();
}

function normalizeRealtimeEarthquakeRow(row: any): EarthquakeEvent | null {
  if (!row || typeof row !== 'object') return null;
  const eventId = String(
    row.external_event_id || row.earthquake_event_id || row.id || ''
  ).trim();
  if (!eventId) return null;

  const rawClass = String(row.classification || '').trim().toLowerCase();
  const classification: EarthquakeClassification =
    rawClass === 'earthquake_alert' || rawClass === 'advisory' || rawClass === 'monitoring'
      ? rawClass
      : 'earthquake_alert';

  const parsedMag =
    typeof row.magnitude === 'number'
      ? row.magnitude
      : row.magnitude != null && row.magnitude !== ''
      ? Number(row.magnitude)
      : null;

  const parsedDepth =
    typeof row.depth_km === 'number'
      ? row.depth_km
      : row.depth_km != null && row.depth_km !== ''
      ? Number(row.depth_km)
      : null;

  const parsedDist =
    typeof row.distance_from_cdo_km === 'number'
      ? row.distance_from_cdo_km
      : row.distance_from_cdo_km != null && row.distance_from_cdo_km !== ''
      ? Number(row.distance_from_cdo_km)
      : 0;

  const occurredAt = row.event_occurred_at || row.created_at || row.sent_at || new Date().toISOString();

  return {
    id: eventId,
    external_event_id: row.external_event_id || eventId,
    magnitude: Number.isFinite(parsedMag as number) ? parsedMag : null,
    place: String(row.place || row.location || 'Regional Seismic Zone'),
    time: occurredAt,
    event_occurred_at: occurredAt,
    evaluated_at: row.evaluated_at || row.created_at,
    url: row.url || 'https://www.phivolcs.dost.gov.ph/',
    depth_km: Number.isFinite(parsedDepth as number) ? parsedDepth : null,
    distance_from_cdo_km: Number.isFinite(parsedDist) ? parsedDist : 0,
    reported_intensity: row.reported_intensity ?? null,
    classification,
    source: String(row.source || 'PHIVOLCS'),
    alert_detected_at: row.alert_detected_at ?? null,
    alert_expires_at: row.alert_expires_at ?? null,
    alert_active: typeof row.alert_active === 'boolean' ? row.alert_active : undefined,
    acknowledged: Boolean(row.acknowledged),
    is_simulation: Boolean(row.is_simulation) || String(row.source || '').trim().toLowerCase() === 'simulation test',
  };
}

function formatClassificationLabel(classification?: EarthquakeClassification): string {
  switch (classification) {
    case 'earthquake_alert':
      return 'Earthquake Alert';
    case 'advisory':
      return 'Advisory';
    default:
      return 'Monitoring · Recorded';
  }
}

function formatClassificationNote(classification?: EarthquakeClassification): string {
  switch (classification) {
    case 'earthquake_alert':
      return 'Meets alert threshold';
    case 'advisory':
      return 'Advisory / below-alert threshold';
    default:
      return 'Recorded / below-alert threshold';
  }
}

function getClassificationBadgeStyle(classification?: EarthquakeClassification): string {
  switch (classification) {
    case 'earthquake_alert':
      return 'bg-rose-100 text-rose-700 border border-rose-200';
    case 'advisory':
      return 'bg-amber-100 text-amber-800 border border-amber-200';
    default:
      return 'bg-slate-200/80 text-slate-700 border border-slate-300';
  }
}

/** Repair a degree sign saved with the wrong charset: "32Â° E" -> "32° E". */
function fixQuakeText(place: string): string {
  return String(place || '').replace(/Â°/g, '°').replace(/Â /g, ' ');
}

/** "012 km N 45° W of Cagwait (Surigao Del Sur)" -> "Cagwait, Surigao Del Sur". */
function shortenQuakePlace(place: string): string {
  const text = fixQuakeText(place).trim();
  if (!text) return 'Unknown location';
  const ofIndex = text.toLowerCase().lastIndexOf(' of ');
  const tail = ofIndex >= 0 ? text.slice(ofIndex + 4) : text;
  const cleaned = tail.replace(/\s*\(([^)]+)\)\s*$/, ', $1').replace(/\s+/g, ' ').trim();
  return cleaned || text;
}

/**
 * Northern Mindanao (Region X): Bukidnon, Camiguin, Lanao del Norte, Misamis Occidental,
 * Misamis Oriental, and the cities of Cagayan de Oro and Iligan. PHIVOLCS names the
 * province in brackets, e.g. "005 km N 10° E of Opol (Misamis Oriental)".
 */
const NORTHERN_MINDANAO_PATTERN =
  /\b(bukidnon|camiguin|lanao\s+del\s+norte|misamis\s+occidental|misamis\s+oriental|cagayan\s+de\s+oro|iligan)\b/i;

function isNorthernMindanaoQuake(eq: EarthquakeEvent): boolean {
  return NORTHERN_MINDANAO_PATTERN.test(String(eq.place || ''));
}

type QuakeRegionFilter = 'northern-mindanao' | 'all';

/** Tile colours for a magnitude: stronger quakes are warmer. */
function getMagnitudeTone(magnitude: number | null): string {
  if (magnitude === null || !Number.isFinite(magnitude)) return 'bg-slate-100 text-slate-500 ring-slate-200';
  if (magnitude >= 6) return 'bg-rose-600 text-white ring-rose-700';
  if (magnitude >= 5) return 'bg-orange-500 text-white ring-orange-600';
  if (magnitude >= 4) return 'bg-amber-400 text-amber-950 ring-amber-500';
  if (magnitude >= 3) return 'bg-yellow-100 text-yellow-800 ring-yellow-300';
  return 'bg-emerald-50 text-emerald-700 ring-emerald-200';
}

function formatMagnitude(magnitude: number | null): string {
  return magnitude === null || !Number.isFinite(magnitude) ? '—' : magnitude.toFixed(1);
}

function formatKm(value: number | null | undefined): string {
  const num = Number(value);
  if (value === null || value === undefined || !Number.isFinite(num)) return '—';
  return `${num >= 100 ? Math.round(num) : num.toFixed(1)} km`;
}

function isWithinBlindZone(eq: EarthquakeEvent, blindZoneKm: number): boolean {
  const dist = Number(eq.distance_from_cdo_km);
  return Number.isFinite(dist) && blindZoneKm > 0 && dist <= blindZoneKm;
}

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '/api/auth').replace(/\/+$/, '');

async function refreshClinicStaffAccessToken(signal?: AbortSignal): Promise<string> {
  const refreshToken = localStorage.getItem('clinic_staff_refresh_token');

  if (!refreshToken) {
    throw new Error('Session expired. Please sign in again.');
  }

  const response = await trackedFetch(`${API_BASE_URL}/token/refresh/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      refresh: refreshToken,
    }),
    signal,
  });

  const data = await response.json().catch(() => null);

  if (!response.ok || !data?.access) {
    throw new Error('Your session has expired. Please sign in again.');
  }

  localStorage.setItem('clinic_staff_access_token', data.access);

  if (data.refresh) {
    localStorage.setItem('clinic_staff_refresh_token', data.refresh);
  }

  return data.access;
}

async function refreshSupabaseToken(): Promise<string> {
  const djangoAccessToken = localStorage.getItem('clinic_staff_access_token');
  if (!djangoAccessToken) throw new Error('Django access token missing. Please sign in again.');

  const res = await trackedFetch(`${API_BASE_URL}/token/supabase/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${djangoAccessToken}`,
    },
  });

  if (!res.ok) {
    throw new Error('Failed to refresh Supabase access token.');
  }

  const data = await res.json();
  const newToken = data.supabase_access_token;
  if (!newToken) throw new Error('No Supabase token returned from server.');

  localStorage.setItem('clinic_staff_supabase_token', newToken);
  return newToken;
}

async function supabaseRequest(path: string, options: RequestInit = {}): Promise<any> {
  if (!SUPABASE_URL || !SUPABASE_KEY) throw new Error('Supabase is not configured.');

  let token = localStorage.getItem('clinic_staff_supabase_token');
  if (!token) {
    token = await refreshSupabaseToken();
  }

  const executeFetch = async (authToken: string) => {
    return trackedFetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      ...options,
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${authToken}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
        ...options.headers,
      },
    });
  };

  let response = await executeFetch(token);

  if (response.status === 401) {
    try {
      const freshToken = await refreshSupabaseToken();
      response = await executeFetch(freshToken);
    } catch {
      throw new Error('Your session has expired. Please sign in again.');
    }
  }

  if (!response.ok) {
    const body = await response.text();
    try {
      const parsed = JSON.parse(body);
      if (parsed.message === 'JWT expired' || parsed.code === 'PGRST303') {
        throw new Error('Supabase JWT expired.');
      }
      throw new Error(parsed.message || body);
    } catch {
      throw new Error(body || `Supabase request failed (${response.status}).`);
    }
  }

  return response.status === 204 ? null : response.json();
}

export default function ClinicStaffDashboard({
  displayName,
  onLogout,
  latestGlobalEvent,
}: StaffDashboardProps) {
  const [incidents, setIncidents] = useState<IncidentReport[]>([]);
  // Set once the server's incident list has arrived (not the empty starting list).
  const incidentsLoadedRef = useRef(false);
  // Incident ids already on screen, so a reload can spot new reports.
  const knownIncidentIdsRef = useRef<Set<string> | null>(null);
  const [responders, setResponders] = useState<Responder[]>([]);
  const [incidentLogs, setIncidentLogs] = useState<IncidentLogEntry[]>([]);
  const [logsError, setLogsError] = useState('');
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [earthquakes, setEarthquakes] = useState<EarthquakeEvent[]>([]);
  const [earthquakeError, setEarthquakeError] = useState('');
  const [earthquakeMeta, setEarthquakeMeta] = useState<EarthquakeFeedMetadata>({
    center: null,
    radius_km: 600,
    blind_zone_km: 15,
    magnitude_monitoring_radii: [],
  });
  const [dismissedQuakeIds, setDismissedQuakeIds] = useState<string[]>([]);

  const {
    activeIncidentAlert,
    waitingAlerts,
    openIncidentAlert,
    enqueueInsertIncident,
    dismissIncidentAlert,
    dismissAllIncidentAlerts,
  } = useIncidentAlertQueue(incidents);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [soundBlocked, setSoundBlocked] = useState(false);
  useEffect(() => watchReportSound(setSoundBlocked), []);
  const audioUnlockedRef = useRef(false);
  const pendingQuakeAudioIdRef = useRef<string | null>(null);
  const audioHandledQuakeIdsRef = useRef<Set<string>>(new Set());
  const latestQuakeAlertRef = useRef<EarthquakeEvent | null>(null);
  const handledGlobalEventIdRef = useRef<string | null>(null);
  const isFetchingEarthquakesRef = useRef(false);
  const earthquakeAbortRef = useRef<AbortController | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadingEarthquakes, setLoadingEarthquakes] = useState(false);
  const [submittingAssignment, setSubmittingAssignment] = useState(false);
  const [submittingResolution, setSubmittingResolution] = useState(false);
  const [error, setError] = useState('');
  const [mobileMenu, setMobileMenu] = useState(false);
  const [sidebarExpanded, setSidebarExpanded] = useState(false);
  const [currentTab, setCurrentTab] = useState<ClinicDashboardTab>(
    getInitialClinicDashboardTab
  );
  const [showNotifications, setShowNotifications] = useState(false);
  const [notificationFilter, setNotificationFilter] = useState<NotificationFilter>('all');
  const [showProfileModal, setShowProfileModal] = useState(false);

  // Modals State
  const [selectedIncidentForUpdate, setSelectedIncidentForUpdate] = useState<IncidentReport | null>(null);
  const [selectedIncidentForResolution, setSelectedIncidentForResolution] = useState<IncidentReport | null>(null);
  const [selectedResponderIdForModal, setSelectedResponderIdForModal] = useState<number>(0);
  const [selectedResponderForDetails, setSelectedResponderForDetails] = useState<Responder | null>(null);
  const [selectedEarthquakeForDetails, setSelectedEarthquakeForDetails] = useState<EarthquakeEvent | null>(null);

  // Profile Edit States
  const [editableName] = useState(displayName);
  const [editableRole] = useState('University Medical Clinic');
  const [editableEmail] = useState('clinic.dispatch@ustp.edu.ph');
  const [editablePhone] = useState('+63 912 345 6789');

  // Filter & Search States
  const [feedStatusFilter, setFeedStatusFilter] = useState<'all' | 'pending' | 'assigned'>('all');
  const [rosterFilter, setRosterFilter] = useState<'all' | 'available' | 'busy' | 'offline'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [logSearchQuery, setLogSearchQuery] = useState('');
  const [logStatusFilter, setLogStatusFilter] = useState<'ALL' | ClinicIncidentStatus>('ALL');
  const searchContainerRef = useRef<HTMLDivElement>(null);

  // Live date and time
  const [currentDateTime, setCurrentDateTime] = useState(new Date());

  useEffect(() => {
    localStorage.setItem(CLINIC_DASHBOARD_TAB_STORAGE_KEY, currentTab);
  }, [currentTab]);

  useEffect(() => {
    const timer = setInterval(() => {
      const d = new Date();
      setCurrentDateTime(d);
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (searchContainerRef.current && !searchContainerRef.current.contains(event.target as Node)) {
        // click outside handled
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [clinicNotificationItems, setClinicNotificationItems] = useState<NotificationItem[]>([]);
  const [readNotificationIds, setReadNotificationIds] = useState(loadReadNotificationIds);
  const [notificationActionError, setNotificationActionError] = useState('');
  const [deletingNotificationId, setDeletingNotificationId] = useState<number | null>(null);
  const [isClearingClinicNotifications, setIsClearingClinicNotifications] = useState(false);
  const refreshDataTimeoutRef = useRef<number | null>(null);
  // A reload that overlaps an assignment can read half-updated rows, which look like a broken
  // assignment and would be undone below. Its result is ignored; a fresh reload follows.
  const assignmentInFlightRef = useRef(false);
  const lastAssignmentAtRef = useRef(0);
  const [successNotice, setSuccessNotice] = useState<{ id: number; title: string; text: string } | null>(null);

  useEffect(() => {
    if (!successNotice) return;
    const timer = window.setTimeout(() => setSuccessNotice(null), SUCCESS_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [successNotice]);

  const loadIncidentLogs = useCallback(
    async (
      responderNameMap: Record<number, string> = {},
      incidentInfoMap: Record<number, { type: string; reporter: string; building: string; floor: string; status: string; priority: string }> = {},
      showSpinner = false
    ) => {
      if (showSpinner) setLoadingLogs(true);
      setLogsError('');

      try {
        const rawLogs = await supabaseRequest('logs?select=*&order=action_time.desc&limit=500');
        const rows = Array.isArray(rawLogs) ? rawLogs : [];

        const formattedLogs: IncidentLogEntry[] = rows.map((row: any, idx: number) => {
          const incId =
            row.incident_id !== undefined && row.incident_id !== null
              ? Number(row.incident_id)
              : null;
          const respId =
            row.responders_id !== undefined && row.responders_id !== null
              ? Number(row.responders_id)
              : row.responder_id !== undefined && row.responder_id !== null
              ? Number(row.responder_id)
              : null;

          const matchedInc = incId != null ? incidentInfoMap[incId] : undefined;

          return {
            log_id: row.log_id ?? row.id ?? `log-${idx}`,
            id: row.id ?? row.log_id ?? `log-${idx}`,
            incident_id: Number.isFinite(incId as number) ? incId : null,
            responders_id: Number.isFinite(respId as number) ? respId : null,
            responder_name:
              row.responder_name ||
              (respId && responderNameMap[respId]) ||
              (respId ? `Responder #${respId}` : 'Unassigned'),
            incident_label:
              matchedInc ? `${matchedInc.type} • ${matchedInc.floor}` : incId ? `Incident #${incId}` : 'General',
            type: row.type || matchedInc?.type,
            reporter: row.reporterUsername || row.username || row.reporter || matchedInc?.reporter,
            reporterUsername: row.reporterUsername || matchedInc?.reporter,
            username: row.username,
            building: row.building || matchedInc?.building,
            floor: row.floor || matchedInc?.floor,
            status: row.status || matchedInc?.status,
            priority: row.priority || matchedInc?.priority,
            action: String(row.action || 'Activity recorded'),
            action_time: String(row.action_time || row.created_at || new Date().toISOString()),
            isFallbackReport: false,
          };
        });

        setIncidentLogs(formattedLogs);
      } catch (err) {
        const message =
          friendlyError(err, 'Unable to load incident logs.');
        setLogsError(message);
        setIncidentLogs([]);
      } finally {
        if (showSpinner) setLoadingLogs(false);
      }
    },
    []
  );

  const loadData = useCallback(async (showSpinner = false) => {
    const startedAt = Date.now();
    const overlapsAssignment = () =>
      assignmentInFlightRef.current || startedAt < lastAssignmentAtRef.current;
    if (showSpinner) setLoading(true);
    setError('');
    try {
      let token = localStorage.getItem('clinic_staff_access_token') || '';
      if (!token) {
        throw new Error('Authentication token missing. Please sign in again.');
      }

      const executeWithToken = (
        accessToken: string,
        path: string,
        method: 'GET' | 'POST'
      ) =>
        trackedFetch(`${API_BASE_URL}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        });

      const executeWithRefresh = async (path: string, method: 'GET' | 'POST') => {
        let response = await executeWithToken(token, path, method);
        if (response.status === 401) {
          token = await refreshClinicStaffAccessToken();
          response = await executeWithToken(token, path, method);
        }
        return response;
      };

      const readDispatchData = async () => {
        const response = await executeWithRefresh('/dispatch/data/', 'GET');
        const payload = await response.json().catch(() => null);
        if (!response.ok || !payload) {
          throw new Error(
            payload?.detail ||
              payload?.error ||
              `Failed to load dispatch data (HTTP ${response.status}).`
          );
        }
        return payload;
      };

      const unassignFlaggedIncident = async (incidentId: number) => {
        const response = await executeWithRefresh(`/incidents/${incidentId}/unassign/`, 'POST');
        const responseBody = await response.text();
        let payload: unknown = null;
        try {
          payload = responseBody ? JSON.parse(responseBody) : null;
        } catch {
          payload = null;
        }
        const body =
          payload !== null && typeof payload === 'object' && !Array.isArray(payload)
            ? (payload as Record<string, unknown>)
            : null;
        if (!response.ok) {
          const detail = typeof body?.detail === 'string' ? body.detail.trim() : '';
          const normalizedDetail = detail.toLowerCase();
          const error = typeof body?.error === 'string' ? body.error : '';
          const missingRoute =
            response.status === 404 &&
            !error &&
            (!normalizedDetail || normalizedDetail === 'not found' || normalizedDetail === 'not found.');
          if (missingRoute) {
            throw new Error(
              'The backend does not have the incident unassignment endpoint yet. Restart or redeploy the Django API with the latest accounts URLs and views.'
            );
          }
          throw new Error(
            detail ||
              error ||
              `Failed to clear the responder assignment for incident #${incidentId} (HTTP ${response.status}).`
          );
        }
      };

      const getFlaggedIncidentIds = (payload: any): number[] =>
        Array.isArray(payload.incidents)
          ? Array.from(
              new Set(
                payload.incidents
                  .filter((incident: any) => incident?.assignment_mismatch === true)
                  .map((incident: any) => Number(incident.incident_id))
                  .filter((incidentId: number) => Number.isSafeInteger(incidentId) && incidentId > 0)
              )
            )
          : [];

      let data = await readDispatchData();
      if (overlapsAssignment()) return;
      const flaggedIncidentIds = getFlaggedIncidentIds(data);
      if (flaggedIncidentIds.length > 0) {
        for (const incidentId of flaggedIncidentIds) {
          await unassignFlaggedIncident(incidentId);
        }

        data = await readDispatchData();
        if (overlapsAssignment()) return;
        const stillFlaggedIncidentIds = getFlaggedIncidentIds(data);
        if (stillFlaggedIncidentIds.length > 0) {
          throw new Error(
            `Responder assignments remain flagged for incidents: ${stillFlaggedIncidentIds
              .map((incidentId) => `#${incidentId}`)
              .join(', ')}.`
          );
        }
      }

      const rawIncidents: any[] = Array.isArray(data.incidents) ? data.incidents : [];
      const rawLocations: any[] = Array.isArray(data.locations) ? data.locations : [];
      const rawResponders: Responder[] = Array.isArray(data.responders) ? data.responders : [];
      const rawResponderNotifications: any[] = Array.isArray(data.responder_notifications)
        ? data.responder_notifications
        : [];
      const rawLogs: any[] = Array.isArray(data.logs) ? data.logs : [];

      setResponders(rawResponders);

      const locationMap = new Map<string, any>();
      for (const loc of rawLocations) {
        const locId = loc.location_id ?? loc.id;
        if (locId !== undefined && locId !== null) {
          locationMap.set(String(locId), loc);
        }
      }

      const responderMap: Record<number, string> = {};
      rawResponders.forEach((resp: any) => {
        const rid = getResponderId(resp);
        if (rid) {
          responderMap[rid] = resp.name;
        }
      });

      const resolvedAssignmentByIncident = new Map<string, { id: number; name: string }>();
      rawResponderNotifications.forEach((row: any) => {
        if (
          String(row?.recipient_type || '').trim().toLowerCase() !== 'responder' ||
          String(row?.status || '').trim().toUpperCase() !== 'RESOLVED'
        ) {
          return;
        }
        const rid = Number(row.responders_id ?? 0);
        const incidentKey = String(row.incident_id ?? '').trim();
        if (!incidentKey || !(rid > 0)) return;
        const id = Number(row.responder_notification_id) || 0;
        const known = resolvedAssignmentByIncident.get(incidentKey);
        if (!known || id > known.id) {
          resolvedAssignmentByIncident.set(incidentKey, {
            id,
            name: responderMap[rid] || `Responder #${rid}`,
          });
        }
      });

      const incidentMetaMap: Record<
        number,
        { type: string; reporter: string; building: string; floor: string; status: string; priority: string }
      > = {};

      const formattedIncidents: IncidentReport[] = rawIncidents.map((row: any) => {
        const resolvedUsername =
          getNonEmptyString(row.username) ||
          getNonEmptyString(row.reporterUsername) ||
          getNonEmptyString(row.reporter_username);
        const idFallback =
          row.user_id != null && String(row.user_id).trim() !== ''
            ? `User #${row.user_id}`
            : 'Anonymous User';
        const resolvedReporterName =
          resolvedUsername ||
          getNonEmptyString(row.reporter_name) ||
          idFallback;
        const resolvedReporterUsername =
          resolvedUsername ||
          getNonEmptyString(row.reporter_name) ||
          idFallback;

        const assignedIdRaw = Number(row.assigned_responder_id ?? 0);
        const hasValidAssignment =
          typeof row.has_responder_assignment === 'boolean'
            ? row.has_responder_assignment
            : Number.isFinite(assignedIdRaw) && assignedIdRaw > 0;
        const assignedId = hasValidAssignment && assignedIdRaw > 0 ? assignedIdRaw : null;
        const assignedName = hasValidAssignment
          ? row.assigned_responder_name || (assignedId ? responderMap[assignedId] : undefined) || null
          : null;

        const resolvedIncidentName =
          row.incident_name ||
          `Medical Assistance #${row.incident_types_id || 'General'}`;

        const matchedLocation =
          row.location_id !== undefined && row.location_id !== null
            ? locationMap.get(String(row.location_id))
            : null;
        const locationDescription =
          typeof row.location_description === 'string' && row.location_description.trim()
            ? row.location_description.trim()
            : '';
        const resolvedBuilding =
          row.building ||
          locationDescription ||
          (matchedLocation?.building ? String(matchedLocation.building) : 'Main Campus');
        const resolvedFloor =
          row.floor ||
          (locationDescription
            ? floorFromLocation(locationDescription)
            : matchedLocation?.room
            ? String(matchedLocation.room)
            : FLOOR_NOT_GIVEN);

        const rawPriority =
          row.priority_level ||
          row.priority ||
          row.severity ||
          'urgent';

        const normalizedStatus = normalizeClinicStatus(row.status);
        const mismatch =
          typeof row.assignment_mismatch === 'boolean'
            ? row.assignment_mismatch
            : normalizedStatus === 'ASSIGNED' && !hasValidAssignment;

        if (row.incident_id != null) {
          incidentMetaMap[row.incident_id] = {
            type: resolvedIncidentName,
            reporter: resolvedReporterUsername,
            building: resolvedBuilding,
            floor: resolvedFloor,
            status: normalizedStatus,
            priority: String(rawPriority),
          };
        }

        return {
          ...row,
          incident_name: resolvedIncidentName,
          reporter_name: resolvedReporterName,
          reporterUsername: resolvedReporterUsername,
          username: resolvedUsername ?? row.username,
          building: resolvedBuilding,
          floor: resolvedFloor,
          priority_level: String(rawPriority).toUpperCase(),
          severity: String(rawPriority).toLowerCase(),
          assigned_responder_id: assignedId,
          assigned_responder_name: assignedName,
          resolved_responder_name:
            normalizedStatus === 'RESOLVED'
              ? resolvedAssignmentByIncident.get(String(row.incident_id ?? '').trim())?.name ?? null
              : null,
          has_responder_assignment: hasValidAssignment,
          assignment_state: hasValidAssignment ? 'assigned' : 'unassigned',
          assignment_mismatch: mismatch,
        };
      });

      incidentsLoadedRef.current = true;
      setIncidents(formattedIncidents);

      const clinicNotifications = rawResponderNotifications
        .filter((assignment) =>
          String(assignment?.recipient_type || '').trim().toLowerCase() === 'clinic' &&
          String(assignment?.audience || '').trim().toLowerCase() === 'clinic_staff' &&
          !assignment?.dismissed_at
        )
        .map((assignment, index) => {
          const parsedIncidentId = Number(assignment?.incident_id);
          const incidentId = Number.isSafeInteger(parsedIncidentId) && parsedIncidentId > 0
            ? parsedIncidentId
            : undefined;
          const rawNotificationType = String(assignment?.notification_type || 'clinic_notification').trim();
          const notificationType = rawNotificationType
            .replace(/[_-]+/g, ' ');
          const titleType = notificationType
            .split(/\s+/)
            .filter(Boolean)
            .map((part: string) => `${part[0].toUpperCase()}${part.slice(1).toLowerCase()}`)
            .join(' ');
          const title = String(assignment?.title || '').trim() ||
            (incidentId ? `${titleType} - Incident #${incidentId}` : titleType);
          const rawTimestamp = assignment?.sent_at || assignment?.assigned_at;
          const timestamp = rawTimestamp ? Date.parse(String(rawTimestamp)) : Number.NaN;
          const ageMinutes = Number.isFinite(timestamp)
            ? Math.max(0, Math.floor((Date.now() - timestamp) / 60_000))
            : null;
          const time = ageMinutes === null
            ? 'Time unavailable'
            : ageMinutes === 0
            ? 'Just now'
            : ageMinutes < 60
            ? `${ageMinutes} mins ago`
            : ageMinutes < 1440
            ? `${Math.floor(ageMinutes / 60)} hrs ago`
            : new Date(timestamp).toLocaleDateString();
          const assignmentStatus = String(assignment?.status || '').trim().toUpperCase();
          const priority = String(assignment?.priority || '').trim().toLowerCase();
          const normalizedNotificationType = rawNotificationType.toLowerCase();
          const isEarthquakeAlert = normalizedNotificationType.includes('earthquake_alert');
          const parsedNotificationId = Number(assignment?.responder_notification_id);
          const responderNotificationId =
            Number.isSafeInteger(parsedNotificationId) && parsedNotificationId > 0
              ? parsedNotificationId
              : undefined;

          return {
            id: `responder-notification-${responderNotificationId ?? index}`,
            responderNotificationId,
            title: title || 'Clinic Notification',
            message: String(assignment?.message || '').trim() ||
              'No additional notification details are available.',
            time,
            type: ['critical', 'urgent'].includes(priority) || isEarthquakeAlert
              ? 'critical'
              : normalizedNotificationType.includes('assignment')
              ? 'assigned'
              : 'info',
            unread: assignmentStatus === 'PENDING',
            incidentId,
            earthquakeEventId: String(assignment?.earthquake_event_id || '').trim() || undefined,
            status: assignmentStatus || undefined,
            sortTimestamp: Number.isFinite(timestamp) ? timestamp : 0,
            details: createNotificationDetails([
              ['Notification ID', assignment?.responder_notification_id],
              ['Notification type', rawNotificationType],
              ['Recipient type', assignment?.recipient_type],
              ['Target', assignment?.target],
              ['Audience', assignment?.audience],
              ['Priority', assignment?.priority],
              ['Delivery status', assignment?.delivery_status],
              ['Record status', assignment?.status],
              ['Responder ID', assignment?.responders_id],
              ['Sent at', formatNotificationDate(assignment?.sent_at)],
              ['Assigned at', formatNotificationDate(assignment?.assigned_at)],
              ['Earthquake event ID', assignment?.earthquake_event_id],
              ['Earthquake magnitude', assignment?.magnitude],
              ['Earthquake location', assignment?.place],
              [
                'Distance from USTP CDO',
                assignment?.distance_from_cdo_km == null
                  ? null
                  : `${assignment.distance_from_cdo_km} km`,
              ],
            ]),
          } satisfies NotificationItem;
        });
      setClinicNotificationItems(clinicNotifications);

      if (rawLogs.length > 0) {
        setLogsError('');
        setIncidentLogs(
          rawLogs.map((row: any, idx: number) => {
            const incId =
              row.incident_id !== undefined && row.incident_id !== null
                ? Number(row.incident_id)
                : null;
            const respId =
              row.responders_id !== undefined && row.responders_id !== null
                ? Number(row.responders_id)
                : null;
            const matchedInc = incId != null ? incidentMetaMap[incId] : undefined;

            return {
              log_id: row.log_id ?? row.id ?? `log-${idx}`,
              id: row.id ?? row.log_id ?? `log-${idx}`,
              incident_id: Number.isFinite(incId as number) ? incId : null,
              responders_id: Number.isFinite(respId as number) ? respId : null,
              responder_name:
                row.responder_name ||
                (respId && responderMap[respId]) ||
                (respId ? `Responder #${respId}` : 'Unassigned'),
              incident_label: matchedInc
                ? `${matchedInc.type} • ${matchedInc.floor}`
                : incId
                ? `Incident #${incId}`
                : 'General',
              type: row.type || matchedInc?.type,
              reporter:
                row.reporterUsername || row.username || row.reporter || matchedInc?.reporter,
              reporterUsername: row.reporterUsername || matchedInc?.reporter,
              username: row.username,
              building: row.building || matchedInc?.building,
              floor: row.floor || matchedInc?.floor,
              status: row.status || matchedInc?.status,
              priority: row.priority || matchedInc?.priority,
              action: String(row.action || 'Activity recorded'),
              action_time: String(
                row.action_time || row.created_at || new Date().toISOString()
              ),
              isFallbackReport: false,
            };
          })
        );
      } else {
        void loadIncidentLogs(responderMap, incidentMetaMap, false);
      }
    } catch (loadError) {
      setError(
        friendlyError(loadError, 'Unable to load incident reports and roster.')
      );
    } finally {
      if (showSpinner) setLoading(false);
    }
  }, [loadIncidentLogs]);

  const scheduleDataRefresh = useCallback(() => {
    if (refreshDataTimeoutRef.current !== null) {
      window.clearTimeout(refreshDataTimeoutRef.current);
    }

    refreshDataTimeoutRef.current = window.setTimeout(() => {
      refreshDataTimeoutRef.current = null;
      void loadData();
    }, 200);
  }, [loadData]);

  const responderLookupMap = useMemo(() => {
    const map: Record<number, string> = {};
    responders.forEach((resp) => {
      const rid = getResponderId(resp);
      if (rid) map[rid] = resp.name;
    });
    return map;
  }, [responders]);

  const incidentMetaLookupMap = useMemo(() => {
    const map: Record<
      number,
      { type: string; reporter: string; building: string; floor: string; status: string; priority: string }
    > = {};
    incidents.forEach((inc) => {
      if (inc.incident_id != null) {
        const idFallback =
          inc.user_id != null && String(inc.user_id).trim() !== ''
            ? `User #${inc.user_id}`
            : 'anonymous';
        map[inc.incident_id] = {
          type: inc.incident_name || 'Medical Emergency',
          reporter:
            getNonEmptyString(inc.username) ||
            getNonEmptyString(inc.reporterUsername) ||
            getNonEmptyString(inc.reporter_name) ||
            idFallback,
          building: inc.building || 'Main Campus',
          floor: inc.floor || inc.location_description || FLOOR_NOT_GIVEN,
          status: normalizeClinicStatus(inc.status),
          priority: inc.severity || inc.priority || inc.priority_level || 'urgent',
        };
      }
    });
    return map;
  }, [incidents]);

  const responderLookupMapRef = useRef(responderLookupMap);
  const incidentMetaLookupMapRef = useRef(incidentMetaLookupMap);

  useEffect(() => {
    responderLookupMapRef.current = responderLookupMap;
  }, [responderLookupMap]);

  useEffect(() => {
    incidentMetaLookupMapRef.current = incidentMetaLookupMap;
  }, [incidentMetaLookupMap]);

  const incidentLogDataSource = useMemo(() => {
    return buildIncidentLogTableRows(incidents, incidentLogs);
  }, [incidents, incidentLogs]);

  const filteredIncidentLogRows = useMemo(() => {
    const searchedAndFiltered = incidentLogDataSource.filter((item) => {
      const idStr = String(item.incidentId || '');
      const typeStr = String(item.type || '');
      const reporterStr = String(item.reporter || '');
      const buildingStr = String(item.building || '');
      const floorStr = String(item.floor || '');
      const assignedResponderStr = String(item.assignedResponder || '');
      const normalizedStatus = normalizeClinicStatus(item.status);
      const statusLabel = formatClinicStatusLabel(normalizedStatus);
      // Lets staff search by the date and time shown in the table, e.g. "Dec 6" or "7:11 PM".
      const whenStr = formatNotificationDate(item.timestamp) || String(item.timestamp || '');

      const q = logSearchQuery.toLowerCase().trim();
      const matchesSearch =
        !q.trim() ||
        idStr.toLowerCase().includes(q) ||
        typeStr.toLowerCase().includes(q) ||
        reporterStr.toLowerCase().includes(q) ||
        buildingStr.toLowerCase().includes(q) ||
        floorStr.toLowerCase().includes(q) ||
        assignedResponderStr.toLowerCase().includes(q) ||
        normalizedStatus.toLowerCase().includes(q) ||
        statusLabel.toLowerCase().includes(q) ||
        whenStr.toLowerCase().includes(q);

      const matchesStatus =
        logStatusFilter === 'ALL' || normalizedStatus === logStatusFilter;

      return matchesSearch && matchesStatus;
    });

    const isStrictlyCritical = (inc: IncidentLogTableRow) => {
      const p = (inc.priority || '').toLowerCase();
      const t = (inc.type || '').toLowerCase();
      return p === 'critical' || t.includes('critical');
    };

    const isHighOrUrgent = (inc: IncidentLogTableRow) => {
      const p = (inc.priority || '').toLowerCase();
      const t = (inc.type || '').toLowerCase();
      return p === 'urgent' || p === 'high' || t.includes('urgent') || t.includes('severe');
    };

    const strictCriticalList = searchedAndFiltered.filter(isStrictlyCritical);
    const urgentOrHighList = searchedAndFiltered.filter(
      (inc) => !isStrictlyCritical(inc) && isHighOrUrgent(inc)
    );
    const lowList = searchedAndFiltered.filter(
      (inc) => !isStrictlyCritical(inc) && !isHighOrUrgent(inc)
    );

    const criticalList = [...strictCriticalList, ...urgentOrHighList];

    const result: IncidentLogTableRow[] = [];
    let critIndex = 0;
    let lowIndex = 0;

    while (critIndex < criticalList.length || lowIndex < lowList.length) {
      const criticalChunk = criticalList.slice(critIndex, critIndex + 5);
      if (criticalChunk.length > 0) {
        result.push(...criticalChunk);
        critIndex += criticalChunk.length;
      }

      if (lowIndex < lowList.length) {
        result.push(lowList[lowIndex]);
        lowIndex += 1;
      } else if (criticalChunk.length === 0) {
        break;
      }
    }

    return result;
  }, [incidentLogDataSource, logSearchQuery, logStatusFilter]);

  const totalLogIncidents = incidents.length;
  const resolvedLogIncidents = incidents.filter(
    (i) => normalizeClinicStatus(i.status) === 'RESOLVED'
  ).length;

  const mostCommonLogType = useMemo(() => {
    if (!incidents.length) return 'None';
    const counts: Record<string, number> = {};
    incidents.forEach((inc) => {
      const typeName = inc.incident_name || 'Emergency Report';
      counts[typeName] = (counts[typeName] || 0) + 1;
    });
    return Object.keys(counts).reduce((a, b) => (counts[a] > counts[b] ? a : b), 'None');
  }, [incidents]);

  const handleExportIncidentLogsCsv = useCallback(() => {
    if (!filteredIncidentLogRows.length) return;

    const headers = [
      'Incident ID',
      'Incident Type',
      'Reporter',
      'Reporter Phone',
      'Timestamp',
      'Building & Floor',
      'Assigned Responder / Staff',
      'Status',
    ];
    const csvRows = [
      headers.join(','),
      ...filteredIncidentLogRows.map((item) => {
        return [
          `"${item.incidentId}"`,
          `"${item.type}"`,
          `"${item.reporter}"`,
          `"${item.reporterPhone}"`,
          `"${formatNotificationDate(item.timestamp) ?? item.timestamp}"`,
          `"${item.building} ${item.floor}"`,
          `"${item.assignedResponder}"`,
          `"${formatClinicStatusLabel(item.status)}"`,
        ].join(',');
      }),
    ];

    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `incident_logs_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    window.URL.revokeObjectURL(url);
  }, [filteredIncidentLogRows]);

  const upsertRealtimeEarthquake = useCallback(
    (rawRow: any) => {
      const normalized = normalizeRealtimeEarthquakeRow(rawRow);
      if (!normalized) return;

      const key = getEarthquakeEventKey(normalized);

      setEarthquakes((previous) => {
        const previousAlert = previous.find(
          (event) =>
            getEarthquakeEventKey(event) === key &&
            event.classification === 'earthquake_alert'
        );
        const eventToStore =
          key &&
          !dismissedQuakeIds.includes(key) &&
          previousAlert &&
          normalized.classification !== 'earthquake_alert'
            ? {
                ...previousAlert,
                ...normalized,
                classification: 'earthquake_alert' as const,
              }
            : normalized;
        const filtered = previous.filter(
          (ev) =>
            !ev.isOptimistic &&
            getEarthquakeEventKey(ev) !== key &&
            ev.id !== normalized.id &&
            ev.external_event_id !== normalized.id
        );
        return [eventToStore, ...filtered].sort(
          (a, b) => getEventTimestampMs(b) - getEventTimestampMs(a)
        );
      });
      setEarthquakeError('');
    },
    [dismissedQuakeIds]
  );

  // Consume global Realtime events emitted by App.tsx
  useEffect(() => {
    if (!latestGlobalEvent || latestGlobalEvent.id === handledGlobalEventIdRef.current) {
      return;
    }
    handledGlobalEventIdRef.current = latestGlobalEvent.id;

    const row = latestGlobalEvent.payload || {};
    if (latestGlobalEvent.sourceTable === 'earthquake_monitoring') {
      if (latestGlobalEvent.eventType === 'DELETE') {
        const oldId = String(row.external_event_id || row.id || '').trim();
        if (oldId) {
          setEarthquakes((prev) => {
            const undismissedAlertExists = prev.some(
              (event) =>
                getEarthquakeEventKey(event) === oldId &&
                event.classification === 'earthquake_alert'
            );
            if (undismissedAlertExists && !dismissedQuakeIds.includes(oldId)) {
              return prev;
            }
            return prev.filter((event) => getEarthquakeEventKey(event) !== oldId);
          });
        }
        return;
      }
      upsertRealtimeEarthquake(row);
    } else if (
      latestGlobalEvent.sourceTable === 'notification' ||
      latestGlobalEvent.sourceTable === 'responder_notification'
    ) {
      const notifType = String(row.type || row.notification_type || '').toLowerCase();
      if (notifType === 'earthquake_alert' || row.earthquake_event_id) {
        upsertRealtimeEarthquake({
          ...row,
          id: row.earthquake_event_id || row.external_event_id || row.id,
          classification: row.classification || 'earthquake_alert',
        });
      }
    }
  }, [latestGlobalEvent, upsertRealtimeEarthquake, dismissedQuakeIds]);

  // Supabase Realtime Subscription for Incident Feed & Logs (shares singleton client from App.tsx)
  useEffect(() => {
    if (!SUPABASE_URL || !SUPABASE_KEY) return;

    let isMounted = true;
    const rtClient = getGlobalRealtimeClient();
    if (!rtClient) return;

    const channelId = Math.random().toString(36).substring(2, 9);

    const hasJwtRoleAndExp = (jwt: string | null | undefined): boolean => {
      if (!jwt || typeof jwt !== 'string') return false;
      const parts = jwt.split('.');
      if (parts.length !== 3) return false;
      try {
        const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
        const payload = JSON.parse(atob(padded));
        return Boolean(
          payload &&
            typeof payload.role === 'string' &&
            payload.role.length > 0 &&
            typeof payload.exp === 'number'
        );
      } catch {
        return false;
      }
    };

    let incidentChannel: ReturnType<SupabaseClient['channel']> | null = null;

    const connectRealtimeChannels = async () => {
      let token = localStorage.getItem('clinic_staff_supabase_token');
      try {
        token = await refreshSupabaseToken();
      } catch {
        // Keep existing token if refresh fails transiently
      }

      if (!isMounted) return;

      if (hasJwtRoleAndExp(token)) {
        rtClient.realtime.setAuth(token!);
      }

      incidentChannel = rtClient
        .channel(`clinic-incident-${channelId}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'incident',
          },
          (payload) => {
            if (!isMounted) return;
            if (payload.eventType === 'INSERT') {
              enqueueInsertIncident(payload.new as Record<string, any> | null);
            }
            scheduleDataRefresh();
          }
        )
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'notification',
          },
          () => {
            if (!isMounted) return;
            scheduleDataRefresh();
          }
        )
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'responder_notification',
          },
          () => {
            if (!isMounted) return;
            scheduleDataRefresh();
          }
        )
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'logs',
          },
          () => {
            if (!isMounted) return;
            void loadIncidentLogs(
              responderLookupMapRef.current,
              incidentMetaLookupMapRef.current,
              false
            );
          }
        )
        .subscribe((status, err) => {
  if (!isMounted) return;

  switch (status) {
    case 'SUBSCRIBED':
      console.info('[Clinic Realtime] Connected successfully.');
      break;

    case 'CHANNEL_ERROR':
      console.error('[Clinic Realtime] Channel error:', err);
      break;

    case 'TIMED_OUT':
      console.warn('[Clinic Realtime] Connection timed out.');
      break;

    case 'CLOSED':
      console.warn('[Clinic Realtime] Channel closed.');
      break;

    default:
      console.info('[Clinic Realtime] Status:', status);
  }
});
    };

    void connectRealtimeChannels();

    return () => {
      isMounted = false;
      if (refreshDataTimeoutRef.current !== null) {
        window.clearTimeout(refreshDataTimeoutRef.current);
        refreshDataTimeoutRef.current = null;
      }
      if (incidentChannel) {
        void rtClient.removeChannel(incidentChannel);
      }
    };
  }, [
    enqueueInsertIncident,
    loadIncidentLogs,
    scheduleDataRefresh,
  ]);

  const loadEarthquakes = useCallback(async (showLoading = true) => {
    // A background check gives way to one that is already running. The Refresh button does
    // not: it stops that check and starts over, so a click always does something.
    if (!showLoading && isFetchingEarthquakesRef.current) return;
    isFetchingEarthquakesRef.current = true;

    earthquakeAbortRef.current?.abort();
    const controller = new AbortController();
    earthquakeAbortRef.current = controller;

    if (showLoading) setLoadingEarthquakes(true);

    const requestFeed = async () => {
      // Stops this try when it takes too long, or when a newer check replaces it.
      const attempt = new AbortController();
      const stop = () => attempt.abort();
      controller.signal.addEventListener('abort', stop);
      const timer = window.setTimeout(stop, EARTHQUAKE_REQUEST_TIMEOUT_MS);
      try {
        let token = localStorage.getItem('clinic_staff_access_token');

        if (!token) {
          throw new Error(
            'Authentication token missing. Please sign in again.'
          );
        }

        const makeRequest = (accessToken: string) => {
          return trackedFetch(`${API_BASE_URL}/earthquakes/`, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
            signal: attempt.signal,
          });
        };

        let res = await makeRequest(token);

        if (res.status === 401) {
          token = await refreshClinicStaffAccessToken(attempt.signal);
          res = await makeRequest(token);
        }

        if (res.status === 429 || res.status >= 500) {
          throw new EarthquakeFeedUnavailableError(
            `The earthquake service is not answering (HTTP ${res.status}).`
          );
        }

        if (!res.ok) {
          const errorData = await res.json().catch(() => null);

          throw new Error(
            errorData?.detail ||
            errorData?.error ||
            `Failed to load earthquake feed (HTTP ${res.status}).`
          );
        }

        return await res.json();
      } catch (err) {
        if (attempt.signal.aborted) {
          if (!controller.signal.aborted) await diagnoseConnection();
          throw new EarthquakeFeedUnavailableError('The server took too long to answer.');
        }
        // fetch() reports a lost connection as a TypeError.
        if (err instanceof TypeError) {
          throw new EarthquakeFeedUnavailableError('Could not reach the server.');
        }
        throw err;
      } finally {
        window.clearTimeout(timer);
        controller.signal.removeEventListener('abort', stop);
      }
    };

    try {
      let data: any;
      for (let attempt = 0; ; attempt += 1) {
        try {
          data = await requestFeed();
          break;
        } catch (err) {
          if (controller.signal.aborted) return;
          // Background checks run again in a few seconds anyway.
          const retryDelay = showLoading ? EARTHQUAKE_REFRESH_RETRY_DELAYS_MS[attempt] : undefined;
          if (!(err instanceof EarthquakeFeedUnavailableError) || retryDelay === undefined) throw err;
          await new Promise((resolve) => window.setTimeout(resolve, retryDelay));
          if (controller.signal.aborted) return;
        }
      }
      if (controller.signal.aborted) return;

      setEarthquakeError('');

      const parsedRadius = Number(data?.radius_km);
      const parsedBlindZone = Number(data?.blind_zone_km);
      const bands = Array.isArray(data?.magnitude_monitoring_radii)
        ? data.magnitude_monitoring_radii.filter(
            (b: any) =>
              b &&
              Number.isFinite(Number(b.min_magnitude)) &&
              Number.isFinite(Number(b.max_magnitude)) &&
              Number.isFinite(Number(b.radius_km))
          )
        : [];

      setEarthquakeMeta((prev) => ({
        center:
          data?.center &&
          Number.isFinite(Number(data.center.latitude)) &&
          Number.isFinite(Number(data.center.longitude))
            ? {
                latitude: Number(data.center.latitude),
                longitude: Number(data.center.longitude),
              }
            : prev.center,
        radius_km: Number.isFinite(parsedRadius) && parsedRadius > 0 ? parsedRadius : prev.radius_km,
        blind_zone_km:
          Number.isFinite(parsedBlindZone) && parsedBlindZone >= 0
            ? parsedBlindZone
            : prev.blind_zone_km,
        magnitude_monitoring_radii: bands.length > 0 ? bands : prev.magnitude_monitoring_radii,
      }));

      const rawFetchedList: EarthquakeEvent[] = Array.isArray(data.events) ? data.events : [];
      setEarthquakes((previous) => {
        const previousAlertsByKey = new Map(
          previous
            .filter((event) => {
              const key = getEarthquakeEventKey(event);
              return (
                key &&
                event.classification === 'earthquake_alert' &&
                !dismissedQuakeIds.includes(key)
              );
            })
            .map((event) => [getEarthquakeEventKey(event), event])
        );
        const mergedFetchedList = rawFetchedList.map((event) => {
          const key = getEarthquakeEventKey(event);
          const previousAlert = key ? previousAlertsByKey.get(key) : undefined;
          if (
            previousAlert &&
            event.classification !== 'earthquake_alert'
          ) {
            return {
              ...previousAlert,
              ...event,
              classification: 'earthquake_alert' as const,
            };
          }
          return event;
        });
        const fetchedIds = new Set(mergedFetchedList.map((ev) => getEarthquakeEventKey(ev)));
        const preserved = previous.filter((event) => {
          const k = getEarthquakeEventKey(event);
          if (fetchedIds.has(k)) return false;
          const undismissedAlert =
            k &&
            event.classification === 'earthquake_alert' &&
            !dismissedQuakeIds.includes(k);
          return Boolean(
            event.isOptimistic ||
              event.source === 'Simulation Test' ||
              undismissedAlert
          );
        });
        return [...mergedFetchedList, ...preserved];
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      const message =
        err instanceof EarthquakeFeedUnavailableError
          ? `${friendlyError(err, 'Earthquakes could not be refreshed.')} Showing the last earthquakes loaded.`
          : friendlyError(err, 'Failed to load earthquake feed.');
      console.error('Failed to load earthquake feed:', message);
      setEarthquakeError(message);
    } finally {
      // Only the newest check may clear these; a replaced one must not.
      if (earthquakeAbortRef.current === controller) {
        isFetchingEarthquakesRef.current = false;
        setLoadingEarthquakes(false);
      }
    }
  }, [dismissedQuakeIds]);

  const handleTestEarthquake = useCallback(async () => {
    setError('');
    setEarthquakeError('');

    const startMs = Date.now();
    const lockEndMs = startMs + EARTHQUAKE_ALERT_DURATION_MS;
    const optimisticKey = `sim:optimistic:${startMs}`;
    const optimisticEvent: EarthquakeEvent = {
      id: optimisticKey,
      external_event_id: optimisticKey,
      magnitude: 6.2,
      place: '[SIMULATION] Test Seismic Zone, Philippines',
      time: new Date(startMs).toISOString(),
      event_occurred_at: new Date(startMs).toISOString(),
      evaluated_at: new Date(startMs).toISOString(),
      url: 'https://earthquake.phivolcs.dost.gov.ph/',
      depth_km: 15,
      distance_from_cdo_km: 20,
      reported_intensity: 'VI',
      classification: 'earthquake_alert',
      source: 'Simulation Test',
      alert_detected_at: new Date(startMs).toISOString(),
      alert_expires_at: new Date(lockEndMs).toISOString(),
      alert_active: true,
      acknowledged: false,
      is_simulation: true,
      isOptimistic: true,
    };

    setEarthquakes((previous) => [optimisticEvent, ...previous]);

    try {
      let token = localStorage.getItem('clinic_staff_access_token');
      if (!token) {
        throw new Error('Authentication token missing. Please sign in again.');
      }

      const payload = {
        magnitude: 6.2,
        place: 'Test Seismic Zone, Philippines',
        depth_km: 15,
        distance_from_cdo_km: 20,
        reported_intensity: 'VI',
        classification: 'earthquake_alert',
      };

      const sendRequest = (accessToken: string) =>
        trackedFetch(`${API_BASE_URL}/earthquakes/simulate/`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify(payload),
        });

      let res = await sendRequest(token);
      if (res.status === 401) {
        token = await refreshClinicStaffAccessToken();
        res = await sendRequest(token);
      }

      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.event) {
        throw new Error(
          data?.detail ||
          data?.error ||
          `Failed to trigger simulation (HTTP ${res.status}).`
        );
      }

      const simEndMs = Date.now() + EARTHQUAKE_ALERT_DURATION_MS;
      const simEvent: EarthquakeEvent = {
        ...data.event,
        classification: 'earthquake_alert',
        acknowledged: false,
        alert_active: true,
        alert_expires_at: new Date(simEndMs).toISOString(),
        isOptimistic: false,
      };
      const simKey = getEarthquakeEventKey(simEvent);

      setDismissedQuakeIds((previous) =>
        previous.filter((id) => id !== simKey && id !== simEvent.id && id !== optimisticKey)
      );
      setEarthquakes((previous) => [
        simEvent,
        ...previous.filter(
          (event) =>
            event.id !== optimisticKey &&
            getEarthquakeEventKey(event) !== simKey
        ),
      ]);
      setEarthquakeError('');
    } catch (err) {
      setEarthquakes((previous) => previous.filter((event) => event.id !== optimisticKey));
      const message =
        friendlyError(err, 'Failed to trigger earthquake simulation.');
      console.error('Failed to trigger earthquake simulation:', message);
      setEarthquakeError(message);
    }
  }, []);

  useEffect(() => {
    void loadData(true);
    void loadEarthquakes();

    const dataPolling = setInterval(() => {
      void loadData();
    }, 15 * 1000);

    // Fast check for new reports: every 3 s ask Supabase only for the newest incident id
    // (a tiny request) and reload everything only when a newer one exists. New reports
    // then appear (and open the popup) within about 3 s even if Realtime misses them.
    let newestIncidentId: number | null = null;
    let checkingNewest = false;
    const newIncidentCheck = setInterval(async () => {
      if (checkingNewest || !SUPABASE_URL || !SUPABASE_KEY) return;
      checkingNewest = true;
      try {
        if (newestIncidentId === null) {
          const rows = await supabaseRequest(
            'incident?select=incident_id&order=incident_id.desc&limit=1'
          );
          const latest = Number(Array.isArray(rows) ? rows[0]?.incident_id : NaN);
          if (Number.isFinite(latest)) newestIncidentId = latest;
          return;
        }
        // Fetch any newer reports in full and open the popup for them straight away
        // (the same row Realtime would deliver), then reload the rest of the page.
        const rows = await supabaseRequest(
          `incident?select=*,incident_types(incident_name)&incident_id=gt.${newestIncidentId}&order=incident_id.asc&limit=20`
        );
        if (Array.isArray(rows) && rows.length > 0) {
          for (const row of rows) {
            const id = Number(row?.incident_id);
            if (Number.isFinite(id) && id > (newestIncidentId ?? 0)) newestIncidentId = id;
            if (normalizeClinicStatus(row?.status) === 'PENDING') {
              enqueueInsertIncident(row);
            }
          }
          void loadData();
        }
      } catch {
        // The 15 s reload above still runs.
      } finally {
        checkingNewest = false;
      }
    }, 3 * 1000);

    const earthquakePolling = setInterval(() => {
      void loadEarthquakes(false);
    }, EARTHQUAKE_POLLING_FALLBACK_MS);

    return () => {
      clearInterval(dataPolling);
      clearInterval(newIncidentCheck);
      clearInterval(earthquakePolling);
      earthquakeAbortRef.current?.abort();
    };
  }, [loadData, loadEarthquakes, enqueueInsertIncident]);

  const activeEarthquakeAlerts = useMemo(() => {
    return earthquakes.filter((eq) => {
      if (eq.classification !== 'earthquake_alert') return false;
      const key = getEarthquakeEventKey(eq);
      if (key && dismissedQuakeIds.includes(key)) return false;
      return true;
    });
  }, [earthquakes, dismissedQuakeIds]);

  const regionalEarthquakes = useMemo(
    () =>
      earthquakes.filter((eq) => {
        const distance = Number(eq.distance_from_cdo_km);
        return (
          Number.isFinite(distance) &&
          distance >= 0 &&
          distance <= MAX_REGIONAL_EARTHQUAKE_DISTANCE_KM
        );
      }),
    [earthquakes]
  );

  // The list and summary only: alerts and the feed itself are not filtered.
  const [quakeRegionFilter, setQuakeRegionFilter] = useState<QuakeRegionFilter>('northern-mindanao');
  const displayedEarthquakes = useMemo(
    () =>
      quakeRegionFilter === 'northern-mindanao'
        ? regionalEarthquakes.filter(isNorthernMindanaoQuake)
        : regionalEarthquakes,
    [regionalEarthquakes, quakeRegionFilter]
  );

  const earthquakeSummary = useMemo(() => {
    const sorted = [...displayedEarthquakes].sort(
      (a, b) => getEventTimestampMs(b) - getEventTimestampMs(a)
    );
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    let strongest: EarthquakeEvent | null = null;
    let nearest: EarthquakeEvent | null = null;
    let last24h = 0;
    let flagged = 0;
    for (const eq of sorted) {
      if (getEventTimestampMs(eq) >= dayAgo) last24h += 1;
      if (eq.classification === 'earthquake_alert' || eq.classification === 'advisory') flagged += 1;
      if (eq.magnitude !== null && (strongest?.magnitude == null || eq.magnitude > strongest.magnitude)) {
        strongest = eq;
      }
      if (!nearest || Number(eq.distance_from_cdo_km) < Number(nearest.distance_from_cdo_km)) {
        nearest = eq;
      }
    }
    return { sorted, last24h, flagged, strongest, nearest };
  }, [displayedEarthquakes]);

  const latestQuakeAlert = activeEarthquakeAlerts.reduce<EarthquakeEvent | null>(
    (latest, quake) => (!latest || getEventTimestampMs(quake) > getEventTimestampMs(latest) ? quake : latest),
    null
  );
  const isLatestQuakeSimulation = Boolean(
    latestQuakeAlert &&
      (latestQuakeAlert.is_simulation ||
        String(latestQuakeAlert.source || '').trim().toLowerCase() === 'simulation test')
  );
  latestQuakeAlertRef.current = latestQuakeAlert;
  const latestQuakeKey = getEarthquakeEventKey(latestQuakeAlert);

  const stopEarthquakeAudio = useCallback(() => {
    pendingQuakeAudioIdRef.current = null;
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
  }, []);

  const playEarthquakeAudio = useCallback((quakeId: string) => {
    const audio = audioRef.current;
    if (!audio) return;

    if (!audioUnlockedRef.current) {
      pendingQuakeAudioIdRef.current = quakeId;
      return;
    }

    audio.muted = false;
    audio.loop = true;
    audio.currentTime = 0;
    void audio.play().then(() => {
      if (pendingQuakeAudioIdRef.current === quakeId) {
        pendingQuakeAudioIdRef.current = null;
      }
    }).catch((err) => {
      pendingQuakeAudioIdRef.current = quakeId;
      audioUnlockedRef.current = false;
      console.warn('Earthquake audio is waiting for a user interaction:', err);
    });
  }, []);

  useEffect(() => {
    if (!latestQuakeAlert || !latestQuakeKey || latestQuakeAlert.acknowledged) {
      stopEarthquakeAudio();
      return;
    }

    if (audioHandledQuakeIdsRef.current.has(latestQuakeKey)) return;
    audioHandledQuakeIdsRef.current.add(latestQuakeKey);
    playEarthquakeAudio(latestQuakeKey);
  }, [latestQuakeAlert, latestQuakeKey, playEarthquakeAudio, stopEarthquakeAudio]);

  // The alert lists every active earthquake, so one click dismisses all of them.
  const handleDismissEarthquakeAlerts = useCallback(
    (quakes: EarthquakeEvent[]) => {
      const eventKeys = quakes.map((quake) => getEarthquakeEventKey(quake)).filter(Boolean);
      if (eventKeys.length === 0) return;

      stopEarthquakeAudio();
      setDismissedQuakeIds((prev) => [...new Set([...prev, ...eventKeys])]);
    },
    [stopEarthquakeAudio]
  );

  const handleAudioUserGesture = useCallback((event: any) => {
    unlockReportSound();
    const target = event.target as HTMLElement | null;
    if (target?.closest?.('[data-earthquake-dismiss="true"]')) return;

    const audio = audioRef.current;
    if (!audio || audioUnlockedRef.current) return;

    const pendingId = pendingQuakeAudioIdRef.current;
    if (pendingId && getEarthquakeEventKey(latestQuakeAlertRef.current) === pendingId) {
      audio.muted = false;
      audio.loop = true;
      audio.currentTime = 0;
      void audio.play().then(() => {
        audioUnlockedRef.current = true;
        pendingQuakeAudioIdRef.current = null;
      }).catch((err) => {
        console.warn('Unable to start earthquake audio after user interaction:', err);
      });
      return;
    }

    audio.muted = true;
    audio.loop = false;
    void audio.play().then(() => {
      audio.pause();
      audio.currentTime = 0;
      audio.muted = false;
      audioUnlockedRef.current = true;

      const waitingId = pendingQuakeAudioIdRef.current;
      if (waitingId && getEarthquakeEventKey(latestQuakeAlertRef.current) === waitingId) {
        audio.loop = true;
        audio.currentTime = 0;
        void audio.play().then(() => {
          pendingQuakeAudioIdRef.current = null;
        }).catch((err) => {
          console.warn('Unable to start the pending earthquake audio:', err);
        });
      }
    }).catch(() => {
      audio.muted = false;
    });
  }, []);

  useEffect(() => {
    const earthquakesByKey = new Map(
      earthquakes.map((event) => [getEarthquakeEventKey(event), event])
    );
    const incidentsById = new Map(
      incidents.map((incident) => [incident.incident_id, incident])
    );
    const tableNotifications = clinicNotificationItems.map((notification) => {
      const earthquakeEvent = notification.earthquakeEventId
        ? earthquakesByKey.get(notification.earthquakeEventId)
        : undefined;
      const incident = notification.incidentId
        ? incidentsById.get(notification.incidentId)
        : undefined;
      const incidentDescription = String(incident?.description || '').trim();
      const incidentLocation = incident
        ? [incident.building, incident.floor].filter(Boolean).join(', ')
        : '';
      const rawReporter = String(
        incident?.reporter_name || incident?.reporterUsername || incident?.username || ''
      ).trim();
      const normalizedReporter = rawReporter.toLowerCase();
      const reporter =
        !rawReporter ||
        normalizedReporter === 'anonymous' ||
        normalizedReporter === 'none' ||
        normalizedReporter === 'admin' ||
        /^user\s*\d*$/i.test(normalizedReporter)
          ? 'Anonymous'
          : rawReporter;
      const incidentMessage = incidentDescription
        ? `${incidentDescription}${incidentLocation ? ` at ${incidentLocation}` : ''} — Submitted by ${reporter}`
        : notification.message;
      const relatedDetails = incident
        ? createNotificationDetails([
            ['Incident type', incident.incident_name],
            ['Incident description', incident.description],
            ['Reported location', incident.location_description],
            ['Building / area', incident.building],
            ['Floor / room', incident.floor],
            ['Reporter', incident.reporter_name || incident.reporterUsername || incident.username],
            ['Reporter phone', formatPhone(incident.reporter_phone_number)],
            ['Incident status', normalizeClinicStatus(incident.status)],
            ['Incident priority', incident.priority_level || incident.priority || incident.severity],
            ['Reported at', formatNotificationDate(incident.reported_at || incident.created_at)],
            ['Assigned responder', incident.assigned_responder_name],
            ['Assigned responder ID', incident.assigned_responder_id],
            ['Assignment state', incident.assignment_state],
          ])
        : [];
      const earthquakeDetails = earthquakeEvent
        ? createNotificationDetails([
            ['Earthquake classification', earthquakeEvent.classification],
            ['Earthquake magnitude', earthquakeEvent.magnitude],
            ['Epicenter / location', earthquakeEvent.place],
            ['Distance from USTP CDO', `${earthquakeEvent.distance_from_cdo_km} km`],
            ['Depth', earthquakeEvent.depth_km == null ? null : `${earthquakeEvent.depth_km} km`],
            ['Reported intensity', earthquakeEvent.reported_intensity],
            ['Source', earthquakeEvent.source],
            [
              'Event time',
              formatNotificationDate(earthquakeEvent.event_occurred_at || earthquakeEvent.time),
            ],
            ['Alert detected at', formatNotificationDate(earthquakeEvent.alert_detected_at)],
            ['Alert expires at', formatNotificationDate(earthquakeEvent.alert_expires_at)],
            ['Alert active', earthquakeEvent.alert_active],
            ['Acknowledged', earthquakeEvent.acknowledged],
            ['Event link', earthquakeEvent.url],
          ])
        : [];
      const detailsByLabel = new Map(
        [...notification.details, ...relatedDetails, ...earthquakeDetails].map((detail) => [
          detail.label,
          detail,
        ])
      );
      // New until someone opens it or marks it as read, even when its incident was already
      // assigned or resolved. Acknowledging an earthquake alert also counts as reading it.
      const isRead = notification.responderNotificationId
        ? readNotificationIds.has(notification.responderNotificationId)
        : notification.status !== 'PENDING';
      const earthquakeHandled =
        Boolean(notification.earthquakeEventId) &&
        (notification.status === 'ACKNOWLEDGED' ||
          Boolean(earthquakeEvent?.acknowledged) ||
          dismissedQuakeIds.includes(notification.earthquakeEventId ?? ''));
      const unread = !isRead && !earthquakeHandled;

      return {
        ...notification,
        message: incidentMessage,
        earthquakeEvent,
        unread,
        details: Array.from(detailsByLabel.values()),
      };
    });

    setNotifications(
      tableNotifications.sort((a, b) => (b.sortTimestamp ?? 0) - (a.sortTimestamp ?? 0))
    );
  }, [clinicNotificationItems, incidents, earthquakes, dismissedQuakeIds, readNotificationIds]);

  // The case a staff member is still assigned to. Until it is resolved they stay busy.
  const findActiveCase = useCallback(
    (responder: Responder | null) => {
      const rid = responder ? getResponderId(responder) : null;
      if (!rid) return undefined;
      return incidents.find(
        (incident) =>
          normalizeClinicStatus(incident.status) === 'ASSIGNED' &&
          hasValidResponderAssignment(incident) &&
          Number(incident.assigned_responder_id) === rid
      );
    },
    [incidents]
  );

  const updateResponderAvailability = useCallback(
    async (
      responder: Responder,
      newStatus: string,
      options: { throwOnError?: boolean } = {}
    ) => {
      const rid = getResponderId(responder);
      if (!rid) return;

      setError('');
      try {
        const activeCase = findActiveCase(responder);
        if (activeCase && newStatus !== 'busy') {
          throw new Error(
            `${responder.name} is still assigned to Incident #${activeCase.incident_id}. Resolve it before changing their status.`
          );
        }

        // Only change the status shown on this screen. If someone assigned them to a case in
        // the meantime, the saved status is already different and nothing is updated.
        const shownStatus = responder.availability_status
          ? `eq.${encodeURIComponent(responder.availability_status)}`
          : 'is.null';
        const updated = await supabaseRequest(
          `responder?responders_id=eq.${rid}&availability_status=${shownStatus}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({
              availability_status: newStatus,
            }),
          }
        );
        if (Array.isArray(updated) && updated.length === 0) {
          setSelectedResponderForDetails(null);
          void loadData();
          throw new Error(
            `${responder.name}'s status was just changed elsewhere, so it was not updated. The latest status is being loaded.`
          );
        }

        const selectedRid = getResponderId(selectedResponderForDetails);
        if (selectedResponderForDetails && selectedRid === rid) {
          setSelectedResponderForDetails({
            ...selectedResponderForDetails,
            availability_status: newStatus,
          });
        }

        await loadData();
      } catch (err) {
        const message =
          friendlyError(err, 'Failed to update responder availability status.');
        if (options.throwOnError) {
          setError(message);
          throw err;
        }
        console.warn('Non-blocking responder availability sync warning:', message);
      }
    },
    [findActiveCase, loadData, selectedResponderForDetails]
  );

  const handleSaveIncidentAssignment = async (
    incident: IncidentReport,
    responderId: number
  ): Promise<boolean> => {
    if (normalizeClinicStatus(incident.status) !== 'PENDING') {
      setError('Only pending incidents can be assigned from this dashboard.');
      return false;
    }

    const chosenResponder = responders.find(
      (responder) => getResponderId(responder) === responderId
    );
    if (!chosenResponder || String(chosenResponder.availability_status || '').toLowerCase() !== 'available') {
      setError('Select a responder whose status is on duty.');
      return false;
    }

    setSubmittingAssignment(true);
    assignmentInFlightRef.current = true;
    setError('');

    try {
      let staffToken = localStorage.getItem('clinic_staff_access_token');
      if (!staffToken) {
        throw new Error('Clinic staff session missing. Please sign in again.');
      }

      const dispatchPayload = {
        incident_id: incident.incident_id,
        responders_id: responderId,
        notification_type: 'incident_assignment',
        target: 'responder',
        message: `Assigned to Incident #${incident.incident_id} (${incident.incident_name}) at ${incident.location_description || 'Campus'}.`,
        priority: 'normal',
        delivery_status: 'PENDING',
      };

      const sendDispatch = (accessToken: string) =>
        trackedFetch(`${API_BASE_URL}/incidents/${incident.incident_id}/assign/`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify(dispatchPayload),
        });

      let dispatchRes = await sendDispatch(staffToken);
      if (dispatchRes.status === 401) {
        staffToken = await refreshClinicStaffAccessToken();
        dispatchRes = await sendDispatch(staffToken);
      }

      const dispatchBody = await dispatchRes.json().catch(() => null);
      if (!dispatchRes.ok) {
        throw new Error(
          dispatchBody?.detail ||
            dispatchBody?.error ||
            `Failed to assign responder (${dispatchRes.status}).`
        );
      }

      // The server confirmed it: show it now and reload in the background, so the popup
      // does not stay open until the whole dashboard has been fetched again.
      lastAssignmentAtRef.current = Date.now();
      assignmentInFlightRef.current = false;
      setIncidents((previous) =>
        previous.map((item) =>
          item.incident_id === incident.incident_id
            ? {
                ...item,
                status: 'ACCEPTED',
                assigned_responder_id: responderId,
                assigned_responder_name: chosenResponder.name,
                has_responder_assignment: true,
                assignment_state: 'assigned' as const,
                assignment_mismatch: false,
              }
            : item
        )
      );
      setResponders((previous) =>
        previous.map((item) =>
          getResponderId(item) === responderId ? { ...item, availability_status: 'busy' } : item
        )
      );
      setSelectedIncidentForUpdate(null);
      setSuccessNotice({
        id: Date.now(),
        title: 'Assigned successfully',
        text: `${chosenResponder.name || 'The responder'} is now assigned to Incident #${incident.incident_id}.`,
      });
      void loadData();
      return true;
    } catch (err) {
      setError(
        friendlyError(err, 'Failed to assign responder.')
      );
      return false;
    } finally {
      assignmentInFlightRef.current = false;
      setSubmittingAssignment(false);
    }
  };

  const handleResolveIncident = async (incident: IncidentReport) => {
    setSubmittingResolution(true);
    setError('');

    try {
      let staffToken = localStorage.getItem('clinic_staff_access_token');
      if (!staffToken) {
        throw new Error('Clinic staff session missing. Please sign in again.');
      }

      const sendResolution = (accessToken: string) =>
        trackedFetch(`${API_BASE_URL}/incidents/${incident.incident_id}/resolve/`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({}),
        });

      let response = await sendResolution(staffToken);
      if (response.status === 401) {
        staffToken = await refreshClinicStaffAccessToken();
        response = await sendResolution(staffToken);
      }

      const body = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          body?.detail || `Failed to resolve incident (${response.status}).`
        );
      }

      // The server confirmed it: show it now, then reload.
      setIncidents((previous) =>
        previous.map((item) =>
          item.incident_id === incident.incident_id ? { ...item, status: 'RESOLVED' } : item
        )
      );
      setSelectedIncidentForResolution(null);
      setSuccessNotice({
        id: Date.now(),
        title: 'Resolved successfully',
        text: `Incident #${incident.incident_id} is now resolved.`,
      });
      await loadData();
    } catch (err) {
      setError(
        friendlyError(err, 'Failed to resolve incident and release responder.')
      );
    } finally {
      setSubmittingResolution(false);
    }
  };

  const openManageModal = (item: IncidentReport) => {
    setSelectedIncidentForUpdate(item);
    setSelectedResponderIdForModal(0);
    setError('');
  };

  const activeOperationalIncidents = useMemo(() => {
    return incidents.filter((item) => normalizeClinicStatus(item.status) !== 'RESOLVED');
  }, [incidents]);

  const prioritizedAndFilteredIncidents = useMemo(() => {
    let list = [...activeOperationalIncidents];
    if (feedStatusFilter !== 'all') {
      list = list.filter((item) => {
        const normalized = normalizeClinicStatus(item.status);
        if (feedStatusFilter === 'assigned') return normalized === 'ASSIGNED';
        return normalized === 'PENDING';
      });
    }

    if (searchQuery.trim()) {
      const queryTerms = searchQuery.toLowerCase().trim().split(/\s+/);
      list = list.filter((item) => {
        const idStr = String(item.incident_id);
        const typeStr = (item.incident_name ?? '').toLowerCase();
        const reporterStr = (item.reporter_name ?? '').toLowerCase();
        const locStr = (item.location_description ?? '').toLowerCase();
        const assignedStr = (item.assigned_responder_name ?? '').toLowerCase();
        const normalizedStatus = normalizeClinicStatus(item.status).toLowerCase();
        const statusLabel = formatClinicStatusLabel(item.status).toLowerCase();

        return queryTerms.every((term) =>
          idStr.includes(term) ||
          typeStr.includes(term) ||
          reporterStr.includes(term) ||
          locStr.includes(term) ||
          assignedStr.includes(term) ||
          normalizedStatus.includes(term) ||
          statusLabel.includes(term)
        );
      });
    }

    // Reports still waiting for a responder come first; assigned ones go to the end.
    // Within each group, the newest report is on top.
    return list.sort((a, b) => {
      const assignedA = normalizeClinicStatus(a.status) === 'ASSIGNED' ? 1 : 0;
      const assignedB = normalizeClinicStatus(b.status) === 'ASSIGNED' ? 1 : 0;
      if (assignedA !== assignedB) return assignedA - assignedB;
      const timeA = a.reported_at ? new Date(a.reported_at).getTime() : 0;
      const timeB = b.reported_at ? new Date(b.reported_at).getTime() : 0;
      return timeB - timeA;
    });
  }, [activeOperationalIncidents, feedStatusFilter, searchQuery]);

  const filteredResponders = useMemo(() => {
    if (rosterFilter === 'all') return responders;
    return responders.filter(
      (r) => (r.availability_status || 'offline').trim().toLowerCase() === rosterFilter
    );
  }, [responders, rosterFilter]);

  const responderStatusGroups = useMemo(() => {
    if (rosterFilter !== 'all') return [];

    const groups = new Map<string, Responder[]>();
    for (const responder of responders) {
      const rawStatus = (responder.availability_status || 'offline').trim().toLowerCase();
      const status = ['available', 'busy', 'offline'].includes(rawStatus) ? rawStatus : 'other';
      const group = groups.get(status) ?? [];
      group.push(responder);
      groups.set(status, group);
    }

    return ['available', 'busy', 'offline', 'other'].flatMap((status) => {
      const group = groups.get(status);
      return group?.length ? [{ status, responders: group }] : [];
    });
  }, [responders, rosterFilter]);

  const renderResponderCards = (roster: Responder[]) => (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
      {roster.map((resp, idx) => {
        const rid = getResponderId(resp);
        const status = (resp.availability_status || 'offline').trim().toLowerCase();
        return (
          <div
            key={rid || `resp-${idx}`}
            onClick={() => setSelectedResponderForDetails(resp)}
            className="p-5 rounded-3xl bg-slate-50 hover:bg-slate-100 border border-slate-200/80 transition cursor-pointer space-y-3"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-3">
                <div className="w-10 h-10 rounded-2xl bg-indigo-100 text-indigo-700 flex items-center justify-center font-black text-sm">
                  {resp.name.slice(0, 2).toUpperCase()}
                </div>
                <div>
                  <h4 className="text-sm font-black text-slate-900">{resp.name}</h4>
                </div>
              </div>
              <span className={`w-3 h-3 rounded-full ${
                status === 'available' ? 'bg-emerald-500' : status === 'busy' ? 'bg-amber-500' : 'bg-slate-400'
              }`} />
            </div>
            <div className="pt-2 border-t border-slate-200/60 flex items-center justify-between text-xs text-slate-600 font-medium">
              <span>Status: <strong>{getResponderStatusLabel(status)}</strong></span>
              <span className="text-indigo-600 font-bold hover:underline">View Profile</span>
            </div>
          </div>
        );
      })}
    </div>
  );

  const availableRespondersList = useMemo(() => {
    return responders.filter(
      (r) => (r.availability_status || '').trim().toLowerCase() === 'available'
    );
  }, [responders]);

  // Backup trigger for the new-incident popup. Realtime normally opens it the moment a
  // report is filed; if that connection is down, the regular reload still catches it.
  useEffect(() => {
    if (!incidentsLoadedRef.current) return;
    const known = knownIncidentIdsRef.current;
    if (known === null) {
      knownIncidentIdsRef.current = new Set(incidents.map((item) => String(item.incident_id)));
      return;
    }
    const recentCutoff = Date.now() - 15 * 60 * 1000;
    for (const item of incidents) {
      const id = String(item.incident_id);
      if (known.has(id)) continue;
      known.add(id);
      if (normalizeClinicStatus(item.status) !== 'PENDING') continue;
      const reportedMs = Date.parse(item.reported_at || item.created_at || '');
      if (Number.isFinite(reportedMs) && reportedMs < recentCutoff) continue;
      enqueueInsertIncident(item as unknown as Record<string, any>);
    }
  }, [incidents, enqueueInsertIncident]);

  // Assign straight from the new-incident popup.
  const [alertResponderId, setAlertResponderId] = useState(0);
  const [alertAssignError, setAlertAssignError] = useState('');
  const activeAlertKey = activeIncidentAlert?.incidentId ?? '';
  useEffect(() => {
    setAlertResponderId(0);
    setAlertAssignError('');
  }, [activeAlertKey]);

  // The full incident row once it has loaded (the popup can arrive a moment before it).
  const activeAlertIncident = useMemo(
    () =>
      activeAlertKey
        ? incidents.find((item) => String(item.incident_id) === activeAlertKey) ?? null
        : null,
    [incidents, activeAlertKey]
  );
  const activeAlertAlreadyAssigned = Boolean(
    activeAlertIncident && normalizeClinicStatus(activeAlertIncident.status) !== 'PENDING'
  );

  const assignFromAlert = async () => {
    if (!activeIncidentAlert || alertResponderId <= 0) return;
    setAlertAssignError('');
    const incident: IncidentReport =
      activeAlertIncident ??
      ({
        incident_id: Number(activeIncidentAlert.incidentId),
        incident_name: activeIncidentAlert.typeLabel,
        location_description: activeIncidentAlert.locationDescription,
        status: 'pending',
      } as IncidentReport);
    const ok = await handleSaveIncidentAssignment(incident, alertResponderId);
    if (ok) {
      setError('');
      dismissIncidentAlert(String(incident.incident_id));
    } else {
      setAlertAssignError('Could not assign. Check the responder is still on duty and try again.');
    }
  };

  const acceptedIncidents = useMemo(() => {
    return incidents.filter(
      (row) =>
        normalizeClinicStatus(row.status) === 'ASSIGNED' &&
        hasValidResponderAssignment(row)
    );
  }, [incidents]);

  const selectedResponderActiveCase = findActiveCase(selectedResponderForDetails);

  const pendingCount = incidents.filter(
    (row) => normalizeClinicStatus(row.status) === 'PENDING'
  ).length;
  const assignedCount = acceptedIncidents.length;

  const unreadCount = notifications.filter(n => n.unread).length;
  const notificationGroups = useMemo(
    () =>
      groupNotifications(
        notifications,
        new Set(
          incidents
            .filter((row) => normalizeClinicStatus(row.status) === 'PENDING')
            .map((row) => Number(row.incident_id))
        )
      ),
    [notifications, incidents]
  );
  const activeNotificationFilter =
    NOTIFICATION_FILTERS.find((filter) => filter.id === notificationFilter) ?? NOTIFICATION_FILTERS[0];
  const filteredNotifications = notifications.filter(activeNotificationFilter.matches);
  const otherQuakeAlerts = activeEarthquakeAlerts
    .filter((quake) => quake !== latestQuakeAlert)
    .sort((a, b) => getEventTimestampMs(b) - getEventTimestampMs(a));
  // Only clears the "new" marks: incidents stay pending and earthquake alarms are not acknowledged.
  const markNotificationsRead = (items: NotificationItem[]) => {
    const next = new Set(readNotificationIds);
    items.forEach((item) => {
      if (item.unread && item.responderNotificationId) next.add(item.responderNotificationId);
    });
    // Ids only go up, so the highest are the newest.
    const kept = [...next].sort((a, b) => b - a).slice(0, MAX_READ_NOTIFICATIONS);
    setReadNotificationIds(new Set(kept));
    try {
      localStorage.setItem(READ_NOTIFICATIONS_KEY, JSON.stringify(kept));
    } catch (err) {
      console.warn('Could not remember the read notifications:', err);
    }
  };

  // Several at once when they are updates about the same incident or earthquake.
  const deleteClinicNotifications = async (items: NotificationItem[]) => {
    const notificationIds = items
      .map((item) => item.responderNotificationId)
      .filter((id): id is number => id !== undefined);
    if (notificationIds.length === 0) return;

    setNotificationActionError('');
    setDeletingNotificationId(notificationIds[0]);
    try {
      const dismissedCount = await supabaseRequest(
        'rpc/dismiss_clinic_notifications',
        {
          method: 'POST',
          body: JSON.stringify({ p_notification_ids: notificationIds }),
        }
      );
      if (typeof dismissedCount !== 'number' || dismissedCount < 1) {
        throw new Error('The notification was not deleted. Refresh the page and try again.');
      }

      setClinicNotificationItems((current) =>
        current.filter(
          (item) =>
            item.responderNotificationId === undefined ||
            !notificationIds.includes(item.responderNotificationId)
        )
      );
    } catch (err) {
      setNotificationActionError(
        friendlyError(err, 'Failed to delete the clinic notification.')
      );
    } finally {
      setDeletingNotificationId(null);
    }
  };

  const clearClinicNotifications = async () => {
    if (
      notifications.length === 0 ||
      !window.confirm(
        'Clear all clinic notifications? Responder assignment records will be kept.'
      )
    ) {
      return;
    }

    setNotificationActionError('');
    setIsClearingClinicNotifications(true);
    try {
      const dismissedCount = await supabaseRequest(
        'rpc/dismiss_clinic_notifications',
        {
          method: 'POST',
          body: JSON.stringify({ p_notification_ids: null }),
        }
      );
      if (typeof dismissedCount !== 'number' || dismissedCount < 1) {
        throw new Error('The notifications were not cleared. Refresh the page and try again.');
      }

      setClinicNotificationItems([]);
    } catch (err) {
      setNotificationActionError(
        friendlyError(err, 'Failed to clear clinic notifications.')
      );
    } finally {
      setIsClearingClinicNotifications(false);
    }
  };

  const initials = editableName.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase();

  return (
    <div
      onPointerDownCapture={handleAudioUserGesture}
      onPointerUpCapture={unlockReportSound}
      onKeyDownCapture={handleAudioUserGesture}
      className="h-screen overflow-hidden bg-gradient-to-br from-[#F0F6FF] via-[#E0F2FE] to-[#BAE6FD] text-slate-800 flex flex-col md:flex-row antialiased"
    >
      {/* Hidden Audio Element */}
      <audio ref={audioRef} src="/earthquake-alert.mp3" preload="auto" loop />

      {/* The browser allows sound only after a click; any click on the page turns it on. */}
      {soundBlocked && (
        <button
          type="button"
          onClick={unlockReportSound}
          className="fixed bottom-4 left-4 z-[955] flex items-center gap-2 rounded-full bg-amber-500 px-5 py-3 text-sm font-bold text-slate-950 shadow-xl hover:bg-amber-400"
        >
          <Bell className="h-4 w-4 shrink-0" />
          Report sound is off. Click here to turn it on.
        </button>
      )}

      {/* SUCCESS MESSAGE (assigned, resolved): above the incident popup, which may show the next report */}
      <div role="status" className="fixed top-4 inset-x-4 z-[960] flex justify-center pointer-events-none">
        {successNotice && (
          <div
            key={successNotice.id}
            className="pointer-events-auto w-full max-w-md flex items-start gap-3 rounded-2xl border border-emerald-200 bg-white px-4 py-3 shadow-xl"
          >
            <CheckCircle2 className="w-5 h-5 mt-0.5 shrink-0 text-emerald-600" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-slate-900">{successNotice.title}</p>
              <p className="text-sm text-slate-600 break-words">{successNotice.text}</p>
            </div>
            <button
              type="button"
              aria-label="Close message"
              onClick={() => setSuccessNotice(null)}
              className="shrink-0 rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {/* NEW INCIDENT POPUP: shown on every tab until assigned or closed */}
      {activeIncidentAlert && (
        <div className="incident-alert-backdrop" role="status" aria-live="assertive">
          <div className="incident-alert-card">
            <div className="incident-alert-hero">
              <div className="incident-alert-icon-ring">
                <AlertTriangle className="w-8 h-8 text-red-500 stroke-[2.2]" />
              </div>
              <h2 className="incident-alert-title">New Emergency Report</h2>
              <p className="incident-alert-subtitle">
                Incident #{activeIncidentAlert.incidentId}
                {activeIncidentAlert.reportedAt && formatNotificationDate(activeIncidentAlert.reportedAt)
                  ? ` · ${formatNotificationDate(activeIncidentAlert.reportedAt)}`
                  : ''}
              </p>
            </div>

            {waitingAlerts.length > 1 && (
              <div className="incident-alert-waiting">
                <p className="incident-alert-waiting-title">
                  {waitingAlerts.length} reports need attention
                </p>
                <ul className="incident-alert-waiting-list">
                  {waitingAlerts.map((item) => {
                    const isOpen = item.incidentId === activeIncidentAlert.incidentId;
                    return (
                      <li key={item.incidentId}>
                        <button
                          type="button"
                          className={`incident-alert-waiting-item${isOpen ? ' is-open' : ''}`}
                          aria-current={isOpen ? 'true' : undefined}
                          onClick={() => openIncidentAlert(item.incidentId)}
                          disabled={submittingAssignment}
                        >
                          <span className="incident-alert-waiting-text">
                            <strong>#{item.incidentId} {item.typeLabel}</strong>
                            <span>{item.locationDescription}</span>
                          </span>
                          {item.urgent && <span className="incident-alert-urgent">Urgent</span>}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            <div className="incident-alert-rows">
              <div className="incident-alert-row">
                <div className="incident-alert-row-icon">
                  <MapPin className="w-4 h-4" />
                </div>
                <div className="incident-alert-row-content">
                  <span className="incident-alert-row-label">Type</span>
                  <span className="incident-alert-row-value">{activeIncidentAlert.typeLabel}</span>
                </div>
              </div>

              <div className="incident-alert-row">
                <div className="incident-alert-row-icon">
                  <Navigation className="w-4 h-4" />
                </div>
                <div className="incident-alert-row-content">
                  <span className="incident-alert-row-label">Location</span>
                  <span className="incident-alert-row-value">
                    {activeIncidentAlert.locationDescription}
                  </span>
                </div>
              </div>

              <div className="incident-alert-row">
                <div className="incident-alert-row-icon">
                  <FileText className="w-4 h-4" />
                </div>
                <div className="incident-alert-row-content">
                  <span className="incident-alert-row-label">Description</span>
                  <span className="incident-alert-row-value">{activeIncidentAlert.description}</span>
                </div>
              </div>

              <div className="incident-alert-row">
                <div className="incident-alert-row-icon">
                  <Phone className="w-4 h-4" />
                </div>
                <div className="incident-alert-row-content">
                  <span className="incident-alert-row-label">Reporter</span>
                  <span className="incident-alert-row-value">
                    {activeAlertIncident?.reporter_name || activeIncidentAlert.reporterName || 'Unknown'}
                    {' · '}
                    <ReporterPhone
                      phone={activeAlertIncident?.reporter_phone_number || activeIncidentAlert.reporterPhone}
                      fallback="No phone number"
                    />
                  </span>
                </div>
              </div>

              <div className="incident-alert-row">
                <div className="incident-alert-row-icon">
                  <Bell className="w-4 h-4" />
                </div>
                <div className="incident-alert-row-content">
                  <span className="incident-alert-row-label">Status</span>
                  <span className="incident-alert-status-value">
                    <span className="incident-alert-status-dot" />
                    {activeIncidentAlert.status}
                  </span>
                </div>
              </div>
            </div>

            <div className="incident-alert-assign">
              {activeAlertAlreadyAssigned ? (
                <p className="incident-alert-assign-note">
                  Already assigned
                  {activeAlertIncident?.assigned_responder_name
                    ? ` to ${activeAlertIncident.assigned_responder_name}`
                    : ''}
                  .
                </p>
              ) : (
                <>
                  <label htmlFor="incident-alert-responder" className="incident-alert-row-label">
                    Assign responder
                  </label>
                  <select
                    id="incident-alert-responder"
                    className="incident-alert-select"
                    value={alertResponderId}
                    onChange={(e) => {
                      setAlertResponderId(Number(e.target.value));
                      setAlertAssignError('');
                    }}
                    disabled={submittingAssignment || availableRespondersList.length === 0}
                  >
                    <option value={0}>
                      {availableRespondersList.length === 0
                        ? 'No on-duty staff right now'
                        : 'Select on-duty staff...'}
                    </option>
                    {availableRespondersList.map((r, idx) => {
                      const rid = getResponderId(r);
                      if (!rid) return null;
                      return (
                        <option key={`${rid}-${idx}`} value={rid}>
                          {r.name}
                        </option>
                      );
                    })}
                  </select>
                  {alertAssignError && (
                    <p role="alert" className="incident-alert-assign-error">
                      {error || alertAssignError}
                    </p>
                  )}
                </>
              )}
            </div>

            <div className="incident-alert-footer">
            <div className="incident-alert-actions">
              <button
                type="button"
                className="incident-alert-later-btn"
                onClick={() => dismissIncidentAlert(activeIncidentAlert.incidentId)}
                disabled={submittingAssignment}
              >
                {activeAlertAlreadyAssigned ? 'Close' : 'Later'}
              </button>
              {!activeAlertAlreadyAssigned && (
                <button
                  type="button"
                  className="incident-alert-ok-btn"
                  onClick={() => void assignFromAlert()}
                  disabled={submittingAssignment || alertResponderId <= 0}
                >
                  {submittingAssignment ? 'Assigning...' : 'Assign'}
                </button>
              )}
            </div>
            {waitingAlerts.length > 1 && (
              <button
                type="button"
                className="incident-alert-all-later-btn"
                onClick={dismissAllIncidentAlerts}
                disabled={submittingAssignment}
              >
                Close all {waitingAlerts.length} for now (they stay in Active Incidents)
              </button>
            )}
            </div>
          </div>
        </div>
      )}

      {/* CENTERED EARTHQUAKE ALERT MODAL CARD: above the report popup, so it is never covered by it */}
      {latestQuakeAlert && (
        <div role="alertdialog" aria-label="Earthquake alert" className="fixed inset-0 z-[970] flex items-center justify-center bg-black/70 backdrop-blur-md p-4 animate-in fade-in duration-200">
          <div className="bg-[#2a0808] text-white rounded-3xl p-6 md:p-8 max-w-lg w-full max-h-full overflow-y-auto shadow-2xl border border-red-600/50 flex flex-col items-center text-center relative">

            <div className="w-20 h-20 shrink-0 bg-[#ffeb99] rounded-full flex items-center justify-center shadow-lg shadow-red-950/50 mb-5 animate-bounce">
              <AlertTriangle className="w-10 h-10 text-amber-700 stroke-[2.5]" />
            </div>

            <span className="text-[11px] font-black uppercase tracking-widest px-3 py-1 rounded-full bg-red-900/80 text-amber-300 border border-red-500/40 mb-2">
              {formatClassificationLabel(latestQuakeAlert.classification)}
            </span>
            {isLatestQuakeSimulation && (
              <span className="text-[10px] font-black uppercase tracking-widest px-3 py-1 rounded-full bg-amber-200 text-amber-950 border border-amber-300 mb-2">
                Simulation Test
              </span>
            )}
            <h2 className="text-2xl font-black tracking-wider text-amber-400 mb-2">
              {isLatestQuakeSimulation ? 'EARTHQUAKE ALERT TEST' : 'EARTHQUAKE ALERT!'}
            </h2>
            <p className="text-base font-bold text-white mb-1">
              {latestQuakeAlert.magnitude !== null ? `Mag ${latestQuakeAlert.magnitude.toFixed(1)} — ` : ''}{fixQuakeText(latestQuakeAlert.place)}
            </p>
            <p className="text-xs font-medium text-red-200/80 mb-6">
              {latestQuakeAlert.distance_from_cdo_km} km from USTP CDO | Depth: {latestQuakeAlert.depth_km !== null ? `${latestQuakeAlert.depth_km} km` : '—'}
              {latestQuakeAlert.reported_intensity ? ` | Intensity ${latestQuakeAlert.reported_intensity}` : ''}
              {isWithinBlindZone(latestQuakeAlert, earthquakeMeta.blind_zone_km) ? ' | Near-Field / Blind Zone' : ''}
            </p>

            <div className="w-full bg-[#180404] rounded-2xl p-4 mb-6 border border-red-900/60 text-center">
              <h4 className="text-xs font-black uppercase tracking-widest text-amber-400 mb-2">
                Duck, Cover, and Hold 
              </h4>
              <p className="text-xs text-red-100/90 leading-relaxed">
                Drop to your hands and knees; take cover under sturdy furniture and protect your head and neck; hold on until the shaking stops.
              </p>
            </div>

            {latestQuakeAlert.url && !isLatestQuakeSimulation && (
              <a
                href={latestQuakeAlert.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-bold text-sky-400 hover:text-sky-300 underline underline-offset-4 flex items-center space-x-1.5 mb-6 transition"
              >
                <span>View PHIVOLCS Report</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
            {isLatestQuakeSimulation && (
              <p className="text-xs font-bold text-amber-200 mb-6">
                Test event only — this is not a live PHIVOLCS report.
              </p>
            )}

            {otherQuakeAlerts.length > 0 && (
              <div className="w-full mb-6 text-left">
                <p className="text-xs font-bold text-amber-300 mb-2">
                  {otherQuakeAlerts.length} earlier {otherQuakeAlerts.length === 1 ? 'alert' : 'alerts'}
                </p>
                <ul className="max-h-28 overflow-y-auto space-y-1 text-xs text-red-100">
                  {otherQuakeAlerts.map((quake) => (
                    <li key={getEarthquakeEventKey(quake)}>
                      {quake.magnitude !== null ? `Mag ${quake.magnitude.toFixed(1)}, ` : ''}
                      {fixQuakeText(quake.place)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {waitingAlerts.length > 0 && (
              <p className="w-full mb-4 rounded-xl bg-amber-200 px-3 py-2 text-xs font-bold text-amber-950">
                {waitingAlerts.length === 1
                  ? '1 emergency report is waiting. It opens after you dismiss this alert.'
                  : `${waitingAlerts.length} emergency reports are waiting. They open after you dismiss this alert.`}
              </p>
            )}

            <div className="flex flex-col sm:flex-row gap-3 w-full">
              <button
                data-earthquake-dismiss="true"
                onClick={() => handleDismissEarthquakeAlerts([latestQuakeAlert, ...otherQuakeAlerts])}
                className="w-full py-3.5 border border-red-300/50 bg-red-950/60 hover:bg-red-900/70 text-white rounded-2xl text-sm font-bold transition cursor-pointer tracking-wide"
              >
                {otherQuakeAlerts.length > 0 ? `Dismiss all ${otherQuakeAlerts.length + 1} alerts` : 'Dismiss'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* EARTHQUAKE EVENT DETAILS MODAL */}
      {selectedEarthquakeForDetails && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
          onClick={() => setSelectedEarthquakeForDetails(null)}
        >
          <div
            className="bg-white rounded-3xl p-6 md:p-8 max-w-md w-full shadow-2xl border border-slate-200 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-4 min-w-0">
                <span
                  className={`w-16 h-16 rounded-2xl ring-1 flex flex-col items-center justify-center shrink-0 ${getMagnitudeTone(selectedEarthquakeForDetails.magnitude)}`}
                >
                  <span className="text-[10px] font-bold leading-none opacity-80">M</span>
                  <span className="text-2xl font-black leading-tight">
                    {formatMagnitude(selectedEarthquakeForDetails.magnitude)}
                  </span>
                </span>
                <div className="min-w-0">
                  <span
                    data-classification={selectedEarthquakeForDetails.classification ?? 'monitoring'}
                    className={`text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-md ${getClassificationBadgeStyle(selectedEarthquakeForDetails.classification)}`}
                  >
                    {formatClassificationLabel(selectedEarthquakeForDetails.classification)}
                  </span>
                  <h3 className="text-lg font-black text-slate-900 mt-1 leading-snug">
                    {shortenQuakePlace(selectedEarthquakeForDetails.place)}
                  </h3>
                  <p className="text-[11px] text-slate-500 font-medium">{fixQuakeText(selectedEarthquakeForDetails.place)}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEarthquakeForDetails(null)}
                className="p-2 text-slate-400 hover:text-slate-600 rounded-xl transition cursor-pointer shrink-0"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {[
                ['Distance', formatKm(selectedEarthquakeForDetails.distance_from_cdo_km)],
                ['Depth', formatKm(selectedEarthquakeForDetails.depth_km)],
                ['Intensity', selectedEarthquakeForDetails.reported_intensity || '—'],
                ['Source', selectedEarthquakeForDetails.source || 'PHIVOLCS'],
              ].map(([label, value]) => (
                <div key={label} className="rounded-2xl bg-slate-50 border border-slate-200/70 p-3">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{label}</p>
                  <p className="text-sm font-extrabold text-slate-900 truncate">{value}</p>
                </div>
              ))}
              <div className="col-span-2 rounded-2xl bg-slate-50 border border-slate-200/70 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Date &amp; time</p>
                <p className="text-sm font-extrabold text-slate-900">
                  {formatNotificationDate(getEventTimestampMs(selectedEarthquakeForDetails) || '') || '—'}
                  <span className="ml-2 text-xs font-semibold text-slate-500">
                    ({formatEarthquakeAge(selectedEarthquakeForDetails)})
                  </span>
                </p>
              </div>
            </div>

            <p className="text-[11px] text-slate-500 font-medium">
              {formatClassificationNote(selectedEarthquakeForDetails.classification)}
              {isWithinBlindZone(selectedEarthquakeForDetails, earthquakeMeta.blind_zone_km)
                ? ` · within the ${earthquakeMeta.blind_zone_km} km blind zone`
                : ''}
            </p>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              {selectedEarthquakeForDetails.url && (
                <a
                  href={selectedEarthquakeForDetails.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition"
                >
                  <span>PHIVOLCS Bulletin</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              <button
                type="button"
                onClick={() => setSelectedEarthquakeForDetails(null)}
                className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold transition cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MOBILE SIDEBAR OVERLAY */}
      {mobileMenu && (
        <div
          className="fixed inset-0 bg-[#151130]/60 z-40 md:hidden backdrop-blur-sm transition-opacity"
          onClick={() => setMobileMenu(false)}
        />
      )}

      {/* SIDEBAR NAVIGATION */}
      <aside
        onMouseEnter={() => setSidebarExpanded(true)}
        onMouseLeave={() => setSidebarExpanded(false)}
        className={`
          fixed md:static inset-y-0 left-0 z-50 w-64 ${
            sidebarExpanded ? 'md:w-64' : 'md:w-32'
          } bg-gradient-to-r from-[#0F0C29] via-[#1a153b] to-[#24243E] flex flex-col justify-between overflow-y-auto transform transition-all duration-300 ease-in-out shadow-xl border-r border-indigo-950/60 shrink-0 md:h-screen ${
            sidebarExpanded ? 'p-4' : 'p-4 md:px-2 md:py-4'
          } ${mobileMenu ? 'translate-x-0' : '-translate-x-full md:translate-x-0'}
        `}
      >
        <div className="space-y-4">
          <div
            className="h-36 relative flex flex-col items-center justify-center border-b border-indigo-950/60"
          >
            <button
              type="button"
              title={!sidebarExpanded ? 'SAFE Clinic Dispatch — Dashboard' : undefined}
              onClick={() => {
                setCurrentTab('dashboard');
                setMobileMenu(false);
              }}
              className="flex flex-col items-center justify-center text-center focus:outline-none group cursor-pointer"
            >
              <div className="w-24 h-24 -mb-10 shrink-0">
                <img src="/safe-logo.png" alt="SAFE logo" className="w-full h-full object-contain" />
              </div>
              <div className={`flex flex-col min-w-0 ${sidebarExpanded ? '' : 'md:hidden'}`}>
                <span className="font-extrabold text-white tracking-wider text-base group-hover:text-indigo-200 transition-colors truncate">
                  SAFE
                </span>
                <span className="text-[10px] text-indigo-400 tracking-wider uppercase font-semibold truncate">
                  Clinic Dispatch
                </span>
              </div>
            </button>
            <button
              type="button"
              onClick={() => setMobileMenu(false)}
              className="absolute right-4 top-4 md:hidden text-indigo-300 hover:text-white p-1 rounded-md shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <nav className="space-y-2">
            <button
              type="button"
              title={!sidebarExpanded ? 'Dashboard' : undefined}
              onClick={() => { setCurrentTab('dashboard'); setMobileMenu(false); }}
              className={`w-full flex items-center ${
                sidebarExpanded
                  ? 'px-4 space-x-3'
                  : 'px-4 space-x-3 md:space-x-0 md:justify-center md:px-2'
              } py-3 rounded-2xl text-sm transition-all cursor-pointer shadow-sm ${
                currentTab === 'dashboard'
                  ? 'bg-white text-slate-900 font-extrabold shadow-md border border-indigo-100'
                  : 'bg-white/10 hover:bg-white/20 text-white font-semibold'
              }`}
            >
              <Activity className={`w-5 h-5 shrink-0 ${currentTab === 'dashboard' ? 'text-indigo-600' : 'text-indigo-300'}`} />
              <span className={sidebarExpanded ? '' : 'md:hidden'}>Dashboard</span>
            </button>

            <button
              type="button"
              title={!sidebarExpanded ? `Active Incidents (${activeOperationalIncidents.length})` : undefined}
              onClick={() => {
                setCurrentTab('active-incidents');
                setFeedStatusFilter('all');
                setSearchQuery('');
                setMobileMenu(false);
              }}
              className={`w-full flex items-center ${
                sidebarExpanded ? 'justify-between px-4' : 'justify-between px-4 md:justify-center md:px-2'
              } py-3 rounded-2xl text-sm transition-all cursor-pointer shadow-sm ${
                currentTab === 'active-incidents'
                  ? 'bg-white text-slate-900 font-extrabold shadow-md border border-indigo-100'
                  : 'bg-white/10 hover:bg-white/20 text-white font-semibold'
              }`}
            >
              <div className={`flex items-center min-w-0 ${sidebarExpanded ? 'space-x-3' : 'space-x-3 md:space-x-0'}`}>
                <CircleAlert className={`w-5 h-5 shrink-0 ${currentTab === 'active-incidents' ? 'text-rose-600' : 'text-indigo-300'}`} />
                <span className={`truncate ${sidebarExpanded ? '' : 'md:hidden'}`}>Active Incidents</span>
              </div>
              <span className={`text-xs px-2.5 py-0.5 rounded-full font-bold shrink-0 ${
                sidebarExpanded ? 'ml-2' : 'ml-2 md:hidden'
              } ${
                currentTab === 'active-incidents' ? 'bg-rose-100 text-rose-700' : 'bg-slate-900/40 text-indigo-200 border border-indigo-400/30'
              }`}>
                {activeOperationalIncidents.length}
              </span>
            </button>

            <button
              type="button"
              title={!sidebarExpanded ? `Assigned Cases (${assignedCount})` : undefined}
              onClick={() => { setCurrentTab('accepted'); setMobileMenu(false); }}
              className={`w-full flex items-center ${
                sidebarExpanded
                  ? 'justify-between px-4'
                  : 'justify-between px-4 md:justify-center md:px-2'
              } py-3 rounded-2xl text-sm transition-all cursor-pointer shadow-sm ${
                currentTab === 'accepted'
                  ? 'bg-white text-slate-900 font-extrabold shadow-md border border-indigo-100'
                  : 'bg-white/10 hover:bg-white/20 text-white font-semibold'
              }`}
            >
              <div className={`flex items-center min-w-0 ${sidebarExpanded ? 'space-x-3' : 'space-x-3 md:space-x-0'}`}>
                <ClipboardList className={`w-5 h-5 shrink-0 ${currentTab === 'accepted' ? 'text-indigo-600' : 'text-indigo-300'}`} />
                <span className={`truncate ${sidebarExpanded ? '' : 'md:hidden'}`}>Assigned Cases</span>
              </div>
              <span className={`text-xs px-2.5 py-0.5 rounded-full font-bold shrink-0 ${
                sidebarExpanded ? 'ml-2' : 'ml-2 md:hidden'
              } ${
                currentTab === 'accepted' ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-900/40 text-indigo-200 border border-indigo-400/30'
              }`}>
                {assignedCount}
              </span>
            </button>

            <button
              type="button"
              title={!sidebarExpanded ? `Incident Logs (${incidentLogDataSource.length})` : undefined}
              onClick={() => {
                setCurrentTab('logs');
                setMobileMenu(false);
                void loadIncidentLogs(responderLookupMapRef.current, incidentMetaLookupMapRef.current, true);
              }}
              className={`w-full flex items-center ${
                sidebarExpanded
                  ? 'justify-between px-4'
                  : 'justify-between px-4 md:justify-center md:px-2'
              } py-3 rounded-2xl text-sm transition-all cursor-pointer shadow-sm ${
                currentTab === 'logs'
                  ? 'bg-white text-slate-900 font-extrabold shadow-md border border-indigo-100'
                  : 'bg-white/10 hover:bg-white/20 text-white font-semibold'
              }`}
            >
              <div className={`flex items-center min-w-0 ${sidebarExpanded ? 'space-x-3' : 'space-x-3 md:space-x-0'}`}>
                <History className={`w-5 h-5 shrink-0 ${currentTab === 'logs' ? 'text-indigo-600' : 'text-indigo-300'}`} />
                <span className={`truncate ${sidebarExpanded ? '' : 'md:hidden'}`}>Incident Logs</span>
              </div>
              <span className={`text-xs px-2.5 py-0.5 rounded-full font-bold shrink-0 ${
                sidebarExpanded ? 'ml-2' : 'ml-2 md:hidden'
              } ${
                currentTab === 'logs' ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-900/40 text-indigo-200 border border-indigo-400/30'
              }`}>
                {incidentLogDataSource.length}
              </span>
            </button>

            <button
              type="button"
              title={!sidebarExpanded ? `Notifications (${notifications.length})` : undefined}
              onClick={() => { setCurrentTab('notifications'); setMobileMenu(false); }}
              className={`w-full flex items-center ${
                sidebarExpanded
                  ? 'justify-between px-4'
                  : 'justify-between px-4 md:justify-center md:px-2'
              } py-3 rounded-2xl text-sm transition-all cursor-pointer shadow-sm ${
                currentTab === 'notifications'
                  ? 'bg-white text-slate-900 font-extrabold shadow-md border border-indigo-100'
                  : 'bg-white/10 hover:bg-white/20 text-white font-semibold'
              }`}
            >
              <div className={`flex items-center min-w-0 ${sidebarExpanded ? 'space-x-3' : 'space-x-3 md:space-x-0'}`}>
                <Bell className={`w-5 h-5 shrink-0 ${currentTab === 'notifications' ? 'text-indigo-600' : 'text-indigo-300'}`} />
                <span className={`truncate ${sidebarExpanded ? '' : 'md:hidden'}`}>Notifications</span>
              </div>
              <span className={`text-xs px-2.5 py-0.5 rounded-full font-bold shrink-0 ${
                sidebarExpanded ? 'ml-2' : 'ml-2 md:hidden'
              } ${
                currentTab === 'notifications' ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-900/40 text-indigo-200 border border-indigo-400/30'
              }`}>
                {notifications.length}
              </span>
            </button>

            <button
              type="button"
              title={!sidebarExpanded ? `Staff Roster (${availableRespondersList.length}/${responders.length})` : undefined}
              onClick={() => { setCurrentTab('roster'); setMobileMenu(false); }}
              className={`w-full flex items-center ${
                sidebarExpanded
                  ? 'justify-between px-4'
                  : 'justify-between px-4 md:justify-center md:px-2'
              } py-3 rounded-2xl text-sm transition-all cursor-pointer shadow-sm ${
                currentTab === 'roster'
                  ? 'bg-white text-slate-900 font-extrabold shadow-md border border-indigo-100'
                  : 'bg-white/10 hover:bg-white/20 text-white font-semibold'
              }`}
            >
              <div className={`flex items-center min-w-0 ${sidebarExpanded ? 'space-x-3' : 'space-x-3 md:space-x-0'}`}>
                <Users className={`w-5 h-5 shrink-0 ${currentTab === 'roster' ? 'text-indigo-600' : 'text-indigo-300'}`} />
                <span className={`truncate ${sidebarExpanded ? '' : 'md:hidden'}`}>Staff Roster</span>
              </div>
              <span className={`text-xs px-2.5 py-0.5 rounded-full font-bold shrink-0 ${
                sidebarExpanded ? 'ml-2' : 'ml-2 md:hidden'
              } ${
                currentTab === 'roster' ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-900/40 text-indigo-200 border border-indigo-400/30'
              }`}>
                {availableRespondersList.length}/{responders.length}
              </span>
            </button>

          </nav>
        </div>

        <div className="pt-4 border-t border-indigo-950/60">
          <div
            title={!sidebarExpanded ? 'SAFE Clinic Dispatch v2.4' : undefined}
            className={`text-[10px] text-indigo-400 text-center font-medium truncate ${
              sidebarExpanded ? '' : 'md:hidden'
            }`}
          >
            SAFE Clinic Dispatch v2.4
          </div>
        </div>
      </aside>

      {/* MAIN CONTAINER */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden" style={{ fontFamily: 'Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen, Ubuntu, Cantarell, "Open Sans", "Helvetica Neue", sans-serif' }}>
        {/* TOP BAR */}
        <header className="h-20 bg-[#201B50] text-white border-b border-indigo-950 px-4 md:px-8 flex items-center justify-between sticky top-0 z-30 shadow-md">
          <div className="flex items-center space-x-4">
            <button
              onClick={() => setMobileMenu(true)}
              className="md:hidden p-2 text-indigo-200 hover:bg-indigo-900/60 rounded-lg transition cursor-pointer"
            >
              <Menu className="w-6 h-6" />
            </button>
            <div>
              <h1 className="text-2xl md:text-3xl font-extrabold capitalize tracking-tight text-white">
                {currentTab === 'assignments'
                  ? 'Incident Reports'
                  : currentTab === 'active-incidents'
                  ? 'Active Incidents'
                  : currentTab === 'accepted'
                  ? 'Assigned Cases'
                  : currentTab === 'logs'
                  ? 'Incident Logs'
                  : currentTab === 'notifications'
                  ? 'Notifications'
                  : currentTab === 'roster'
                  ? 'Staff Roster'
                  : currentTab}
              </h1>
              <p className="text-xs md:text-sm text-sky-200 hidden sm:block font-medium">
                Smart Alert for Fast Emergency (SAFE) Clinic Dispatch System
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-4">
            <div className="hidden md:flex flex-col text-right border-r border-indigo-900 pr-4">
              <span className="text-sm font-bold text-white">
                {currentDateTime.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
              </span>
              <span className="text-xs text-sky-200 font-semibold">
                {currentDateTime.toLocaleTimeString()}
              </span>
            </div>

            {/* Notification Bell Dropdown Toggle */}
            <div className="relative">
              <button
                onClick={() => setShowNotifications(!showNotifications)}
                className="p-2.5 bg-indigo-900/60 hover:bg-indigo-900 text-indigo-200 hover:text-white rounded-xl relative transition cursor-pointer"
              >
                <Bell className="w-5 h-5" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 bg-rose-600 text-white rounded-full text-[10px] font-extrabold flex items-center justify-center border-2 border-[#201B50]">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                )}
              </button>

              {showNotifications && (
                <div className="absolute right-0 mt-3 w-80 md:w-96 bg-white rounded-2xl shadow-2xl border border-slate-200 z-50 overflow-hidden text-slate-800 animate-in fade-in duration-150">
                  <div className="px-4 py-3 bg-[#201B50] text-white flex items-center justify-between">
                    <span className="font-extrabold text-sm">Notifications</span>
                    <div className="flex items-center gap-2">
                      <span className="text-xs bg-indigo-900 px-2 py-0.5 rounded-full text-indigo-200 font-bold">
                        {unreadCount} New
                      </span>
                      <button
                        type="button"
                        onClick={() => markNotificationsRead(notifications)}
                        disabled={unreadCount === 0}
                        className="rounded-lg px-2 py-1 text-xs font-bold text-white underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:no-underline disabled:opacity-40"
                      >
                        Mark all as read
                      </button>
                    </div>
                  </div>
                  {notificationActionError && (
                    <p role="alert" className="px-4 py-2 text-xs font-semibold text-rose-700 bg-rose-50">
                      {notificationActionError}
                    </p>
                  )}
                  <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                    {notifications.length === 0 ? (
                      <div className="p-6 text-center text-slate-400 text-sm">No notifications available</div>
                    ) : (
                      notificationGroups.map((group) => {
                        const n = group.latest;
                        const displayTime = n.sortTimestamp && n.sortTimestamp > 0
                          ? new Date(n.sortTimestamp).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : n.time;

                        return (
                          <div
                            key={group.key}
                            onClick={() => {
                              markNotificationsRead(group.items);
                              if (n.earthquakeEvent) {
                                setShowNotifications(false);
                                setSelectedEarthquakeForDetails(n.earthquakeEvent);
                              } else {
                                setShowNotifications(false);
                                setNotificationFilter('all');
                                setCurrentTab('notifications');
                                setMobileMenu(false);
                              }
                            }}
                            className={`flex items-start justify-between gap-2 p-3.5 transition-colors cursor-pointer ${
                              group.unread
                                ? 'bg-indigo-50/50 hover:bg-indigo-50 text-slate-900'
                                : 'bg-white hover:bg-slate-50 text-slate-500'
                            } ${n.earthquakeEvent ? 'border-l-4 border-l-rose-500' : ''}`}
                          >
                            <div className="space-y-1 min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                {group.unread && (
                                  <span className="w-2 h-2 rounded-full bg-indigo-600 shrink-0" />
                                )}
                                <span className="text-xs font-bold truncate">{n.title}</span>
                              </div>
                              <p className="text-xs text-slate-600 line-clamp-2">{n.message}</p>
                              <span className="text-[11px] text-slate-500 block">
                                {displayTime}
                                {group.items.length > 1 ? ` · ${group.items.length} updates` : ''}
                              </span>
                            </div>
                            <button
                              type="button"
                              title={group.items.length > 1 ? 'Delete these updates' : 'Delete notification'}
                              aria-label={`Delete ${n.title}`}
                              disabled={
                                !group.items.some((item) => item.responderNotificationId) ||
                                isClearingClinicNotifications ||
                                deletingNotificationId !== null
                              }
                              onClick={(event) => {
                                event.stopPropagation();
                                void deleteClinicNotifications(group.items);
                              }}
                              className="p-2 bg-rose-50 text-rose-600 hover:bg-rose-100 rounded-lg transition-colors shrink-0 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              {deletingNotificationId !== null &&
                              group.items.some((item) => item.responderNotificationId === deletingNotificationId) ? (
                                <RefreshCw className="w-4 h-4 animate-spin" />
                              ) : (
                                <Trash2 className="w-4 h-4" />
                              )}
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowNotifications(false);
                      setNotificationFilter('all');
                      setCurrentTab('notifications');
                      setMobileMenu(false);
                    }}
                    className="w-full px-4 py-3 text-xs font-extrabold text-indigo-700 hover:bg-indigo-50 border-t border-slate-100 transition"
                  >
                    View all notifications
                  </button>
                </div>
              )}
            </div>

            {/* Profile Avatar Button with Dropdown Menu */}
            <div className="relative">
              <button
                onClick={() => setShowProfileModal(!showProfileModal)}
                className="w-10 h-10 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white flex items-center justify-center font-extrabold text-sm shadow-md transition cursor-pointer"
              >
                {initials}
              </button>

              {showProfileModal && (
                <div className="absolute right-0 mt-3 w-72 bg-white rounded-2xl shadow-2xl border border-slate-200 z-50 overflow-hidden text-slate-800 animate-in fade-in duration-150 p-4 space-y-4">
                  <div className="flex items-center space-x-3 border-b border-slate-100 pb-3">
                    <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center font-black text-sm shrink-0">
                      {initials}
                    </div>
                    <div className="min-w-0">
                      <h4 className="text-sm font-black text-slate-900 truncate">{editableName}</h4>
                      <p className="text-[10px] text-indigo-600 font-bold truncate">{editableRole}</p>
                    </div>
                  </div>

                  <div className="space-y-1.5 text-xs text-slate-600 font-medium">
                    <p className="truncate"><strong>Email:</strong> {editableEmail}</p>
                    <p className="truncate"><strong>Phone:</strong> {editablePhone}</p>
                  </div>

                  <div className="pt-2 border-t border-slate-100">
                    <button
                      onClick={() => {
                        setShowProfileModal(false);
                        onLogout();
                      }}
                      className="w-full flex items-center justify-center space-x-2 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl text-xs font-extrabold transition cursor-pointer"
                    >
                      <LogOut className="w-4 h-4" />
                      <span>Sign Out</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* TAB CONTENT AREA */}
        <main className="min-h-0 flex-1 overflow-y-auto p-4 md:p-8 space-y-6">
          {error && (
            <div className="bg-rose-50 border border-rose-200 text-rose-700 px-4 py-3 rounded-2xl text-sm font-semibold flex items-center justify-between shadow-sm">
              <span>{error}</span>
              <button onClick={() => setError('')} className="text-rose-500 hover:text-rose-700 font-bold ml-2">Dismiss</button>
            </div>
          )}

          {currentTab === 'dashboard' && (
            <div className="space-y-6">
              {/* METRICS CARDS */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div
                  onClick={() => {
                    setCurrentTab('active-incidents');
                    setFeedStatusFilter('all');
                    setSearchQuery('');
                  }}
                  className="min-h-[120px] bg-white rounded-2xl px-5 py-4 shadow-[0_3px_8px_rgba(15,23,42,0.12)] border border-white/80 hover:shadow-md transition cursor-pointer group flex items-start justify-between"
                >
                  <div>
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Active Incidents</span>
                    <div className="text-3xl font-extrabold text-slate-950 leading-none mt-1.5">{activeOperationalIncidents.length}</div>
                    <span className="block text-[11px] font-semibold text-rose-600 mt-2">Requires Attention</span>
                  </div>
                  <div className="w-12 h-12 bg-rose-100 text-rose-600 rounded-2xl flex items-center justify-center shrink-0 group-hover:bg-rose-200 transition">
                    <CircleAlert className="w-5 h-5" />
                  </div>
                </div>

                <div
                  onClick={() => {
                    setCurrentTab('roster');
                    setRosterFilter('available');
                  }}
                  className="min-h-[120px] bg-white rounded-2xl px-5 py-4 shadow-[0_3px_8px_rgba(15,23,42,0.12)] border border-white/80 hover:shadow-md transition cursor-pointer group flex items-start justify-between"
                >
                  <div>
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">On-Duty Responders</span>
                    <div className="text-3xl font-extrabold text-slate-950 leading-none mt-1.5">{availableRespondersList.length}</div>
                    <span className="block text-[11px] font-semibold text-emerald-600 mt-2">Ready to Respond</span>
                  </div>
                  <div className="w-12 h-12 bg-emerald-100 text-emerald-600 rounded-2xl flex items-center justify-center shrink-0 group-hover:bg-emerald-200 transition">
                    <Users className="w-5 h-5" />
                  </div>
                </div>

                <div
                  onClick={() => { setCurrentTab('accepted'); }}
                  className="min-h-[120px] bg-white rounded-2xl px-5 py-4 shadow-[0_3px_8px_rgba(15,23,42,0.12)] border border-white/80 hover:shadow-md transition cursor-pointer group flex items-start justify-between"
                >
                  <div>
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Assigned Cases</span>
                    <div className="text-3xl font-extrabold text-slate-950 leading-none mt-1.5">{assignedCount}</div>
                    <span className="block text-[11px] font-semibold text-blue-600 mt-2">Under Management</span>
                  </div>
                  <div className="w-12 h-12 bg-blue-100 text-blue-600 rounded-2xl flex items-center justify-center shrink-0 group-hover:bg-blue-200 transition">
                    <ClipboardList className="w-5 h-5" />
                  </div>
                </div>

                <div
                  onClick={() => { setCurrentTab('assignments'); setFeedStatusFilter('pending'); }}
                  className="min-h-[120px] bg-white rounded-2xl px-5 py-4 shadow-[0_3px_8px_rgba(15,23,42,0.12)] border border-white/80 hover:shadow-md transition cursor-pointer group flex items-start justify-between"
                >
                  <div>
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Pending Reports</span>
                    <div className="text-3xl font-extrabold text-slate-950 leading-none mt-1.5">{pendingCount}</div>
                    <span className="block text-[11px] font-semibold text-sky-600 mt-2">Awaiting Assignment</span>
                  </div>
                  <div className="w-12 h-12 bg-sky-100 text-sky-600 rounded-2xl flex items-center justify-center shrink-0 group-hover:bg-sky-200 transition">
                    <Activity className="w-5 h-5" />
                  </div>
                </div>
              </div>

              {/* TWO COLUMN GRID */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
                {/* Live Incident Feed Summary */}
                <div className="lg:col-span-2 space-y-6">
                <div className="bg-white rounded-3xl p-6 shadow-sm border border-slate-200/80 flex flex-col min-h-0">
                  <div className="flex items-center justify-between mb-4 gap-3">
                    <div>
                      <h3 className="text-lg font-extrabold tracking-tight text-slate-900">Live Incident Feed</h3>
                      <p className="text-xs text-slate-500 font-medium">Real-time emergency reports from students and kiosks</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setCurrentTab('active-incidents');
                        setFeedStatusFilter('all');
                        setSearchQuery('');
                      }}
                      className="text-xs font-extrabold text-indigo-600 hover:text-indigo-800 flex items-center space-x-1 cursor-pointer shrink-0"
                    >
                      <span>View All</span>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>

                  {loading ? (
                    <div className="py-12 text-center text-slate-400 text-sm">Loading incident reports...</div>
                  ) : prioritizedAndFilteredIncidents.length === 0 ? (
                    <div className="py-12 text-center text-slate-400 text-sm">No active incident reports recorded.</div>
                  ) : (
                    <div className="space-y-3 overflow-y-auto overscroll-contain max-h-[380px] sm:max-h-[420px] pr-1.5">
                      {prioritizedAndFilteredIncidents.map((inc) => {
                        const normalizedStatus = normalizeClinicStatus(inc.status);
                        const statusLabel = formatClinicStatusLabel(inc.status);
                        const mismatch = isIncidentAssignmentMismatch(inc);
                        const hasResponder = hasValidResponderAssignment(inc);
                        const statusBadgeClass = mismatch
                          ? 'bg-amber-100 text-amber-800 border-amber-300'
                          : normalizedStatus === 'PENDING'
                          ? 'bg-rose-100 text-rose-700 border-rose-200'
                          : normalizedStatus === 'ASSIGNED'
                          ? 'bg-indigo-100 text-indigo-700 border-indigo-200'
                          : 'bg-emerald-100 text-emerald-700 border-emerald-200';

                        return (
                          <div
                            key={inc.incident_id}
                            className="p-4 rounded-2xl bg-slate-50/90 hover:bg-white border border-slate-200/80 hover:border-indigo-200 transition shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                          >
                            <div className="min-w-0 space-y-1.5">
                              <div className="flex items-center flex-wrap gap-2">
                                <span className="text-xs font-black text-slate-900 bg-white px-2 py-0.5 rounded-lg border border-slate-200/80">
                                  #{inc.incident_id}
                                </span>
                                <span className="text-sm font-extrabold text-slate-900 truncate">
                                  {inc.incident_name}
                                </span>
                                <span
                                  className={`text-[10px] font-black px-2.5 py-0.5 rounded-full uppercase border ${statusBadgeClass}`}
                                >
                                  {statusLabel}
                                </span>
                                {mismatch && (
                                  <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                                    Needs Responder Link (Flagged)
                                  </span>
                                )}
                              </div>

                              {inc.description && (
                                <p className="text-xs font-medium text-slate-700 line-clamp-2">
                                  {inc.description}
                                </p>
                              )}

                              <div className="flex items-center flex-wrap gap-x-3 gap-y-1 text-[11px] font-medium text-slate-500">
                                <span>📍 {inc.location_description || 'Campus'}</span>
                                <span>•</span>
                                <span>Reporter: <strong className="font-semibold text-slate-700">{inc.reporter_name}</strong></span>
                                <span>•</span>
                                <span>Phone: <ReporterPhone phone={inc.reporter_phone_number} fallback="Not given" /></span>
                                {formatNotificationDate(inc.reported_at || inc.created_at) && (
                                  <>
                                    <span>•</span>
                                    <span>🕒 <strong className="font-semibold text-slate-700">{formatNotificationDate(inc.reported_at || inc.created_at)}</strong></span>
                                  </>
                                )}
                                {hasResponder && inc.assigned_responder_name ? (
                                  <>
                                    <span>•</span>
                                    <span className="text-indigo-600 font-bold">
                                      Responder: {inc.assigned_responder_name}
                                    </span>
                                  </>
                                ) : mismatch ? (
                                  <>
                                    <span>•</span>
                                    <span className="text-amber-700 font-bold">
                                      Needs Responder Link (Flagged)
                                    </span>
                                  </>
                                ) : null}
                              </div>
                            </div>

                            {normalizedStatus === 'PENDING' ? (
                              <button
                                type="button"
                                onClick={() => openManageModal(inc)}
                                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold transition shadow-sm shrink-0 cursor-pointer self-start sm:self-center"
                              >
                                Assign responder
                              </button>
                            ) : (
                              <span className="text-xs font-bold text-indigo-600 shrink-0">
                                Responder assigned
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="bg-white rounded-3xl p-5 sm:p-6 shadow-sm border border-slate-200/80">
                  <div className="flex items-center gap-3 mb-5">
                    <div className="w-10 h-10 bg-sky-100 rounded-xl flex items-center justify-center shrink-0">
                      <MapPin className="w-5 h-5 text-sky-700" />
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-slate-900">Incident Locations</h3>
                      <p className="text-xs text-slate-500">Location details from incident reports</p>
                    </div>
                  </div>
                  <div className="space-y-3">
                    {activeOperationalIncidents.slice(0, 5).map((incident) => {
                      const location =
                        incident.location_description ||
                        [incident.building, incident.floor].filter(Boolean).join(', ') ||
                        'Campus';
                      return (
                        <div
                          key={incident.incident_id}
                          className="flex items-center rounded-xl border border-sky-100 bg-sky-50/40 p-3.5"
                        >
                          <div className="flex items-start gap-3 min-w-0">
                            <MapPin className="mt-0.5 w-4 h-4 text-sky-600 shrink-0" />
                            <div className="min-w-0">
                              <p className="text-sm font-bold text-slate-900 truncate">
                                {incident.incident_name || `Incident #${incident.incident_id}`}
                              </p>
                              <p className="text-xs text-slate-600 truncate">{location}</p>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                    {!loading && activeOperationalIncidents.length === 0 && (
                      <p className="py-6 text-center text-sm text-slate-400">
                        No active incidents to locate.
                      </p>
                    )}
                    {loading && activeOperationalIncidents.length === 0 && (
                      <p className="py-6 text-center text-sm text-slate-400">
                        Loading incident locations...
                      </p>
                    )}
                  </div>
                </div>
                </div>

                <div className="space-y-6">
                {/* Regional Earthquakes Panel: summary tiles, then a compact recent list */}
                <div className="bg-white rounded-3xl p-5 sm:p-6 shadow-sm border border-slate-200/80 flex flex-col min-h-0 max-h-[800px] sm:max-h-[900px]">
                  <div className="flex items-center justify-between gap-3 mb-4 shrink-0">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                        <Activity className="w-5 h-5" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-lg font-extrabold text-slate-900 leading-tight">Earthquakes</h3>
                        <p className="text-[11px] text-slate-500 font-semibold">
                          {quakeRegionFilter === 'northern-mindanao'
                            ? 'Northern Mindanao (Region X)'
                            : `Within ${MAX_REGIONAL_EARTHQUAKE_DISTANCE_KM} km of USTP CDO`}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={handleTestEarthquake}
                        className="flex items-center gap-1.5 px-3 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-xs font-extrabold transition shadow-sm cursor-pointer"
                        title="Trigger a local test earthquake alert"
                      >
                        <AlertTriangle className="w-3.5 h-3.5" />
                        Test Alert
                      </button>
                      <button
                        type="button"
                        onClick={() => void loadEarthquakes()}
                        disabled={loadingEarthquakes}
                        className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-xl transition cursor-pointer disabled:opacity-50"
                        title="Refresh earthquakes"
                      >
                        <RefreshCw className={`w-4 h-4 ${loadingEarthquakes ? 'animate-spin' : ''}`} />
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 p-1 mb-4 rounded-xl bg-slate-100 shrink-0" role="tablist" aria-label="Earthquake area">
                    {([
                      ['northern-mindanao', 'Northern Mindanao'],
                      ['all', `All within ${MAX_REGIONAL_EARTHQUAKE_DISTANCE_KM} km`],
                    ] as [QuakeRegionFilter, string][]).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        role="tab"
                        aria-selected={quakeRegionFilter === value}
                        onClick={() => setQuakeRegionFilter(value)}
                        className={`flex-1 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                          quakeRegionFilter === value
                            ? 'bg-white text-indigo-700 shadow-sm'
                            : 'text-slate-500 hover:text-slate-700'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {earthquakeError && (
                    <div
                      role="status"
                      className="mb-3 px-3.5 py-2.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold flex items-center justify-between gap-2 shrink-0"
                    >
                      <span className="min-w-0">{earthquakeError}</span>
                      <button
                        type="button"
                        onClick={() => void loadEarthquakes()}
                        className="text-[11px] font-extrabold underline shrink-0 cursor-pointer"
                      >
                        Retry
                      </button>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2.5 mb-4 shrink-0">
                    <div className="rounded-2xl bg-slate-50 border border-slate-200/70 p-3">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Events</p>
                      <p className="text-2xl font-black text-slate-900 leading-tight">{displayedEarthquakes.length}</p>
                      <p className="text-[11px] font-semibold text-slate-500">{earthquakeSummary.last24h} in last 24 h</p>
                    </div>
                    <div className="rounded-2xl bg-slate-50 border border-slate-200/70 p-3">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Alerts</p>
                      <p className={`text-2xl font-black leading-tight ${earthquakeSummary.flagged > 0 ? 'text-rose-600' : 'text-slate-900'}`}>
                        {earthquakeSummary.flagged}
                      </p>
                      <p className="text-[11px] font-semibold text-slate-500">
                        {earthquakeSummary.flagged > 0 ? 'Alerts & advisories' : 'All below alert level'}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={!earthquakeSummary.strongest}
                      onClick={() => earthquakeSummary.strongest && setSelectedEarthquakeForDetails(earthquakeSummary.strongest)}
                      className="text-left rounded-2xl bg-slate-50 hover:bg-slate-100 border border-slate-200/70 p-3 transition cursor-pointer disabled:cursor-default disabled:hover:bg-slate-50"
                    >
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Strongest</p>
                      <p className="text-2xl font-black text-slate-900 leading-tight">
                        {earthquakeSummary.strongest ? `M${formatMagnitude(earthquakeSummary.strongest.magnitude)}` : '—'}
                      </p>
                      <p className="text-[11px] font-semibold text-slate-500 truncate">
                        {earthquakeSummary.strongest ? shortenQuakePlace(earthquakeSummary.strongest.place) : 'No data'}
                      </p>
                    </button>
                    <button
                      type="button"
                      disabled={!earthquakeSummary.nearest}
                      onClick={() => earthquakeSummary.nearest && setSelectedEarthquakeForDetails(earthquakeSummary.nearest)}
                      className="text-left rounded-2xl bg-slate-50 hover:bg-slate-100 border border-slate-200/70 p-3 transition cursor-pointer disabled:cursor-default disabled:hover:bg-slate-50"
                    >
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Nearest</p>
                      <p className="text-2xl font-black text-slate-900 leading-tight">
                        {earthquakeSummary.nearest ? formatKm(earthquakeSummary.nearest.distance_from_cdo_km) : '—'}
                      </p>
                      <p className="text-[11px] font-semibold text-slate-500 truncate">
                        {earthquakeSummary.nearest
                          ? `M${formatMagnitude(earthquakeSummary.nearest.magnitude)} · ${shortenQuakePlace(earthquakeSummary.nearest.place)}`
                          : 'No data'}
                      </p>
                    </button>
                  </div>

                  <div className="flex items-center justify-between mb-2 shrink-0">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Recent</p>
                    <p className="text-[10px] font-semibold text-slate-400">Last 30 days</p>
                  </div>

                  {displayedEarthquakes.length === 0 ? (
                    <div className="py-10 text-center text-slate-400 text-sm">
                      {earthquakeError
                        ? 'Earthquake feed unavailable.'
                        : quakeRegionFilter === 'northern-mindanao'
                        ? 'No Northern Mindanao earthquakes in the last 30 days.'
                        : 'No earthquakes in the last 30 days.'}
                    </div>
                  ) : (
                    <div
                      data-testid="regional-earthquakes-scroll-list"
                      className="flex-1 min-h-0 overflow-y-auto overscroll-contain max-h-[520px] sm:max-h-[600px] -mx-2 pr-1"
                    >
                      {earthquakeSummary.sorted.map((eq) => {
                        const cls = eq.classification ?? 'monitoring';
                        const flagged = cls === 'earthquake_alert' || cls === 'advisory';
                        return (
                          <button
                            type="button"
                            key={eq.id}
                            data-classification={cls}
                            onClick={() => setSelectedEarthquakeForDetails(eq)}
                            title={fixQuakeText(eq.place)}
                            className={`w-full flex items-center gap-3 px-2 py-2.5 rounded-2xl text-left transition cursor-pointer ${
                              cls === 'earthquake_alert'
                                ? 'bg-rose-50/70 hover:bg-rose-50'
                                : cls === 'advisory'
                                ? 'bg-amber-50/60 hover:bg-amber-50'
                                : 'hover:bg-slate-50'
                            }`}
                          >
                            <span
                              className={`w-11 h-11 rounded-xl ring-1 flex flex-col items-center justify-center shrink-0 ${getMagnitudeTone(eq.magnitude)}`}
                            >
                              <span className="text-[9px] font-bold leading-none opacity-80">M</span>
                              <span className="text-sm font-black leading-tight">{formatMagnitude(eq.magnitude)}</span>
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block text-sm font-bold text-slate-900 truncate">
                                {shortenQuakePlace(eq.place)}
                              </span>
                              <span className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                                <MapPin className="w-3 h-3 shrink-0" />
                                {formatKm(eq.distance_from_cdo_km)}
                                <span className="text-slate-300">•</span>
                                {formatEarthquakeAge(eq)}
                              </span>
                            </span>
                            {flagged && (
                              <span className={`text-[10px] font-black px-2 py-0.5 rounded-md uppercase shrink-0 ${getClassificationBadgeStyle(cls)}`}>
                                {cls === 'earthquake_alert' ? 'Alert' : 'Advisory'}
                              </span>
                            )}
                            <ChevronRight className="w-4 h-4 text-slate-300 shrink-0" />
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                </div>
              </div>
            </div>
          )}

          {currentTab === 'notifications' && (
            <div className="space-y-6">
              <div className="flex items-center justify-between gap-4 bg-white/40 backdrop-blur-sm p-5 rounded-2xl border border-sky-100 shadow-sm">
                <div>
                  <h2 className="text-2xl font-extrabold text-slate-900 mb-1">Notifications</h2>
                  <p className="text-slate-700 text-sm font-semibold">Incident, responder assignment, and earthquake updates</p>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2 shrink-0">
                  <span className="bg-slate-100 text-slate-700 border border-slate-200 font-bold text-xs px-3 py-2 rounded-full">
                    {notifications.length} Total
                  </span>
                  <span className="bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold text-xs px-3 py-2 rounded-full">
                    {unreadCount} New
                  </span>
                  {notifications.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void clearClinicNotifications()}
                      disabled={isClearingClinicNotifications || deletingNotificationId !== null}
                      className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-rose-200 bg-white text-rose-700 hover:bg-rose-50 text-xs font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isClearingClinicNotifications ? (
                        <RefreshCw className="w-4 h-4 animate-spin" />
                      ) : (
                        <Trash2 className="w-4 h-4" />
                      )}
                      {isClearingClinicNotifications ? 'Clearing...' : 'Clear all'}
                    </button>
                  )}
                </div>
              </div>

              {notificationActionError && (
                <div
                  role="alert"
                  className="px-4 py-3 rounded-xl border border-rose-200 bg-rose-50 text-rose-800 text-sm font-semibold"
                >
                  {notificationActionError}
                </div>
              )}

              {notifications.length > 0 && (
                <div role="group" aria-label="Filter notifications" className="flex flex-wrap items-center gap-2">
                  {NOTIFICATION_FILTERS.map((filter) => {
                    const selected = filter.id === notificationFilter;
                    return (
                      <button
                        key={filter.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setNotificationFilter(filter.id)}
                        className={`rounded-full border px-4 py-2 text-xs font-bold transition cursor-pointer ${
                          selected
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {filter.label} ({notifications.filter(filter.matches).length})
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => markNotificationsRead(notifications)}
                    disabled={unreadCount === 0}
                    className="ml-auto px-3 py-2 text-xs font-bold text-indigo-700 hover:underline disabled:cursor-not-allowed disabled:no-underline disabled:opacity-40"
                  >
                    Mark all as read
                  </button>
                </div>
              )}

              {loading && notifications.length === 0 ? (
                <div className="py-16 text-center text-slate-400 text-sm">Loading notifications...</div>
              ) : notifications.length === 0 ? (
                <div className="py-16 text-center bg-white rounded-2xl border border-slate-200/80">
                  <Bell className="w-12 h-12 text-slate-400 mx-auto mb-4" />
                  <h3 className="text-lg font-bold text-slate-900 mb-2">No Notifications</h3>
                  <p className="text-slate-500 text-sm font-medium">Clinic notifications will appear here.</p>
                </div>
              ) : filteredNotifications.length === 0 ? (
                <p className="py-16 text-center bg-white rounded-2xl border border-slate-200/80 text-slate-600 text-sm">
                  Nothing under "{activeNotificationFilter.label}".
                </p>
              ) : (
                <div className="space-y-3">
                  {filteredNotifications.map((notification) => {
                    const detailValue = (label: string) =>
                      notification.details.find((detail) => detail.label === label)?.value;
                    const rawType = detailValue('Notification type') || notification.type;
                    const normalizedType = rawType.toLowerCase();
                    const isEarthquake =
                      normalizedType.includes('earthquake') || Boolean(notification.earthquakeEventId);
                    const earthquakeLabel = normalizedType.includes('advisory')
                      ? 'Earthquake Advisory'
                      : 'Earthquake Alert';
                    const severity =
                      detailValue('Priority') || detailValue('Incident priority') || 'Minor';
                    const normalizedSeverity = severity.toLowerCase();
                    const severityLabel =
                      `${severity.slice(0, 1).toUpperCase()}${severity.slice(1)}`;
                    const severityStyle =
                      ['critical', 'urgent', 'high', 'severe'].some((value) =>
                        normalizedSeverity.includes(value)
                      )
                        ? 'bg-rose-100 text-rose-700 border-rose-200'
                        : 'bg-amber-100 text-amber-800 border-amber-200';
                    const deliveryStatus =
                      detailValue('Delivery status') || notification.status || 'PENDING';
                    const magnitude =
                      detailValue('Earthquake magnitude') ??
                      (notification.earthquakeEvent?.magnitude == null
                        ? ''
                        : notification.earthquakeEvent.magnitude.toFixed(1));
                    const location =
                      detailValue('Earthquake location') ||
                      detailValue('Epicenter / location') ||
                      notification.earthquakeEvent?.place ||
                      'Unknown Epicenter';
                    const distance =
                      detailValue('Distance from USTP CDO') ||
                      (notification.earthquakeEvent
                        ? `${notification.earthquakeEvent.distance_from_cdo_km} km`
                        : '');
                    const displayTime =
                      notification.sortTimestamp && notification.sortTimestamp > 0
                        ? new Date(notification.sortTimestamp).toLocaleString()
                        : notification.time;
                    const typeLabel = `${rawType.slice(0, 1).toUpperCase()}${rawType.slice(1)}`;

                    return (
                      <article
                        key={notification.id}
                        className={`relative overflow-hidden rounded-2xl border bg-white p-4 shadow-md sm:p-5 ${
                          isEarthquake ? 'border-rose-300' : 'border-slate-200'
                        }`}
                      >
                        <button
                          type="button"
                          title="Dismiss clinic notification"
                          aria-label={`Dismiss ${notification.title}`}
                          disabled={
                            !notification.responderNotificationId ||
                            isClearingClinicNotifications ||
                            deletingNotificationId !== null
                          }
                          onClick={() => void deleteClinicNotifications([notification])}
                          className="absolute right-3 top-3 rounded-lg p-2 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {deletingNotificationId === notification.responderNotificationId ? (
                            <RefreshCw className="h-4 w-4 animate-spin" />
                          ) : (
                            <Trash2 className="h-4 w-4" />
                          )}
                        </button>

                        <div className="flex items-start gap-3 pr-9 sm:gap-4">
                          <div
                            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${
                              isEarthquake
                                ? 'bg-rose-100 text-rose-600'
                                : 'bg-blue-100 text-blue-600'
                            }`}
                          >
                            {isEarthquake ? (
                              <Activity className="h-5 w-5" />
                            ) : (
                              <Bell className="h-5 w-5" />
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                              <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <h3 className="text-base font-extrabold text-slate-900">
                                  {notification.title}
                                </h3>
                                {isEarthquake && (
                                  <span className="rounded-full border border-rose-200 bg-rose-100 px-2.5 py-1 text-[10px] font-black uppercase tracking-wide text-rose-700">
                                    {earthquakeLabel}
                                  </span>
                                )}
                              </div>
                              <time className="shrink-0 text-[11px] font-semibold text-slate-500">
                                {displayTime}
                              </time>
                            </div>

                            <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-slate-700">
                              {notification.message}
                            </p>

                            {isEarthquake && (
                              <dl className="mt-4 grid grid-cols-1 gap-3 rounded-xl border border-rose-100 bg-rose-50/70 p-3 sm:grid-cols-3">
                                <div>
                                  <dt className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                                    Magnitude
                                  </dt>
                                  <dd className="mt-1 text-sm font-extrabold text-slate-900">
                                    {magnitude
                                      ? /^m/i.test(magnitude)
                                        ? magnitude
                                        : `M${magnitude}`
                                      : 'N/A'}
                                  </dd>
                                </div>
                                <div className="min-w-0">
                                  <dt className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                                    Location
                                  </dt>
                                  <dd className="mt-1 break-words text-sm font-bold text-slate-900">
                                    {location}
                                  </dd>
                                </div>
                                <div>
                                  <dt className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                                    Affected Area
                                  </dt>
                                  <dd className="mt-1 text-sm font-bold text-slate-900">
                                    {distance
                                      ? `${distance} from USTP CDO`
                                      : 'Not available'}
                                  </dd>
                                </div>
                              </dl>
                            )}

                            {notification.incidentId && (
                              <p className="mt-3 text-xs font-semibold text-indigo-700">
                                Related Incident:{' '}
                                <span className="underline">#{notification.incidentId}</span>
                              </p>
                            )}

                            <div className="mt-4 flex flex-wrap gap-2">
                              <span
                                className={`rounded-full border px-3 py-1 text-[10px] font-bold ${severityStyle}`}
                              >
                                Severity: {severityLabel}
                              </span>
                              <span className="rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-[10px] font-bold text-amber-800">
                                Delivery: {deliveryStatus.toUpperCase()}
                              </span>
                              <span className="rounded-full border border-sky-200 bg-sky-50 px-3 py-1 text-[10px] font-bold text-sky-800">
                                Type: {typeLabel}
                              </span>
                            </div>

                            {notification.details.length > 0 && (
                              <details className="mt-4 border-t border-slate-100 pt-3">
                                <summary className="cursor-pointer text-xs font-bold text-slate-600 hover:text-slate-900">
                                  View full notification details
                                </summary>
                                <dl className="mt-3 grid grid-cols-1 gap-x-5 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
                                  {notification.details.map((detail) => (
                                    <div key={detail.label} className="min-w-0">
                                      <dt className="text-[10px] font-bold uppercase tracking-wide text-slate-400">
                                        {detail.label}
                                      </dt>
                                      <dd className="mt-0.5 break-words text-xs font-semibold text-slate-700">
                                        {detail.value}
                                      </dd>
                                    </div>
                                  ))}
                                </dl>
                              </details>
                            )}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {currentTab === 'active-incidents' && (
            <div className="space-y-6">
              <div className="flex items-center justify-between gap-4 bg-white/40 backdrop-blur-sm p-5 rounded-2xl border border-sky-100 shadow-sm">
                <div>
                  <h2 className="text-2xl font-extrabold text-slate-900 mb-1">Active Incidents</h2>
                  <p className="text-slate-700 text-sm font-semibold">Monitor and manage ongoing emergency situations</p>
                </div>
                <span className="inline-flex items-center bg-rose-100 text-rose-700 border border-rose-200 font-bold text-sm px-3 py-2 rounded-full shrink-0">
                  <span className="w-2 h-2 bg-rose-600 rounded-full animate-pulse mr-2" />
                  {activeOperationalIncidents.length} Active
                </span>
              </div>

              <div className="bg-white rounded-2xl p-4 shadow-sm border border-slate-200/80 flex flex-col sm:flex-row gap-3">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                  <input
                    type="text"
                    placeholder="Search active incidents..."
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    className="w-full pl-10 pr-4 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <select
                  value={feedStatusFilter}
                  onChange={(event) => setFeedStatusFilter(event.target.value as typeof feedStatusFilter)}
                  className="sm:w-44 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="all">All Statuses</option>
                  <option value="pending">Pending</option>
                  <option value="assigned">Assigned</option>
                </select>
              </div>

              {loading ? (
                <div className="py-16 text-center text-slate-400 text-sm">Loading active incidents...</div>
              ) : prioritizedAndFilteredIncidents.length === 0 ? (
                <div className="py-16 text-center bg-white rounded-2xl border border-slate-200/80">
                  <CircleAlert className="w-12 h-12 text-slate-400 mx-auto mb-4" />
                  <h3 className="text-lg font-bold text-slate-900 mb-2">
                    {activeOperationalIncidents.length === 0 ? 'No Active Incidents' : 'No Matching Incidents'}
                  </h3>
                  <p className="text-slate-500 text-sm font-medium">
                    {activeOperationalIncidents.length === 0
                      ? 'All emergency situations have been resolved'
                      : 'No incidents match the selected filters.'}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {prioritizedAndFilteredIncidents.map((incident) => {
                    const normalizedStatus = normalizeClinicStatus(incident.status);
                    const mismatch = isIncidentAssignmentMismatch(incident);
                    const hasResponder = hasValidResponderAssignment(incident);
                    const statusBadgeClass = mismatch
                      ? 'bg-amber-100 text-amber-800 border-amber-300'
                      : normalizedStatus === 'PENDING'
                      ? 'bg-rose-100 text-rose-700 border-rose-200'
                      : 'bg-indigo-100 text-indigo-700 border-indigo-200';

                    return (
                      <div key={incident.incident_id} className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center flex-wrap gap-2 mb-1.5">
                              <span className="text-[11px] font-black text-slate-700 bg-slate-100 px-2 py-0.5 rounded-md">
                                #{incident.incident_id}
                              </span>
                              <span className={`text-[10px] font-black px-2.5 py-0.5 rounded-full uppercase border ${statusBadgeClass}`}>
                                {formatClinicStatusLabel(incident.status)}
                              </span>
                              {mismatch && (
                                <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                                  Needs Responder Link
                                </span>
                              )}
                            </div>
                            <h3 className="text-base font-extrabold text-slate-900">{incident.incident_name || 'Incident report'}</h3>
                          </div>
                          <CircleAlert className={`w-5 h-5 shrink-0 ${normalizedStatus === 'PENDING' ? 'text-rose-500' : 'text-indigo-500'}`} />
                        </div>
                        {incident.description && (
                          <p className="text-xs font-medium text-slate-700 line-clamp-3">{incident.description}</p>
                        )}
                        <div className="space-y-1 text-[11px] font-medium text-slate-500">
                          <p>Location: <span className="text-slate-700">{incident.location_description || 'Campus'}</span></p>
                          <p>Reporter: <span className="text-slate-700">{incident.reporter_name || 'Unknown'}</span></p>
                          <p>Phone: <ReporterPhone phone={incident.reporter_phone_number} fallback="Not given" /></p>
                          <p>Reported: <span className="text-slate-700">{formatNotificationDate(incident.reported_at || incident.created_at) || 'Unknown'}</span></p>
                          <p>
                            Responder:{' '}
                            <span className={hasResponder ? 'text-indigo-600 font-bold' : mismatch ? 'text-amber-700 font-bold' : 'text-slate-400'}>
                              {hasResponder ? incident.assigned_responder_name : mismatch ? 'Needs responder link' : 'Unassigned'}
                            </span>
                          </p>
                        </div>
                        <div className="pt-2 border-t border-slate-100 flex justify-end">
                          {normalizedStatus === 'PENDING' ? (
                            <button
                              type="button"
                              onClick={() => openManageModal(incident)}
                              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold transition shadow-sm cursor-pointer"
                            >
                              Assign responder
                            </button>
                          ) : (
                            <span className="text-xs font-bold text-indigo-600">Responder assigned</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {currentTab === 'assignments' && (
            <div className="bg-white rounded-3xl p-6 shadow-sm border border-slate-200/80 space-y-6">
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-lg font-extrabold text-slate-900">Incident Reports Roster</h3>
                  <p className="text-xs text-slate-500">Manage and dispatch responders to reported campus incidents</p>
                </div>
                <div className="flex items-center space-x-2 w-full sm:w-auto">
                  <div className="relative flex-1 sm:w-64">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                    <input
                      type="text"
                      placeholder="Search incidents..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="w-full pl-10 pr-4 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>
              </div>

              {prioritizedAndFilteredIncidents.length === 0 ? (
                <div className="py-16 text-center text-slate-400 text-sm">No operational incidents match your search criteria.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs font-extrabold text-slate-400 uppercase tracking-wider">
                        <th className="py-3 px-4">ID</th>
                        <th className="py-3 px-4">Incident Type</th>
                        <th className="py-3 px-4">Location</th>
                        <th className="py-3 px-4">Reporter</th>
                        <th className="py-3 px-4">Date &amp; Time</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4">Assigned Responder</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs font-medium text-slate-700">
                      {prioritizedAndFilteredIncidents.map((inc) => {
                        const normalizedStatus = normalizeClinicStatus(inc.status);
                        const statusLabel = formatClinicStatusLabel(inc.status);
                        const mismatch = isIncidentAssignmentMismatch(inc);
                        const hasResponder = hasValidResponderAssignment(inc);

                        return (
                          <tr key={inc.incident_id} className="hover:bg-slate-50 transition">
                            <td className="py-4 px-4 font-black text-slate-900">#{inc.incident_id}</td>
                            <td className="py-4 px-4 font-bold text-slate-900">{inc.incident_name}</td>
                            <td className="py-4 px-4">{inc.location_description || 'Campus'}</td>
                            <td className="py-4 px-4">
                              <div>{inc.reporter_name}</div>
                              <div className="text-slate-500">
                                <ReporterPhone phone={inc.reporter_phone_number} fallback="No phone number" />
                              </div>
                            </td>
                            <td className="py-4 px-4 whitespace-nowrap">
                              {formatReportDate(inc.reported_at || inc.created_at) ? (
                                <>
                                  <div className="font-bold text-slate-900">{formatReportDate(inc.reported_at || inc.created_at)}</div>
                                  <div className="text-slate-500">{formatReportTime(inc.reported_at || inc.created_at)}</div>
                                </>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="py-4 px-4">
                              <span className={`px-2.5 py-1 rounded-full font-black uppercase text-[10px] ${
                                mismatch ? 'bg-amber-100 text-amber-800 border border-amber-300' :
                                normalizedStatus === 'PENDING' ? 'bg-rose-100 text-rose-700' :
                                normalizedStatus === 'ASSIGNED' ? 'bg-indigo-100 text-indigo-700' :
                                'bg-emerald-100 text-emerald-700'
                              }`}>
                                {statusLabel}
                              </span>
                            </td>
                            <td className="py-4 px-4 font-bold">
                              {hasResponder && inc.assigned_responder_name ? (
                                <span className="text-indigo-600">{inc.assigned_responder_name}</span>
                              ) : mismatch ? (
                                <span className="text-amber-700">Needs Responder Link (Flagged)</span>
                              ) : (
                                <span className="text-slate-400">Unassigned</span>
                              )}
                            </td>
                            <td className="py-4 px-4 text-right">
                              {normalizedStatus === 'PENDING' ? (
                                <button
                                  onClick={() => openManageModal(inc)}
                                  className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl font-bold transition shadow-sm cursor-pointer"
                                >
                                  Assign responder
                                </button>
                              ) : (
                                <span className="font-bold text-indigo-600">
                                  Responder assigned
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {currentTab === 'accepted' && (
            <div className="bg-white rounded-3xl p-6 shadow-sm border border-slate-200/80 space-y-6">
              <div>
                <h3 className="text-lg font-extrabold text-slate-900">Assigned Cases</h3>
                <p className="text-xs text-slate-500">Resolve completed deployments to release the assigned responder</p>
              </div>

              {acceptedIncidents.length === 0 ? (
                <div className="py-16 text-center text-slate-400 text-sm">No currently assigned cases.</div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {acceptedIncidents.map((inc) => (
                    <div key={inc.incident_id} className="p-5 rounded-3xl bg-slate-50 border border-slate-200/80 space-y-4 flex flex-col justify-between">
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-black text-slate-900">Incident #{inc.incident_id}</span>
                          <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700">
                            {formatClinicStatusLabel(inc.status)}
                          </span>
                        </div>
                        <h4 className="text-sm font-black text-slate-900">{inc.incident_name}</h4>
                        <p className="text-xs text-slate-600">📍 {inc.location_description || 'Campus'}</p>
                        <p className="text-xs text-slate-600">
                          Reporter: <strong className="font-semibold text-slate-700">{inc.reporter_name || 'Unknown'}</strong>
                          {' · '}
                          Phone: <ReporterPhone phone={inc.reporter_phone_number} fallback="Not given" />
                        </p>
                        <p className="text-xs font-semibold text-indigo-600">
                          Responder: {inc.assigned_responder_name || `Responder #${inc.assigned_responder_id}`}
                        </p>
                      </div>
                      <button
                        onClick={() => setSelectedIncidentForResolution(inc)}
                        className="w-full py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition shadow-sm cursor-pointer"
                      >
                        Mark as resolved
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {currentTab === 'logs' && (
            <div className="space-y-6">
              {/* Page Header & Export Button */}
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-white/70 backdrop-blur-sm p-5 rounded-3xl border border-slate-200/80 shadow-sm">
                <div>
                  <h3 className="text-xl font-extrabold text-slate-900">Incident Logs & Records</h3>
                  <p className="text-xs text-slate-600 font-semibold mt-0.5">
                    Detailed tracking of reporters, occurrence times, and location logs
                  </p>
                </div>
                <div className="flex items-center gap-2 self-end md:self-auto">
                  <button
                    type="button"
                    onClick={() => void loadIncidentLogs(responderLookupMapRef.current, incidentMetaLookupMapRef.current, true)}
                    disabled={loadingLogs}
                    className="p-2.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-xl transition cursor-pointer disabled:opacity-50"
                    title="Refresh incident logs"
                  >
                    <RefreshCw className={`w-4 h-4 ${loadingLogs ? 'animate-spin' : ''}`} />
                  </button>
                  <button
                    type="button"
                    onClick={handleExportIncidentLogsCsv}
                    disabled={!filteredIncidentLogRows.length}
                    className="flex items-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl font-bold text-xs transition-all shadow-md cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>Export Logs</span>
                  </button>
                </div>
              </div>

              {/* Filter and Search Bar */}
              <div className="bg-white border border-slate-200/80 shadow-sm p-4 rounded-3xl">
                <div className="flex flex-col md:flex-row items-center justify-between gap-4">
                  <div className="relative flex-1 w-full">
                    <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                      type="text"
                      placeholder="Search by ID, type, reporter, building, or date (e.g. Dec 6)..."
                      value={logSearchQuery}
                      onChange={(e) => setLogSearchQuery(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-10 pr-4 py-2 text-xs font-medium text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 transition-all"
                    />
                  </div>
                  <div className="flex items-center gap-2 w-full md:w-auto">
                    <span className="text-xs font-bold text-slate-500 shrink-0">Status:</span>
                    <select
                      value={logStatusFilter}
                      onChange={(e) => setLogStatusFilter(e.target.value as 'ALL' | ClinicIncidentStatus)}
                      className="bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 w-full md:w-auto cursor-pointer"
                    >
                      <option value="ALL">All Status</option>
                      <option value="PENDING">Pending</option>
                      <option value="ASSIGNED">Assigned</option>
                      <option value="RESOLVED">Resolved</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Summary Cards: Total, Resolved, Most Common Type */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="bg-white border border-slate-200/80 shadow-sm p-5 rounded-3xl">
                  <p className="text-xs font-extrabold text-slate-400 uppercase tracking-wider mb-1">
                    Total Incidents
                  </p>
                  <p className="text-2xl font-black text-slate-900">{totalLogIncidents}</p>
                  <p className="text-xs text-slate-400 mt-2 font-medium">All time logs</p>
                </div>

                <div className="bg-white border border-emerald-200/80 shadow-sm p-5 rounded-3xl">
                  <p className="text-xs font-extrabold text-emerald-700 uppercase tracking-wider mb-1">
                    Resolved Incidents
                  </p>
                  <p className="text-2xl font-black text-emerald-600">{resolvedLogIncidents}</p>
                  <p className="text-xs text-slate-400 mt-2 font-medium">Successfully closed</p>
                </div>

                <div className="bg-white border border-sky-200/80 shadow-sm p-5 rounded-3xl">
                  <p className="text-xs font-extrabold text-sky-800 uppercase tracking-wider mb-1">
                    Most Common Type
                  </p>
                  <p className="text-lg font-black text-slate-900 truncate">{mostCommonLogType}</p>
                  <p className="text-xs text-slate-400 mt-2 font-medium">Based on active logs</p>
                </div>
              </div>

              {logsError && (
                <div className="bg-rose-50 border border-rose-200 text-rose-700 px-4 py-3 rounded-2xl text-xs font-semibold">
                  {logsError}
                </div>
              )}

              {/* Incident Logs Table */}
              <div className="bg-white border border-slate-200/80 shadow-sm rounded-3xl overflow-hidden">
                {loading || loadingLogs ? (
                  <div className="py-16 text-center text-slate-400 text-sm">
                    Loading incident logs...
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-100 bg-slate-50 text-xs font-extrabold text-slate-700 uppercase tracking-wider">
                          <th className="px-6 py-4">Incident ID</th>
                          <th className="px-6 py-4">Incident Type</th>
                          <th className="px-6 py-4">Reporter</th>
                          <th className="px-6 py-4">When It Happened</th>
                          <th className="px-6 py-4">Building & Floor</th>
                          <th className="px-6 py-4">Assigned Responder / Staff</th>
                          <th className="px-6 py-4">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs font-medium text-slate-700">
                        {filteredIncidentLogRows.map((item, index) => {
                          const normalizedStatus = normalizeClinicStatus(item.status);
                          const statusLabel = formatClinicStatusLabel(normalizedStatus);

                          return (
                            <tr
                              key={`${item.incidentId}-${index}`}
                              className="hover:bg-slate-50/80 transition-colors"
                            >
                              <td className="px-6 py-4 font-mono text-xs text-blue-600 font-bold whitespace-nowrap">
                                #{item.incidentId}
                              </td>
                              <td className="px-6 py-4 font-bold text-slate-900">{item.type}</td>
                              <td className="px-6 py-4 text-blue-700 font-mono text-xs font-semibold">
                                <div>{item.reporter}</div>
                                <ReporterPhone phone={item.reporterPhone} />
                              </td>
                              <td className="px-6 py-4 text-xs whitespace-nowrap font-semibold">
                                {formatReportDate(item.timestamp) ? (
                                  <>
                                    <div className="font-bold text-slate-900 text-sm">{formatReportDate(item.timestamp)}</div>
                                    <div className="text-slate-500 text-xs">{formatReportTime(item.timestamp)}</div>
                                  </>
                                ) : (
                                  item.timestamp
                                )}
                              </td>
                              <td className="px-6 py-4 text-slate-600 text-xs font-medium">
                                <div className="font-bold text-slate-900">{item.building}</div>
                                <div className="text-slate-500">{item.floor}</div>
                              </td>
                              <td className="px-6 py-4 text-slate-600 text-xs font-medium">
                                {item.assignedResponder}
                              </td>
                              <td className="px-6 py-4 whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] uppercase ${getAdminLogBadgeClass(
                                    normalizedStatus
                                  )}`}
                                >
                                  {statusLabel}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                        {filteredIncidentLogRows.length === 0 && (
                          <tr className="hover:bg-transparent">
                            <td colSpan={7} className="py-12 text-center text-slate-500">
                              <FileText className="w-12 h-12 mx-auto mb-3 text-slate-400 stroke-1" />
                              <p className="text-sm font-bold text-slate-900">
                                {incidentLogDataSource.length === 0
                                  ? 'No incident records found.'
                                  : 'No matching incident records.'}
                              </p>
                              <p className="text-xs text-slate-500 mt-1 font-medium">
                                {incidentLogDataSource.length === 0
                                  ? 'Reported incidents will appear here once submitted.'
                                  : 'Try adjusting your search query or status filter.'}
                              </p>
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {currentTab === 'roster' && (
            <div className="bg-white rounded-3xl p-6 shadow-sm border border-slate-200/80 space-y-6">
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-lg font-extrabold text-slate-900">Staff & Responder Roster</h3>
                  <p className="text-xs text-slate-500">View real-time availability of medical staff and emergency responders</p>
                </div>
                <div className="flex items-center space-x-2">
                  {(['all', 'available', 'busy', 'offline'] as const).map((filterOpt) => (
                    <button
                      key={filterOpt}
                      onClick={() => setRosterFilter(filterOpt)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-extrabold capitalize transition cursor-pointer ${
                        rosterFilter === filterOpt ? 'bg-indigo-600 text-white shadow-md' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {getResponderStatusLabel(filterOpt)}
                    </button>
                  ))}
                </div>
              </div>

              {filteredResponders.length === 0 ? (
                <div className="py-16 text-center text-slate-400 text-sm">No responders found for this status filter.</div>
              ) : rosterFilter === 'all' ? (
                <div className="space-y-7">
                  {responderStatusGroups.map(({ status, responders: group }) => (
                    <section key={status} className="space-y-3">
                      <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                        <h4 className="text-xs font-black uppercase tracking-wider text-slate-700">
                          {status === 'other' ? 'Other status' : getResponderStatusLabel(status)}
                        </h4>
                        <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-[10px] font-extrabold">
                          {group.length}
                        </span>
                      </div>
                      {renderResponderCards(group)}
                    </section>
                  ))}
                </div>
              ) : (
                renderResponderCards(filteredResponders)
              )}
            </div>
          )}

        </main>
      </div>

      {/* MODAL: MANAGE INCIDENT ASSIGNMENT */}
      {selectedIncidentForUpdate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
          <div className="bg-white rounded-3xl p-6 md:p-8 max-w-lg w-full shadow-2xl border border-slate-200 space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-black text-slate-900">Assign Responder to Incident #{selectedIncidentForUpdate.incident_id}</h3>
                <p className="text-xs text-slate-500 font-medium">{selectedIncidentForUpdate.incident_name}</p>
              </div>
              <button
                onClick={() => setSelectedIncidentForUpdate(null)}
                className="p-2 text-slate-400 hover:text-slate-600 rounded-xl transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4">
              <p className="text-xs text-slate-600">
                Assigning a responder will automatically set this incident to Assigned and mark that responder busy.
              </p>
              <div>
                <label className="block text-xs font-extrabold text-slate-700 uppercase tracking-wider mb-2">Assign On-Duty Responder</label>
                <select
                  value={selectedResponderIdForModal}
                  onChange={(e) => setSelectedResponderIdForModal(Number(e.target.value))}
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value={0}>Select an on-duty responder...</option>
                  {responders.map((r, idx) => {
                    const rid = getResponderId(r);
                    if (!rid || String(r.availability_status || '').toLowerCase() !== 'available') return null;
                    return (
                      <option key={`${rid}-${idx}`} value={rid}>
                        {r.name}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>

            <div className="flex items-center justify-end space-x-3 pt-4 border-t border-slate-100">
              <button
                onClick={() => setSelectedIncidentForUpdate(null)}
                className="px-5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                disabled={submittingAssignment || selectedResponderIdForModal <= 0}
                onClick={() => {
                  void handleSaveIncidentAssignment(
                    selectedIncidentForUpdate,
                    selectedResponderIdForModal
                  );
                }}
                className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-extrabold shadow-md transition cursor-pointer disabled:opacity-50"
              >
                {submittingAssignment ? 'Assigning...' : 'Assign responder'}
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedIncidentForResolution && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
          <div className="bg-white rounded-3xl p-6 md:p-8 max-w-md w-full shadow-2xl border border-slate-200 space-y-5">
            <div>
              <h3 className="text-lg font-black text-slate-900">
                Resolve Incident #{selectedIncidentForResolution.incident_id}?
              </h3>
              <p className="mt-1 text-xs text-slate-600">
                This will mark the incident resolved and set{' '}
                {selectedIncidentForResolution.assigned_responder_name || 'the assigned responder'}{' '}
                to on duty.
              </p>
            </div>
            {error && (
              <div role="alert" className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700">
                {error}
              </div>
            )}
            <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={submittingResolution}
                onClick={() => {
                  setSelectedIncidentForResolution(null);
                  setError('');
                }}
                className="px-5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submittingResolution}
                onClick={() => void handleResolveIncident(selectedIncidentForResolution)}
                className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-extrabold shadow-md transition cursor-pointer disabled:opacity-50"
              >
                {submittingResolution ? 'Resolving...' : 'Confirm resolved'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: RESPONDER DETAILS */}
      {selectedResponderForDetails && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
          <div className="bg-white rounded-3xl p-6 md:p-8 max-w-md w-full shadow-2xl border border-slate-200 space-y-6">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-3">
                <div className="w-12 h-12 rounded-2xl bg-indigo-100 text-indigo-700 flex items-center justify-center font-black text-base">
                  {selectedResponderForDetails.name.slice(0, 2).toUpperCase()}
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900">{selectedResponderForDetails.name}</h3>
                </div>
              </div>
              <button
                onClick={() => setSelectedResponderForDetails(null)}
                className="p-2 text-slate-400 hover:text-slate-600 rounded-xl transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs text-slate-600 bg-slate-50 p-4 rounded-2xl border border-slate-200/60 font-medium">
              <p><strong>Duty Status:</strong> {getResponderStatusLabel(selectedResponderForDetails.availability_status)}</p>
              <p><strong>Contact Number:</strong> {selectedResponderForDetails.contact_number || 'Not provided'}</p>
              <p><strong>Email:</strong> {selectedResponderForDetails.email || 'Not provided'}</p>
            </div>

            <div className="flex items-center justify-between pt-2">
              <span className="text-xs font-bold text-slate-500">Quick Duty Status Change:</span>
              <div className="flex space-x-2">
                {['available', 'busy', 'offline'].map((stat) => (
                  <button
                    key={stat}
                    disabled={Boolean(selectedResponderActiveCase) && stat !== 'busy'}
                    onClick={() => {
                      // The error is already shown on the page.
                      updateResponderAvailability(selectedResponderForDetails, stat, { throwOnError: true }).catch(() => {});
                    }}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold capitalize transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
                      selectedResponderForDetails.availability_status === stat ? 'bg-indigo-600 text-white shadow' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {getResponderStatusLabel(stat)}
                  </button>
                ))}
              </div>
            </div>
            {selectedResponderActiveCase && (
              <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
                Still assigned to Incident #{selectedResponderActiveCase.incident_id}. Their status can be changed after it is resolved.
              </p>
            )}

            <div className="pt-4 border-t border-slate-100 flex justify-end">
              <button
                onClick={() => setSelectedResponderForDetails(null)}
                className="px-5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}