import { createClient } from '@supabase/supabase-js';
import { mapIncidents, type SupabaseOverview } from './data/liveData';
import type { Incident } from './data/mockData';
import { trackedFetch } from '../connection';

const SESSION_EXPIRED_EVENT = 'safe:admin-session-expired';
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '/api/auth';
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL?.replace(/\/+$/, '');
const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const INCIDENT_ATTACHMENTS_BUCKET = 'incident-attachments';

let refreshRequest: Promise<string> | null = null;

class AdminSessionExpiredError extends Error {}

function expireAdminSession(): void {
  window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
}

function hasSupabaseJwtClaims(token: string | null): boolean {
  if (!token) return false;

  const parts = token.split('.');
  if (parts.length !== 3) return false;

  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const payload = JSON.parse(atob(padded)) as { role?: unknown; exp?: unknown };

    return typeof payload.role === 'string' && typeof payload.exp === 'number';
  } catch {
    return false;
  }
}

function getStoredSupabaseToken(): string | null {
  const token = localStorage.getItem('supabase_access_token');
  return hasSupabaseJwtClaims(token) ? token : null;
}

// Initialize and export the Supabase client instance with WebSocket and stored JWT configuration
export const supabase =
  SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY
    ? createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
        },
        realtime: {
          params: {
            eventsPerSecond: 10,
          },
        },
        accessToken: async () => getStoredSupabaseToken() ?? '',
        global: { fetch: trackedFetch },
      })
    : null;

export function syncSupabaseRealtimeAuth(token?: string | null): void {
  const resolvedToken = token ?? getStoredSupabaseToken();

  if (supabase && hasSupabaseJwtClaims(resolvedToken)) {
    supabase.realtime.setAuth(resolvedToken!);
  }
}

function errorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const data = body as Record<string, unknown>;

    if (typeof data.message === 'string') return data.message;
    if (typeof data.details === 'string') return data.details;
    if (typeof data.hint === 'string') return data.hint;
    if (typeof data.detail === 'string') return data.detail;
    if (typeof data.error === 'string') return data.error;
  }

  return fallback;
}

export async function refreshSupabaseAccessToken(): Promise<string> {
  if (!refreshRequest) {
    refreshRequest = (async () => {
      const refresh = localStorage.getItem('refresh_token');

      if (!refresh) {
        throw new AdminSessionExpiredError('No refresh token is available.');
      }

      const response = await trackedFetch(`${API_BASE_URL}/token/refresh/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh }),
      });

      if (response.status === 400 || response.status === 401 || response.status === 403) {
        throw new AdminSessionExpiredError('The saved Django refresh token was rejected.');
      }

      if (!response.ok) {
        throw new Error(`Django could not refresh the admin session (${response.status}).`);
      }

      const refreshed = (await response.json()) as { access?: string; refresh?: string };

      if (!refreshed.access) {
        throw new Error('Django returned no refreshed access token.');
      }

      const tokenResponse = await trackedFetch(`${API_BASE_URL}/token/supabase/`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${refreshed.access}` },
      });

      const tokenBody = (await tokenResponse.json().catch(() => null)) as {
        supabase_access_token?: string;
        detail?: string;
      } | null;

      if (!tokenResponse.ok || !tokenBody?.supabase_access_token) {
        if (tokenResponse.status === 401 || tokenResponse.status === 403) {
          throw new AdminSessionExpiredError('Django rejected the refreshed admin session.');
        }

        throw new Error(
          tokenBody?.detail ?? `Django could not refresh Supabase access (${tokenResponse.status}).`
        );
      }

      localStorage.setItem('access_token', refreshed.access);

      if (refreshed.refresh) {
        localStorage.setItem('refresh_token', refreshed.refresh);
      }

      if (hasSupabaseJwtClaims(tokenBody.supabase_access_token)) {
        localStorage.setItem('supabase_access_token', tokenBody.supabase_access_token);
        syncSupabaseRealtimeAuth(tokenBody.supabase_access_token);
      } else {
        localStorage.removeItem('supabase_access_token');
      }

      return tokenBody.supabase_access_token;
    })().finally(() => {
      refreshRequest = null;
    });
  }

  return refreshRequest;
}

