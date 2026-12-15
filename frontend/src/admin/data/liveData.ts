import type { Incident, IncidentLog, Responder } from './mockData';
import { formatReportDate, formatReportTime } from '../dateTime';

type Row = Record<string, unknown>;

export interface LiveUser {
  id: string;
  name: string;
  role: string;
  username: string;
  building: string;
  status: string;
}

export interface LiveNotification {
  id: string;
  notification_id: string;
  incidentId: string;
  notification_type?: string | null;
  earthquake_event_id?: string | null;
  type: string;
  title: string;
  message: string;
  sentAt: string;
  status: string;
  priority_level: string;
  priority: string;
  isCritical: boolean;
  isRead: boolean;
  incident?: any;
}

export interface AdminEarthquakeAlert {
  id: string;
  external_event_id: string;
  earthquake_event_id?: string | null;
  notification_type?: string | null;
  classification: 'earthquake_alert';
  magnitude: number | null;
  place: string;
  depth_km: number | null;
  distance_from_cdo_km: number;
  reported_intensity: string | null;
  source: string;
  event_occurred_at: string;
  alert_detected_at: string | null;
  alert_expires_at: string | null;
  alert_active: boolean;
  acknowledged: boolean;
}

export interface SupabaseOverview {
  incidents: Row[];
  incident_types: Row[];
  locations: Row[];
  responders: Row[];
  notifications: Row[];
  responder_notifications: Row[];
  logs: Row[];
  earthquake_monitoring?: Row[];
  admins?: Row[];
  users?: Row[];
}

function text(value: unknown, fallback = '—'): string {
  return value == null || value === '' ? fallback : String(value);
}

function key(value: unknown): string {
  return value == null ? '' : String(value);
}

function optionalAttachmentPath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function dateValue(value: unknown): Date | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function relativeTime(value: unknown): string {
  const date = dateValue(value);
  if (!date) return '—';
  const minutes = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60_000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} hr ago` : date.toLocaleDateString();
}

function severity(value: unknown): Incident['severity'] {
  const priority = text(value, '').toLowerCase();
  if (priority.includes('critical') || priority.includes('urgent') || priority.includes('high')) return 'critical';
  if (priority.includes('medium') || priority.includes('moderate')) return 'medium';
  if (priority.includes('low') || priority.includes('minor')) return 'low';
  return 'high';
}

/**
- Centralized mapping: Translates Supabase database incident status -> UI status model
- ('pending' | 'assigned' | 'resolved'). Treats legacy 'active' and 'responding' as 'assigned'.
 */
export function mapDbStatusToUi(dbStatus: unknown): Incident['status'] {
  const status = text(dbStatus, '').trim().toLowerCase();
  if (['resolved', 'completed', 'closed', 'cancelled'].includes(status)) {
    return 'resolved';
  }
  if (
    ['accepted', 'assigned', 'active', 'responding', 'in_progress', 'in progress', 'dispatched'].includes(
      status
    )
  ) {
    return 'assigned';
  }
  return 'pending';
}


/**
- Centralized mapping: Translates UI incident status model -> Supabase database status value.
- Never writes 'active' or 'responding' as incident status; 'assigned' maps to 'ACCEPTED'.
 */
export function mapUiStatusToDb(uiStatus: unknown): string {
  const status = text(uiStatus, '').trim().toLowerCase();
  if (['assigned', 'accepted', 'active', 'responding'].includes(status)) {
    return 'ACCEPTED';
  }
  if (['resolved', 'completed', 'closed', 'cancelled'].includes(status)) {
    return 'resolved';
  }
  return 'pending';
}

function incidentStatus(value: unknown): Incident['status'] {
  return mapDbStatusToUi(value);
}

function responderStatus(value: unknown): Responder['status'] {
  const status = text(value, '').trim().toLowerCase();
  if (status.includes('respond')) return 'responding';
  if (status.includes('assign') || status.includes('dispatch')) return 'assigned';
  if (status === 'busy') return 'busy';
  if (status.includes('offline') || status.includes('unavailable')) return 'offline';
  if (status === 'available') return 'available';
  return 'unknown';
}

export function isEarthquakeAlertCurrentlyActive(
  alert: Pick<AdminEarthquakeAlert, 'classification' | 'acknowledged' | 'alert_active' | 'alert_expires_at'>,
  nowMs: number = Date.now()
): boolean {
  if (alert.classification !== 'earthquake_alert') return false;
  if (alert.acknowledged) return false;
  if (alert.alert_active === false) return false;
  if (!alert.alert_expires_at) return false;

  const expiresMs = Date.parse(String(alert.alert_expires_at));
  return Number.isFinite(expiresMs) && nowMs < expiresMs;
}

export function normalizeEarthquakeAlert(row: any): AdminEarthquakeAlert | null {
  if (!row || typeof row !== 'object') return null;

  const rawClass = String(row.classification || '').trim().toLowerCase();
  if (rawClass !== 'earthquake_alert') {
    return null;
  }

  const externalEventId = String(
    row.external_event_id || row.earthquake_event_id || row.id || ''
  ).trim();
  if (!externalEventId) return null;

  const rawMag = row.magnitude;
  const parsedMag =
    typeof rawMag === 'number'
      ? rawMag
      : rawMag != null && rawMag !== ''
      ? Number(rawMag)
      : null;

  const rawDepth = row.depth_km;
  const parsedDepth =
    typeof rawDepth === 'number'
      ? rawDepth
      : rawDepth != null && rawDepth !== ''
      ? Number(rawDepth)
      : null;

  const rawDist = row.distance_from_cdo_km;
  const parsedDist =
    typeof rawDist === 'number'
      ? rawDist
      : rawDist != null && rawDist !== ''
      ? Number(rawDist)
      : 0;

  return {
    id: externalEventId,
    external_event_id: externalEventId,
    earthquake_event_id:
      row.earthquake_event_id != null ? String(row.earthquake_event_id) : externalEventId,
    notification_type:
      row.notification_type != null ? String(row.notification_type) : null,
    classification: 'earthquake_alert',
    magnitude: Number.isFinite(parsedMag as number) ? parsedMag : null,
    place: String(row.place || row.location || 'Regional Seismic Zone'),
    depth_km: Number.isFinite(parsedDepth as number) ? parsedDepth : null,
    distance_from_cdo_km: Number.isFinite(parsedDist) ? parsedDist : 0,
    reported_intensity:
      row.reported_intensity != null ? String(row.reported_intensity) : null,
    source: String(row.source || 'PHIVOLCS'),
    event_occurred_at: String(
      row.event_occurred_at || row.created_at || new Date().toISOString()
    ),
    alert_detected_at:
      row.alert_detected_at != null ? String(row.alert_detected_at) : null,
    alert_expires_at:
      row.alert_expires_at != null ? String(row.alert_expires_at) : null,
    alert_active: typeof row.alert_active === 'boolean' ? row.alert_active : true,
    acknowledged: Boolean(row.acknowledged),
  };
}

export function mapIncidents(data: SupabaseOverview): Incident[] {
  const types = new Map(data.incident_types.map((row) => [key(row.incident_types_id), row]));
  const locations = new Map(data.locations.map((row) => [key(row.location_id), row]));
  const users = new Map((data.users ?? []).map((row) => [key(row.user_id), row]));
  const responderById = new Map(data.responders.map((row) => [key(row.responders_id), row]));
  const assignments = new Map<string, string[]>();

  for (const assignment of data.responder_notifications) {
    if (
      assignment.recipient_type != null &&
      key(assignment.recipient_type).trim().toLowerCase() !== 'responder'
    ) {
      continue;
    }

    const assignmentStatus = text(assignment.status, '').trim().toUpperCase();
    if (['SUPERSEDED', 'CANCELLED', 'CANCELED'].includes(assignmentStatus)) continue;

    const incidentId = key(assignment.incident_id);
    const responder = responderById.get(key(assignment.responders_id));
    if (!incidentId || !responder) continue;
    const names = assignments.get(incidentId) ?? [];
    names.push(text(responder.name));
    assignments.set(incidentId, names);
  }

  return data.incidents.map((row) => {
    const type = types.get(key(row.incident_types_id));
    const location = locations.get(key(row.location_id));
    const user = users.get(key(row.user_id));
    const locationDescription = text(row.location_description, '');
    const lat = Number(location?.latitude);
    const lng = Number(location?.longitude);
    const responders = assignments.get(key(row.incident_id));
    const attachmentPath = optionalAttachmentPath(row.attachment_url);

    // Live account first; otherwise the reporter details saved on the incident when it
    // was filed, which stay after the account is deleted (user_id becomes null).
    const snapshot = row as Record<string, unknown>;
    const reporterName = text(
      user?.name ?? user?.username ?? snapshot.reporter_name ?? snapshot.reporter_username,
      row.user_id != null ? `User ${text(row.user_id)}` : 'Deleted user',
    );
    // Only a real username; never a placeholder like "anonymous" that hides the name.
    const reporterUsername = text(
      user?.username ?? user?.user_name ?? snapshot.reporter_username,
      '',
    );

    const reporterPhone =
      text(user?.phone_number, '').trim() || text(snapshot.reporter_phone_number, '').trim();

    return {
      id: text(row.incident_id),
      type: text(type?.incident_name, 'Incident'),
      reporterName,
      reporterUsername,
      reporterPhone,
      building: locationDescription || text(location?.building),
      location: locationDescription ? '' : text(location?.room),
      timeReported: relativeTime(row.reported_at),
      reportedAt: text(row.reported_at, ''),
      severity: severity(type?.priority_level),
      status: incidentStatus(row.status),
      assignedResponder: responders?.join(', '),
      description: text(row.description, 'No description supplied.'),
      attachmentUrl: attachmentPath,
      attachment_url: attachmentPath,
      gpsCoords: {
        lat: Number.isFinite(lat) ? lat : 0,
        lng: Number.isFinite(lng) ? lng : 0,
      },
    } as Incident;
  });
}

export function mapResponders(data: SupabaseOverview): Responder[] {
  const incidentNames = new Map(data.incidents.map((row) => [key(row.incident_id), `Incident ${key(row.incident_id)}`]));

  const assignmentByResponder = new Map<string, string>();
  for (const assignment of data.responder_notifications) {
    if (
      assignment.recipient_type != null &&
      key(assignment.recipient_type).trim().toLowerCase() !== 'responder'
    ) {
      continue;
    }

    const incident = incidentNames.get(key(assignment.incident_id));
    if (incident) assignmentByResponder.set(key(assignment.responders_id), incident);
  }

  return data.responders.map((row) => ({
    id: text(row.responders_id),
    name: text(row.name, 'Responder'),
    role: text(row.user_type, 'Medical responder'),
    status: responderStatus(row.availability_status),
    assignedIncident: assignmentByResponder.get(key(row.responders_id)),
  }));
}

export function mapUsers(data: SupabaseOverview): LiveUser[] {
  return (data.users ?? []).map((row) => ({
    id: text(row.user_id),
    name: text(row.name, text(row.username, 'User')),
    role: text(row.user_type, 'USER'),
    username: text(row.username),
    building: text(row.course),
    status: text(row.status ?? row.account_status, 'unknown'),
  }));
}

export function mapLogs(data: SupabaseOverview): IncidentLog[] {
  const incidents = new Map(data.incidents.map((row) => [key(row.incident_id), row]));
  const incidentModels = mapIncidents(data);

  return data.logs.map((row) => {
    const incidentId = key(row.incident_id);
    const incident = incidentModels.find((item) => item.id === incidentId);
    const occurred = dateValue(row.action_time);
    return {
      id: text(row.log_id),
      incidentType: incident?.type ?? `Incident ${incidentId}`,
      reporter: incident?.reporterName || (incident as any)?.reporterUsername || '—',
      building: incident?.building ?? '—',
      date: formatReportDate(occurred) ?? '—',
      time: formatReportTime(occurred) ?? '—',
      status: incidentStatus(incidents.get(incidentId)?.status),
      respondedBy: text(row.responders_id),
      responseTime: '—',
    };
  });
}

export function mapNotifications(data: SupabaseOverview): LiveNotification[] {
  const incidentTypeMap = new Map(data.incident_types.map((row) => [key(row.incident_types_id), row]));
  const incidentMap = new Map(data.incidents.map((row) => {
    const type = incidentTypeMap.get(key(row.incident_types_id));
    return [key(row.incident_id), { ...row, incident_types: type }];
  }));

  const seenIds = new Set<string>();
  const results: LiveNotification[] = [];

  for (const row of data.notifications || []) {
    const id = text(row.notification_id || row.id);
    if (!id || id === '—' || seenIds.has(id)) continue;
    seenIds.add(id);

    const incidentId = key(row.incident_id);
    const incident = incidentId && incidentId !== '—' ? incidentMap.get(incidentId) : null;

    const notificationType =
      row.notification_type != null && String(row.notification_type).trim() !== ''
        ? String(row.notification_type).trim()
        : null;

    const earthquakeEventId =
      row.earthquake_event_id != null && String(row.earthquake_event_id).trim() !== ''
        ? String(row.earthquake_event_id).trim()
        : null;

    const rawType =
      (typeof row.incident_name === 'string' && row.incident_name.trim()) ||
      (typeof (row.incident_types as any)?.incident_name === 'string' &&
        (row.incident_types as any).incident_name.trim()) ||
      (typeof row.incident_type === 'string' && row.incident_type.trim()) ||
      notificationType ||
      (row.incident_types_id != null ? `Type #${row.incident_types_id}` : 'Emergency');
    const rawMessage = text(row.message || row.content, 'System notification broadcast');
    const sentAt = text(row.sent_at || row.created_at, new Date().toISOString());
    const deliveryStatus = text(row.delivery_status || row.status, 'PENDING');

    const priorityLevel = (
      (incident?.incident_types as any)?.priority_level ||
      row.priority_level ||
      row.priority ||
      'URGENT'
    ).toUpperCase();

    const isUrgent = priorityLevel === 'URGENT' || priorityLevel.includes('CRITICAL') || priorityLevel.includes('HIGH');
    const isRead = deliveryStatus.toLowerCase() === 'read' || deliveryStatus.toLowerCase() === 'delivered';

    const formattedTitle = String(rawType ?? '')
      .split('_')
      .map((word: string) =>
        word ? word.charAt(0).toUpperCase() + word.slice(1) : ''
      )
      .join(' ');

    results.push({
      id,
      notification_id: id,
      incidentId: incidentId === '—' ? '' : incidentId,
      notification_type: notificationType,
      earthquake_event_id: earthquakeEventId,
      type: rawType,
      title: formattedTitle,
      message: rawMessage,
      sentAt,
      status: deliveryStatus,
      priority_level: priorityLevel,
      priority: isUrgent ? 'critical' : 'minor',
      isCritical: isUrgent,
      isRead,
      incident,
    });
  }

  return results;
}