// Helper to get the correct stored access token across legacy keys
function getAuthToken(): string | null {
  return (
    localStorage.getItem('access_token') ||
    localStorage.getItem('admin_access_token') ||
    localStorage.getItem('access')
  );
}

async function fetchDjangoWithAuthRetry(
  url: string,
  init: RequestInit = {},
  explicitToken?: string
): Promise<Response> {
  const getToken = () => explicitToken || getAuthToken();

  const doFetch = (token: string | null) =>
    trackedFetch(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init.headers || {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });

  let response = await doFetch(getToken());

  if (response.status === 401 && !explicitToken) {
    try {
      await refreshSupabaseAccessToken();
      response = await doFetch(getAuthToken());
    } catch (error) {
      if (error instanceof AdminSessionExpiredError) {
        expireAdminSession();
      }

      throw error;
    }
  }

  return response;
}

/**
 * Fetch current admin profile details.
 * GET /profile/
 */
export async function fetchAdminProfile(token?: string): Promise<any> {
  const response = await fetchDjangoWithAuthRetry(
    `${API_BASE_URL}/profile/`,
    { method: 'GET' },
    token
  );

  const body = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(errorMessage(body, `Failed to fetch profile (${response.status}).`));
  }

  return body;
}

/**
 * Update admin profile details.
 * PUT /profile/update/
 * Fields: name, username, email, phone_number
 */
export async function updateAdminProfile(
  token: string | undefined,
  profileData: {
    name?: string;
    username?: string;
    email?: string;
    phone_number?: string;
    student_id?: string;
    course?: string;
  }
): Promise<any> {
  const response = await fetchDjangoWithAuthRetry(
    `${API_BASE_URL}/profile/update/`,
    {
      method: 'PUT',
      body: JSON.stringify(profileData),
    },
    token
  );

  const body = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(errorMessage(body, `Failed to update profile (${response.status}).`));
  }

  return body;
}

/**
 * Change admin password.
 * POST /profile/change-password/
 * Fields: current_password, new_password
 */
export async function changeAdminPassword(
  token: string | undefined,
  passwordData: {
    current_password: string;
    new_password: string;
  }
): Promise<any> {
  const response = await fetchDjangoWithAuthRetry(
    `${API_BASE_URL}/profile/change-password/`,
    {
      method: 'POST',
      body: JSON.stringify(passwordData),
    },
    token
  );

  const body = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(errorMessage(body, `Failed to update password (${response.status}).`));
  }

  return body;
}

export async function fetchSupabaseTable(
  tableAndQuery: string,
  signal?: AbortSignal
): Promise<Record<string, unknown>[]> {
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    throw new Error(
      'Supabase client settings are missing. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.'
    );
  }

  let token = getStoredSupabaseToken();

  if (!token) {
    try {
      token = await refreshSupabaseAccessToken();
    } catch {
      throw new Error(
        'Django login succeeded, but Supabase access was not configured. Set SUPABASE_JWT_SECRET on the Django server and sign in again.'
      );
    }
  }

  syncSupabaseRealtimeAuth(token);

  const request = async (accessToken: string) => {
    try {
      return await trackedFetch(`${SUPABASE_URL}/rest/v1/${tableAndQuery}`, {
        headers: {
          apikey: SUPABASE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${accessToken}`,
        },
        signal,
      });
    } catch {
      throw new Error(
        'Could not reach Supabase. Check your internet connection and the configured project URL.'
      );
    }
  };

  let response = await request(token);

  if (response.status === 401) {
    try {
      token = await refreshSupabaseAccessToken();
    } catch (error) {
      if (error instanceof AdminSessionExpiredError) {
        expireAdminSession();
        throw new Error('Your admin session expired. Please sign in again.');
      }

      throw error;
    }

    response = await request(token);
  }

  if (response.status === 401) {
    throw new Error(
      'Supabase rejected the access token. Check that the Django signing secret matches the active Supabase JWT signing key.'
    );
  }

  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(errorMessage(body, `Supabase data request failed (${response.status}).`));
  }

  if (!Array.isArray(body)) {
    throw new Error(`Supabase returned an invalid response for ${tableAndQuery}.`);
  }

  return body as Record<string, unknown>[];
}

async function fetchEarthquakeFeedMetadata(signal?: AbortSignal): Promise<{
  events: Record<string, unknown>[];
  radius_km: number | null;
  blind_zone_km: number | null;
  magnitude_monitoring_radii: Array<{
    min_magnitude: number;
    max_magnitude: number;
    radius_km: number;
  }>;
  rawMetadata: Record<string, unknown>;
}> {
  try {
    const response = await fetchDjangoWithAuthRetry(
      `${API_BASE_URL}/earthquakes/`,
      {
        method: 'GET',
        signal,
      }
    );

    if (!response.ok) {
      return {
        events: [],
        radius_km: null,
        blind_zone_km: null,
        magnitude_monitoring_radii: [],
        rawMetadata: {},
      };
    }

    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;

    if (!payload || typeof payload !== 'object') {
      return {
        events: [],
        radius_km: null,
        blind_zone_km: null,
        magnitude_monitoring_radii: [],
        rawMetadata: {},
      };
    }

    const radii = Array.isArray(payload.magnitude_monitoring_radii)
      ? (payload.magnitude_monitoring_radii as Array<{
          min_magnitude: number;
          max_magnitude: number;
          radius_km: number;
        }>)
      : [];

    const radiusKm =
      typeof payload.radius_km === 'number'
        ? payload.radius_km
        : typeof payload.regional_radius_km === 'number'
        ? payload.regional_radius_km
        : null;

    const blindZoneKm =
      typeof payload.blind_zone_km === 'number'
        ? payload.blind_zone_km
        : null;

    return {
      events: Array.isArray(payload.events) ? (payload.events as Record<string, unknown>[]) : [],
      radius_km: radiusKm,
      blind_zone_km: blindZoneKm,
      magnitude_monitoring_radii: radii,
      rawMetadata: {
        ...payload,
        radius_km: radiusKm,
        blind_zone_km: blindZoneKm,
        magnitude_monitoring_radii: radii,
      },
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;

    console.warn('Failed to fetch earthquake feed metadata:', err);

    return {
      events: [],
      radius_km: null,
      blind_zone_km: null,
      magnitude_monitoring_radii: [],
      rawMetadata: {},
    };
  }
}

/**
 * Merge the earthquake feed and database monitoring rows.
 * The feed supplies event details, while the database row takes priority
 * for current alert-state fields such as acknowledgement and display status.
 */
function mergeEarthquakeMonitoringRows(
  feedEvents: Record<string, unknown>[],
  monitoringRows: Record<string, unknown>[]
): Record<string, unknown>[] {
  const eventMap = new Map<string, Record<string, unknown>>();

  const getEventKey = (row: Record<string, unknown>): string => {
    return String(
      row.external_event_id ||
      row.earthquake_event_id ||
      row.event_id ||
      row.id ||
      ''
    ).trim();
  };

  // Add feed events first.
  feedEvents.forEach((event, index) => {
    const key = getEventKey(event) || `feed-${index}`;
    eventMap.set(key, { ...event });
  });

  // Monitoring rows override matching feed events.
  monitoringRows.forEach((row, index) => {
    const key = getEventKey(row) || `monitoring-${index}`;
    const existing = eventMap.get(key);

    eventMap.set(key, {
      ...existing,
      ...row,
    });
  });

  return Array.from(eventMap.values()).sort((a, b) => {
    const dateA = Date.parse(
      String(a.event_occurred_at || a.alert_detected_at || a.created_at || '')
    );

    const dateB = Date.parse(
      String(b.event_occurred_at || b.alert_detected_at || b.created_at || '')
    );

    return (
      (Number.isFinite(dateB) ? dateB : 0) -
      (Number.isFinite(dateA) ? dateA : 0)
    );
  });
}

export async function fetchAdminOverview(signal?: AbortSignal): Promise<SupabaseOverview> {
  const [
    rawIncidents,
    incident_types,
    locations,
    responders,
    rawNotifications,
    responder_notifications,
    logs,
    users,
    earthquake_monitoring,
    earthquakeFeedMeta,
  ] = await Promise.all([
    fetchSupabaseTable('incident?select=*&order=reported_at.desc&limit=500', signal),
    fetchSupabaseTable('incident_types?select=*', signal),
    fetchSupabaseTable('location?select=*', signal),
    fetchSupabaseTable(
      'responder?select=responders_id,name,contact_number,availability_status,user_type',
      signal
    ),
    fetchSupabaseTable('notification?select=*&order=sent_at.desc&limit=500', signal),
    fetchSupabaseTable('responder_notification?select=*', signal),
    fetchSupabaseTable('logs?select=*&order=action_time.desc&limit=500', signal),
    fetchSupabaseTable(
      'user?select=user_id,name,student_id,course,phone_number,created_at,username,user_type',
      signal
    ),
    fetchSupabaseTable(
      'earthquake_monitoring?select=*&order=event_occurred_at.desc&limit=100',
      signal
    ).catch((err) => {
      console.warn('Failed to fetch earthquake_monitoring in fetchAdminOverview:', err);
      return [] as Record<string, unknown>[];
    }),
    fetchEarthquakeFeedMetadata(signal),
  ]);

  const incidentTypeMap = new Map<string, any>();

  for (const it of incident_types) {
    const id = (it as any).incident_types_id ?? (it as any).id;

    if (id !== undefined) {
      incidentTypeMap.set(String(id), it);
    }
  }

  const incidents = rawIncidents.map((inc: any) => {
    const typeId = inc.incident_type_id ?? inc.incidentType_id ?? inc.type_id;
    const matchedType = typeId !== undefined ? incidentTypeMap.get(String(typeId)) : null;
    const priorityLevel = matchedType?.priority_level || inc.priority_level || inc.priority || 'MINOR';

    const isUrgent =
      String(priorityLevel).toUpperCase() === 'URGENT' ||
      String(priorityLevel).toUpperCase() === 'CRITICAL';

    return {
      ...inc,
      incident_types: matchedType,
      priority_level: priorityLevel.toUpperCase(),
      priority: isUrgent ? 'critical' : 'minor',
    };
  });

  const incidentMap = new Map<string, any>();

  for (const inc of incidents) {
    const id = inc.incident_id ?? inc.id;

    if (id !== undefined) {
      incidentMap.set(String(id), inc);
    }
  }

  const notifications = rawNotifications.map((notif: any) => {
    const incId = notif.incident_id ?? notif.incidentId;
    const matchedIncident = incId !== undefined ? incidentMap.get(String(incId)) : null;

    const priorityLevel =
      matchedIncident?.priority_level || notif.priority_level || notif.priority || 'MINOR';

    const isUrgent =
      String(priorityLevel).toUpperCase() === 'URGENT' ||
      String(priorityLevel).toUpperCase() === 'CRITICAL';

    return {
      ...notif,
      incident: matchedIncident,
      priority_level: priorityLevel.toUpperCase(),
      priority: isUrgent ? 'critical' : 'minor',
      isCritical: isUrgent,
    };
  });

  const mergedEarthquakeMonitoring = mergeEarthquakeMonitoringRows(
    earthquakeFeedMeta.events,
    earthquake_monitoring
  );

  return {
    incidents,
    incident_types,
    locations,
    responders,
    notifications,
    responder_notifications,
    logs,
    users,
    earthquake_monitoring: mergedEarthquakeMonitoring,
    radius_km: earthquakeFeedMeta.radius_km,
    blind_zone_km: earthquakeFeedMeta.blind_zone_km,
    magnitude_monitoring_radii: earthquakeFeedMeta.magnitude_monitoring_radii,
    earthquake_monitoring_metadata: earthquakeFeedMeta.rawMetadata,
  } as SupabaseOverview;
}

export async function updateIncidentStatus(
  incidentId: string | number,
  status: string
): Promise<void> {
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    throw new Error('Supabase client settings are missing.');
  }

  let token = getStoredSupabaseToken();

  if (!token) {
    throw new Error('Supabase access token is missing.');
  }

  syncSupabaseRealtimeAuth(token);

  const normalizedInput = status.trim().toLowerCase();
  let formattedStatus = 'pending';

  if (['assigned', 'accepted', 'active', 'responding'].includes(normalizedInput)) {
    formattedStatus = 'ACCEPTED';
  } else if (['resolved', 'completed', 'closed', 'cancelled'].includes(normalizedInput)) {
    formattedStatus = 'resolved';
  } else if (normalizedInput === 'pending') {
    formattedStatus = 'pending';
  }

  const request = async (accessToken: string) => {
    try {
      let res = await trackedFetch(`${SUPABASE_URL}/rest/v1/incident?incident_id=eq.${incidentId}`, {
        method: 'PATCH',
        headers: {
          apikey: SUPABASE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        },
        body: JSON.stringify({ status: formattedStatus }),
      });

      if (!res.ok && (res.status === 400 || res.status === 404)) {
        res = await trackedFetch(`${SUPABASE_URL}/rest/v1/incident?id=eq.${incidentId}`, {
          method: 'PATCH',
          headers: {
            apikey: SUPABASE_PUBLISHABLE_KEY,
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            Prefer: 'return=representation',
          },
          body: JSON.stringify({ status: formattedStatus }),
        });
      }

      return res;
    } catch {
      throw new Error(
        'Could not reach Supabase. Check your internet connection and the configured project URL.'
      );
    }
  };

  let response = await request(token);

  if (response.status === 401) {
    try {
      token = await refreshSupabaseAccessToken();
    } catch (error) {
      if (error instanceof AdminSessionExpiredError) {
        expireAdminSession();
        throw new Error('Your admin session expired. Please sign in again.');
      }

      throw error;
    }

    response = await request(token);
  }

  if (response.status === 401) {
    throw new Error('Supabase rejected the access token.');
  }

  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(errorMessage(body, `Failed to update incident status (${response.status}).`));
  }
}

export async function deleteNotification(notificationId: string | number): Promise<void> {
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    throw new Error('Supabase client settings are missing.');
  }

  let token = getStoredSupabaseToken();

  if (!token) throw new Error('Supabase access token is missing.');

  syncSupabaseRealtimeAuth(token);

  const requestDelete = async (accessToken: string) => {
    return trackedFetch(
      `${SUPABASE_URL}/rest/v1/notification?notification_id=eq.${notificationId}&audience=eq.admin`,
      {
        method: 'DELETE',
        headers: {
          apikey: SUPABASE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${accessToken}`,
          Prefer: 'return=representation',
        },
      }
    );
  };

  let response = await requestDelete(token);

  if (response.status === 401) {
    token = await refreshSupabaseAccessToken();
    response = await requestDelete(token);
  }

  const body = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(errorMessage(body, `Failed to delete notification (${response.status}).`));
  }
}

export async function clearAllNotifications(): Promise<void> {
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    throw new Error('Supabase client settings are missing.');
  }

  let token = getStoredSupabaseToken();

  if (!token) throw new Error('Supabase access token is missing.');

  syncSupabaseRealtimeAuth(token);

  const requestClear = async (accessToken: string) => {
    return trackedFetch(`${SUPABASE_URL}/rest/v1/notification?notification_id=gt.0&audience=eq.admin`, {
      method: 'DELETE',
      headers: {
        apikey: SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${accessToken}`,
        Prefer: 'return=representation',
      },
    });
  };

  let response = await requestClear(token);

  if (response.status === 401) {
    token = await refreshSupabaseAccessToken();
    response = await requestClear(token);
  }

  const body = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(errorMessage(body, `Failed to clear all notifications (${response.status}).`));
  }
}

export async function markNotificationAsRead(notificationId: string | number): Promise<void> {
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    throw new Error('Supabase client settings are missing.');
  }

  let token = getStoredSupabaseToken();

  if (!token) throw new Error('Supabase access token is missing.');

  syncSupabaseRealtimeAuth(token);

  const requestPatch = async (accessToken: string) => {
    return trackedFetch(
      `${SUPABASE_URL}/rest/v1/notification?notification_id=eq.${notificationId}`,
      {
        method: 'PATCH',
        headers: {
          apikey: SUPABASE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        },
        body: JSON.stringify({ status: 'read' }),
      }
    );
  };

  let response = await requestPatch(token);

  if (response.status === 401) {
    token = await refreshSupabaseAccessToken();
    response = await requestPatch(token);
  }

  const body = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(errorMessage(body, `Failed to mark notification as read (${response.status}).`));
  }
}

export async function createResponder(responderData: {
  username?: string;
  email?: string;
  name: string;
  contact_number: string;
  availability_status?: string;
  user_type?: string;
  role?: string;
}): Promise<void> {
  const token = getAuthToken();

  if (!token) {
    throw new Error('Admin access token is missing. Please sign in again.');
  }

  const response = await fetchDjangoWithAuthRetry(`${API_BASE_URL}/clinic-staff/create/`, {
    method: 'POST',
    body: JSON.stringify({
      username:
        responderData.username ||
        (responderData.email ? responderData.email.split('@')[0] : undefined),
      email: responderData.email,
      name: responderData.name,
      contact_number: responderData.contact_number,
      availability_status: responderData.availability_status || 'available',
      role: responderData.role || responderData.user_type || 'Responder',
    }),
  });

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);

    throw new Error(
      errorMessage(body, `Failed to create responder or staff member (${response.status}).`)
    );
  }
}

export type ClinicStaffEditPayload = { name?: string; contact_number?: string };

// Runs on the server: the admin's Supabase login may not change rows in public.responder.
export async function updateClinicStaff(
  respondersId: string | number,
  payload: ClinicStaffEditPayload
): Promise<void> {
  if (!getAuthToken()) {
    throw new Error('Admin access token is missing. Please sign in again.');
  }

  const response = await fetchDjangoWithAuthRetry(
    `${API_BASE_URL}/clinic-staff/${encodeURIComponent(String(respondersId))}/`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    throw new Error(
      errorMessage(body, `Failed to update clinic staff member (${response.status}).`)
    );
  }
}

export interface ClinicPortalAccount {
  id: number;
  username: string;
  email: string;
  name: string;
}

export async function fetchClinicPortalAccounts(): Promise<ClinicPortalAccount[]> {
  const response = await fetchDjangoWithAuthRetry(`${API_BASE_URL}/clinic-portal-accounts/`);
  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(errorMessage(body, `Failed to load clinic portal accounts (${response.status}).`));
  }
  if (!Array.isArray(body)) {
    throw new Error('Django returned an invalid clinic portal account list.');
  }
  return body as ClinicPortalAccount[];
}

export async function createClinicPortalAccount(account: {
  username: string;
  email: string;
  name: string;
  password: string;
}): Promise<ClinicPortalAccount> {
  const response = await fetchDjangoWithAuthRetry(`${API_BASE_URL}/clinic-portal-accounts/`, {
    method: 'POST',
    body: JSON.stringify(account),
  });
  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(errorMessage(body, `Failed to create clinic portal account (${response.status}).`));
  }
  return body as ClinicPortalAccount;
}

export async function updateClinicPortalAccount(
  userId: number,
  changes: { username: string; email: string; name: string; password?: string },
): Promise<ClinicPortalAccount> {
  const response = await fetchDjangoWithAuthRetry(`${API_BASE_URL}/clinic-portal-accounts/${userId}/`, {
    method: 'PATCH',
    body: JSON.stringify(changes),
  });
  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(errorMessage(body, `Failed to update clinic portal account (${response.status}).`));
  }

  return body as ClinicPortalAccount;
}

export async function deleteClinicPortalAccount(userId: number): Promise<void> {
  const response = await fetchDjangoWithAuthRetry(
    `${API_BASE_URL}/clinic-portal-accounts/${userId}/`,
    { method: 'DELETE' }
  );
  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(errorMessage(body, `Failed to delete clinic portal account (${response.status}).`));
  }
}

export interface KioskAccount {
  id: number;
  code: string;
  username: string;
  name: string;
  location: string;
  is_active: boolean;
  last_seen_at: string | null;
}

export interface KioskAccountResponse extends KioskAccount {
  supabase_synced?: boolean;
  sync_warning?: string | null;
}

export async function fetchKioskAccounts(): Promise<KioskAccount[]> {
  const response = await fetchDjangoWithAuthRetry(`${API_BASE_URL}/kiosks/`);
  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(errorMessage(body, `Failed to load kiosk accounts (${response.status}).`));
  }
  const payload = body as { kiosks?: unknown } | null;
  if (!payload || !Array.isArray(payload.kiosks)) {
    throw new Error('Django returned an invalid kiosk account list.');
  }
  return payload.kiosks as KioskAccount[];
}

export type KioskAccountInput = Pick<KioskAccount, 'code' | 'username' | 'name' | 'location'> & {
  password: string;
};

export async function createKioskAccount(account: KioskAccountInput): Promise<KioskAccountResponse> {
  const response = await fetchDjangoWithAuthRetry(`${API_BASE_URL}/kiosks/`, {
    method: 'POST',
    body: JSON.stringify(account),
  });
  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(errorMessage(body, `Failed to create kiosk account (${response.status}).`));
  }
  return body as KioskAccount;
}

export type KioskAccountUpdate = Partial<
  Pick<KioskAccount, 'code' | 'username' | 'name' | 'location' | 'is_active'>
> & {
  password?: string;
};

export async function updateKioskAccount(
  accountId: number,
  updates: KioskAccountUpdate,
): Promise<KioskAccountResponse> {
  const response = await fetchDjangoWithAuthRetry(`${API_BASE_URL}/kiosks/${accountId}/`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });
  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(errorMessage(body, `Failed to update kiosk account (${response.status}).`));
  }
  return body as KioskAccount;
}

export async function deleteKioskAccount(accountId: number): Promise<void> {
  const response = await fetchDjangoWithAuthRetry(`${API_BASE_URL}/kiosks/${accountId}/`, {
    method: 'DELETE',
  });

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    throw new Error(errorMessage(body, `Failed to delete kiosk account (${response.status}).`));
  }
}

export async function createUser(userData: {
  name: string;
  username: string;
  password: string;
  course?: string;
  phone_number?: string;
  user_type?: string;
  student_id?: string;
  email?: string;
}): Promise<void> {
  const token = getAuthToken();

  if (!token) {
    throw new Error('Admin access token is missing. Please sign in again.');
  }

  const response = await fetchDjangoWithAuthRetry(`${API_BASE_URL}/users/create/`, {
    method: 'POST',
    body: JSON.stringify({
      username: userData.username,
      password: userData.password,
      name: userData.name,
      course: userData.course,
      phone_number: userData.phone_number,
      user_type: userData.user_type || 'user',
      student_id: userData.student_id,
      email:
        userData.email ||
        `${userData.username.toLowerCase().replace(/[^a-z0-9]/g, '')}@campus.edu`,
    }),
  });

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);

    throw new Error(errorMessage(body, `Failed to create user (${response.status}).`));
  }
}

export async function deleteUser(userId: string | number): Promise<void> {
  // Deleted by Django, not straight through Supabase: the admin's Supabase login
  // is not allowed to delete rows in public."user", and Supabase refused silently.
  if (!getAuthToken()) {
    throw new Error('Admin access token is missing. Please sign in again.');
  }

  const response = await fetchDjangoWithAuthRetry(
    `${API_BASE_URL}/users/${encodeURIComponent(String(userId))}/`,
    { method: 'DELETE' }
  );

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    throw new Error(errorMessage(body, `Failed to delete user (${response.status}).`));
  }
}

export type UserEditPayload = {
  name?: string;
  username?: string;
  student_id?: string;
  course?: string;
  phone_number?: string;
  // Leave out (or empty) to keep the current password.
  password?: string;
};

// Admin edit of a student/user account. Runs on the server, which checks the admin
// role, keeps usernames unique, hashes a new password and syncs the profile to Supabase.
export async function updateUser(
  userId: string | number,
  payload: UserEditPayload
): Promise<{ password_changed?: boolean; sync_warning?: string | null }> {
  if (!getAuthToken()) {
    throw new Error('Admin access token is missing. Please sign in again.');
  }

  const response = await fetchDjangoWithAuthRetry(
    `${API_BASE_URL}/users/${encodeURIComponent(String(userId))}/`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(errorMessage(body, `Failed to update user (${response.status}).`));
  }
  return (body && typeof body === 'object' ? body : {}) as {
    password_changed?: boolean;
    sync_warning?: string | null;
  };
}

// Profile picture links by user id. The pictures are in a private bucket, so the
// Django server signs the links; users without a picture are not listed.
export async function fetchUserAvatars(): Promise<Record<string, string>> {
  if (!getAuthToken()) return {};

  const response = await fetchDjangoWithAuthRetry(`${API_BASE_URL}/users/avatars/`);
  if (!response.ok) {
    throw new Error(`Failed to load profile pictures (${response.status}).`);
  }

  const body: unknown = await response.json().catch(() => null);
  const avatars =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as { avatars?: unknown }).avatars
      : null;
  return avatars && typeof avatars === 'object' && !Array.isArray(avatars)
    ? (avatars as Record<string, string>)
    : {};
}

export async function subscribeToIncidentInserts(
  onChange: () => void,
  onError: (message: string) => void
): Promise<() => void> {
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY || !supabase) {
    throw new Error(
      'Supabase client settings are missing. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.'
    );
  }

  const token = getStoredSupabaseToken();

  if (!token) {
    throw new Error(
      'Django login succeeded, but Supabase access was not configured. Set SUPABASE_JWT_SECRET on the Django server and sign in again.'
    );
  }

  syncSupabaseRealtimeAuth(token);

  const channel = supabase
    .channel('admin-incident-changes')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'incident' },
      onChange
    )
    .subscribe((status) => {
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        onError(
          `Supabase Realtime subscription ${status.toLowerCase()}. Live updates may be delayed.`
        );
      }
    });

  return () => {
    void supabase.removeChannel(channel);
  };
}

function normalizeIncidentAttachmentPath(rawPath: string | null | undefined): string | null {
  if (!rawPath || typeof rawPath !== 'string') return null;

  const trimmed = rawPath.trim();

  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return null;

  return trimmed
    .replace(/^\/+/, '')
    .replace(new RegExp(`^${INCIDENT_ATTACHMENTS_BUCKET}/+`), '');
}

export async function createIncidentAttachmentSignedUrl(
  attachmentPath: string | null | undefined,
  expiresInSeconds = 60,
): Promise<string> {
  const objectPath = normalizeIncidentAttachmentPath(attachmentPath);

  if (!objectPath) {
    throw new Error('No valid private attachment path found for this incident.');
  }

  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    throw new Error(
      'Supabase client settings are missing. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.'
    );
  }

  let token = getStoredSupabaseToken() || SUPABASE_PUBLISHABLE_KEY;

  const requestSign = async (accessToken: string) => {
    return trackedFetch(
      `${SUPABASE_URL}/storage/v1/object/sign/${INCIDENT_ATTACHMENTS_BUCKET}/${objectPath}`,
      {
        method: 'POST',
        headers: {
          apikey: SUPABASE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ expiresIn: expiresInSeconds }),
      },
    );
  };

  let response = await requestSign(token);

  if (response.status === 401) {
    try {
      token = await refreshSupabaseAccessToken();
    } catch (error) {
      if (error instanceof AdminSessionExpiredError) {
        expireAdminSession();
        throw new Error('Your admin session expired. Please sign in again.');
      }

      throw error;
    }

    response = await requestSign(token);
  }

  const body = (await response.json().catch(() => null)) as {
    signedURL?: string;
    signedUrl?: string;
    message?: string;
    error?: string;
  } | null;

  const signedPath = body?.signedURL || body?.signedUrl;

  if (!response.ok || !signedPath) {
    throw new Error(
      body?.message ||
        body?.error ||
        `Failed to create signed URL for incident attachment (${response.status}).`,
    );
  }

  if (/^https?:\/\//i.test(signedPath)) {
    return signedPath;
  }

  const normalizedSignedPath = signedPath.startsWith('/storage/v1')
    ? signedPath
    : `/storage/v1${signedPath.startsWith('/') ? '' : '/'}${signedPath}`;

  return `${SUPABASE_URL}${normalizedSignedPath}`;
}

/**
 * Every incident reported from startMs up to (not including) endMs, for the printed reports.
 * The dashboard only loads the newest 500, so this reads page by page until nothing is left.
 */
export async function fetchIncidentsForReport(
  startMs: number,
  endMs: number,
  signal?: AbortSignal
): Promise<Incident[]> {
  const from = new Date(startMs).toISOString();
  const to = new Date(endMs).toISOString();

  const fetchAllIncidents = async () => {
    const rows: Record<string, unknown>[] = [];
    for (;;) {
      const page = await fetchSupabaseTable(
        'incident?select=incident_id,incident_types_id,location_id,location_description,reported_at,status' +
          `&reported_at=gte.${from}&reported_at=lt.${to}` +
          `&order=reported_at.asc,incident_id.asc&limit=1000&offset=${rows.length}`,
        signal
      );
      if (page.length === 0) return rows;
      rows.push(...page);
    }
  };

  const [incidents, incident_types, locations] = await Promise.all([
    fetchAllIncidents(),
    fetchSupabaseTable('incident_types?select=*', signal),
    fetchSupabaseTable('location?select=*', signal),
  ]);

  return mapIncidents({
    incidents,
    incident_types,
    locations,
    responders: [],
    notifications: [],
    responder_notifications: [],
    logs: [],
  });
}
