import { File } from 'expo-file-system';
import { diagnoseConnection, trackedFetch } from './connection';

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  name?: string;
  student_id?: string;
  course?: string;
  phone_number?: string;
  role: 'user' | 'clinic_staff' | 'admin';
}

export interface AuthSession {
  access: string;
  refresh: string;
  supabase_access_token: string | null;
  supabase_synced?: boolean;
  sync_warning?: string | null;
  user: AuthUser;
}

export interface KioskDeviceInfo {
  code: string;
  name: string;
  location: string;
}

export interface KioskAuthentication {
  session: AuthSession;
  kiosk: KioskDeviceInfo;
}

export interface ProfileSyncResult {
  supabase_synced: boolean;
  sync_warning: string | null;
}

export interface ProfileUpdatePayload {
  name: string;
  username: string;
  email?: string;
  student_id: string;
  course: string;
  phone_number: string;
}

export interface ProfileUpdateResponse {
  message: string;
  supabase_synced: boolean;
  sync_warning: string | null;
  user: AuthUser;
}

export interface IncidentReportResponse {
  incident_id: number;
  status: string;
  reported_at: string | null;
  notification_sent: false;
}

export interface IncidentAttachmentInput {
  uri: string;
  mimeType?: string | null;
  fileName?: string | null;
}

export interface IncidentReportPayload {
  incident_type: string;
  description: string;
  location: string;
  attachment?: IncidentAttachmentInput | null;
}

export interface IncidentHistoryItem {
  id: number | string;
  incident_type: string;
  description: string;
  location: string;
  status: string;
  reported_at: string | null;
}

export interface SensorDataResponse {
  temperature_c: number;
  humidity_percent?: number;
  recorded_at?: string;
}

export interface IncidentTypeRecord {
  incident_types_id: number;
  incident_name: string;
}

export type EarthquakeClassification = 'monitoring' | 'advisory' | 'earthquake_alert';

const VALID_CLASSIFICATIONS: ReadonlySet<EarthquakeClassification> = new Set([
  'monitoring',
  'advisory',
  'earthquake_alert',
]);

export function normalizeEarthquakeClassification(
  value: unknown,
): EarthquakeClassification {
  if (typeof value === 'string' && VALID_CLASSIFICATIONS.has(value as EarthquakeClassification)) {
    return value as EarthquakeClassification;
  }
  return 'monitoring';
}

export interface EarthquakeEvent {
  id: string;
  external_event_id?: string;
  magnitude: number | null;
  place: string;
  time: number | string | null;
  event_occurred_at?: string;
  evaluated_at?: string;
  url?: string;
  detail_url?: string;
  latitude?: number | null;
  longitude?: number | null;
  depth_km: number | null;
  distance_from_cdo_km: number | null;
  reported_intensity?: string | null;
  classification?: EarthquakeClassification;
  alert_display_active?: boolean;
  acknowledged?: boolean;
  source: string;
}

interface ApiErrorBody {
  detail?: unknown;
  message?: unknown;
  [key: string]: unknown;
}

export class ApiHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ApiHttpError';
  }
}

export class SupabaseRestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'SupabaseRestError';
  }
}

const API_BASE_URL = process.env.EXPO_PUBLIC_API_URL?.trim().replace(/\/+$/, '');
const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, '');
const SUPABASE_PUBLISHABLE_KEY = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
const SUPABASE_FETCH_TIMEOUT_MS = 15000;
/** React Native never gives up on a request by itself; a hung one would stop the alerts. */
const EARTHQUAKE_FETCH_TIMEOUT_MS = 10000;
const ATTACHMENT_UPLOAD_TIMEOUT_MS = 90000;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5 MB
const INCIDENT_ATTACHMENTS_BUCKET = 'incident-attachments';

function readableError(body: ApiErrorBody | null, fallback: string): string {
  if (!body) return fallback;
  if (typeof body.detail === 'string') return body.detail;
  if (typeof body.message === 'string') return body.message;

  const messages = Object.entries(body)
    .flatMap(([field, value]) => {
      if (field === 'detail') return [];
      const entries = Array.isArray(value) ? value : [value];
      return entries
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => `${field}: ${entry}`);
    });

  return messages.join('\n') || fallback;
}

async function responseBody(response: Response): Promise<unknown> {
  return response.json().catch(() => null) as Promise<unknown>;
}

export function isUnauthorizedError(error: unknown): boolean {
  if (error instanceof ApiHttpError || error instanceof SupabaseRestError) {
    return error.status === 401;
  }
  if (error && typeof error === 'object' && 'status' in error) {
    return (error as { status?: unknown }).status === 401;
  }
  return error instanceof Error && (error.message.includes('401') || error.message.includes('Unauthorized'));
}

function formatNetworkFailureReason(error: unknown): string {
  if (!(error instanceof Error)) return 'Unknown network error';
  const normalizedMessage = error.message.toLowerCase();
  if (
    error.name === 'AbortError' ||
    normalizedMessage.includes('aborted') ||
    normalizedMessage.includes('canceled') ||
    normalizedMessage.includes('cancelled')
  ) {
    return 'Request timed out or was canceled';
  }

  const cause = (error as { cause?: unknown }).cause;
  const causeMessage =
    cause && typeof cause === 'object' && 'message' in cause && typeof (cause as { message?: unknown }).message === 'string'
      ? (cause as { message: string }).message
      : null;

  if (causeMessage && causeMessage !== error.message) {
    return `${error.message} (${causeMessage})`;
  }
  return error.message;
}

function assertValidSupabaseConfig(): { url: string; key: string } {
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    throw new Error(
      'Supabase client settings are missing. Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY, then restart Expo.',
    );
  }

  try {
    const parsed = new URL(SUPABASE_URL);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('URL must use http or https');
    }
  } catch {
    throw new Error(
      `Invalid EXPO_PUBLIC_SUPABASE_URL ("${SUPABASE_URL}"). Set it to a valid https:// Supabase project URL and restart Expo.`,
    );
  }

  return { url: SUPABASE_URL, key: SUPABASE_PUBLISHABLE_KEY };
}

async function fetchWithTimeout(
  url: string,
  init?: RequestInit,
  timeoutMs = SUPABASE_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await trackedFetch(url, {
      ...init,
      signal: init?.signal ?? controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) await diagnoseConnection(url);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function authenticate(
  action: 'login' | 'register',
  payload: Record<string, string>,
): Promise<AuthSession> {
  if (!API_BASE_URL) {
    throw new Error(
      'API address is not set. Set EXPO_PUBLIC_API_URL to your computer’s LAN IP, then restart Expo.',
    );
  }

  let response: Response;
  try {
    const authEndpoint = action === 'login' ? 'login/mobile' : 'register';
    response = await trackedFetch(`${API_BASE_URL}/api/auth/${authEndpoint}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    throw new Error(
      `Could not reach the SAFE server at ${API_BASE_URL} (${formatNetworkFailureReason(error)}). Check this device's internet connection.`,
    );
  }

  const body = await responseBody(response) as (ApiErrorBody & Partial<AuthSession>) | null;
  if (!response.ok) {
    throw new ApiHttpError(
      readableError(body, `Authentication failed (${response.status}).`),
      response.status,
    );
  }

  if (!body?.access || !body.refresh || !body.user) {
    throw new Error('Django returned an incomplete authentication response.');
  }
  return {
    ...body,
    supabase_access_token: typeof body.supabase_access_token === 'string'
      ? body.supabase_access_token
      : null,
  } as AuthSession;
}

export async function authenticateKiosk(
  username: string,
  password: string,
): Promise<KioskAuthentication> {
  if (!API_BASE_URL) {
    throw new Error('Django API address is not set. Check EXPO_PUBLIC_API_URL.');
  }

  let response: Response;
  try {
    response = await trackedFetch(`${API_BASE_URL}/api/auth/kiosks/authenticate/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username.trim(), password }),
    });
  } catch (error) {
    throw new Error(
      `Could not reach the SAFE server at ${API_BASE_URL} (${formatNetworkFailureReason(error)}). Check the kiosk's internet connection.`,
    );
  }

  const body = await responseBody(response) as (
    ApiErrorBody & Partial<AuthSession> & { kiosk?: KioskDeviceInfo }
  ) | null;
  if (!response.ok) {
    throw new ApiHttpError(
      readableError(body, `Kiosk setup failed (${response.status}).`),
      response.status,
    );
  }
  if (!body?.access || !body.refresh || !body.user || !body.kiosk?.code) {
    throw new Error('Django returned an incomplete kiosk authentication response.');
  }

  return {
    session: {
      ...body,
      supabase_access_token: typeof body.supabase_access_token === 'string'
        ? body.supabase_access_token
        : null,
    } as AuthSession,
    kiosk: body.kiosk,
  };
}

export async function syncProfile(accessToken: string): Promise<ProfileSyncResult> {
  if (!API_BASE_URL) {
    throw new Error('Django API address is not set. Check EXPO_PUBLIC_API_URL and restart Expo.');
  }

  let response: Response;
  try {
    response = await trackedFetch(`${API_BASE_URL}/api/auth/profile/sync/`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch {
    throw new Error('Could not reach Django to sync your profile. Check the server and your network connection.');
  }

  const body = await responseBody(response) as (ApiErrorBody & Partial<ProfileSyncResult>) | null;
  if (!response.ok) {
    throw new ApiHttpError(
      readableError(body, `Profile sync failed (${response.status}).`),
      response.status,
    );
  }
  if (typeof body?.supabase_synced !== 'boolean') {
    throw new Error('Django returned an incomplete profile sync response.');
  }
  return {
    supabase_synced: body.supabase_synced,
    sync_warning: typeof body.sync_warning === 'string' ? body.sync_warning : null,
  };
}

export async function fetchProfile(accessToken: string): Promise<AuthUser> {
  if (!API_BASE_URL) {
    throw new Error('API address is not set. Check EXPO_PUBLIC_API_URL and restart Expo.');
  }

  let response: Response;
  try {
    response = await trackedFetch(`${API_BASE_URL}/api/auth/profile/`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch {
    throw new Error('Could not reach Django to fetch your profile. Check your network connection.');
  }

  const body = await responseBody(response) as (ApiErrorBody & Partial<AuthUser>) | null;
  if (!response.ok) {
    throw new ApiHttpError(
      readableError(body as ApiErrorBody | null, `Failed to fetch profile (${response.status}).`),
      response.status,
    );
  }

  if (!body?.id || !body?.username) {
    throw new Error('Django returned an incomplete profile response.');
  }

  return body as AuthUser;
}

export async function fetchProfileWithSession(
  session: AuthSession,
): Promise<{ user: AuthUser; session: AuthSession }> {
  try {
    const user = await fetchProfile(session.access);
    return { user, session };
  } catch (error) {
    if (isUnauthorizedError(error)) {
      const refreshedSession = await refreshSupabaseSession(session);
      const user = await fetchProfile(refreshedSession.access);
      return { user, session: refreshedSession };
    }
    throw error;
  }
}

export async function updateProfile(accessToken: string, payload: ProfileUpdatePayload): Promise<ProfileUpdateResponse> {
  if (!API_BASE_URL) {
    throw new Error('Django API address is not set. Check EXPO_PUBLIC_API_URL and restart Expo.');
  }

  let response: Response;
  try {
    response = await trackedFetch(`${API_BASE_URL}/api/auth/profile/update/`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error('Could not reach Django to update your profile. Check your network connection.');
  }

  const body = await responseBody(response) as (ApiErrorBody & Partial<ProfileUpdateResponse>) | null;
  if (!response.ok) {
    throw new ApiHttpError(
      readableError(body, `Failed to update profile credentials (${response.status}).`),
      response.status,
    );
  }

  if (!body?.user) {
    throw new Error('Django returned an incomplete profile update response.');
  }

  return body as ProfileUpdateResponse;
}

/** When a JWT expires, in milliseconds since 1970, or null if it cannot be read. */
export function getJwtExpiryMs(token?: string | null): number | null {
  const part = token?.split('.')[1];
  if (!part) return null;
  try {
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')));
    return typeof payload?.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

export async function refreshSupabaseSession(session: AuthSession): Promise<AuthSession> {
  if (!API_BASE_URL) throw new Error('Django API address is not set. Check EXPO_PUBLIC_API_URL.');

  let refreshedResponse: Response;
  try {
    refreshedResponse = await fetchWithTimeout(`${API_BASE_URL}/api/auth/token/refresh/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh: session.refresh }),
    });
  } catch {
    throw new Error('Could not reach Django to renew your sign-in. Connect to the network and sign in again.');
  }
  const refreshedBody = await responseBody(refreshedResponse) as (ApiErrorBody & {
    access?: string;
    refresh?: string;
  }) | null;
  if (!refreshedResponse.ok || !refreshedBody?.access) {
    throw new ApiHttpError(
      readableError(refreshedBody, 'Your sign-in has expired. Sign in again.'),
      refreshedResponse.status,
    );
  }

  let tokenResponse: Response;
  try {
    tokenResponse = await trackedFetch(`${API_BASE_URL}/api/auth/token/supabase/`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${refreshedBody.access}` },
    });
  } catch {
    throw new Error('Could not reach Django to refresh Supabase access. Connect to the network and retry.');
  }
  const tokenBody = await responseBody(tokenResponse) as (ApiErrorBody & {
    supabase_access_token?: string;
  }) | null;
  if (!tokenResponse.ok || !tokenBody?.supabase_access_token) {
    throw new ApiHttpError(
      readableError(tokenBody, `Could not refresh Supabase access (${tokenResponse.status}).`),
      tokenResponse.status,
    );
  }

  return {
    ...session,
    access: refreshedBody.access,
    refresh: refreshedBody.refresh ?? session.refresh,
    supabase_access_token: tokenBody.supabase_access_token,
  };
}

export async function fetchUserIncidents(accessToken: string): Promise<IncidentHistoryItem[]> {
  if (!API_BASE_URL) {
    throw new Error('Django API address is not set. Check EXPO_PUBLIC_API_URL.');
  }

  let response: Response;
  try {
    response = await trackedFetch(`${API_BASE_URL}/api/auth/incidents/`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch {
    throw new Error('Could not reach Django to fetch incident history. Check your network connection.');
  }

  const body = await responseBody(response);
  if (!response.ok) {
    throw new ApiHttpError(
      readableError(body as ApiErrorBody | null, `Failed to fetch incident history (${response.status}).`),
      response.status,
    );
  }

  return (body as IncidentHistoryItem[]) || [];
}

export async function fetchUserIncidentsWithSession(
  session: AuthSession,
): Promise<{ incidents: IncidentHistoryItem[]; session: AuthSession }> {
  try {
    const incidents = await fetchUserIncidents(session.access);
    return { incidents, session };
  } catch (error) {
    if (isUnauthorizedError(error)) {
      const refreshedSession = await refreshSupabaseSession(session);
      const incidents = await fetchUserIncidents(refreshedSession.access);
      return { incidents, session: refreshedSession };
    }
    throw error;
  }
}

export async function fetchEarthquakes(accessToken: string): Promise<EarthquakeEvent[]> {
  if (!API_BASE_URL) {
    throw new Error('Django API address is not set. Check EXPO_PUBLIC_API_URL.');
  }

  let response: Response;
  try {
    // Alerts only: a few KB instead of the 30-day history on every check.
    response = await fetchWithTimeout(`${API_BASE_URL}/api/auth/earthquakes/?alerts_only=1`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    }, EARTHQUAKE_FETCH_TIMEOUT_MS);
  } catch {
    throw new Error('Could not reach Django to fetch regional earthquake data. Check your network connection.');
  }

  const body = await responseBody(response) as (ApiErrorBody & { events?: EarthquakeEvent[] }) | null;
  if (!response.ok) {
    throw new ApiHttpError(
      readableError(body, `Failed to fetch earthquake feed (${response.status}).`),
      response.status,
    );
  }

  const events = Array.isArray(body?.events) ? body.events : [];
  return events.map((event) => ({
    ...event,
    classification: normalizeEarthquakeClassification(event.classification),
    reported_intensity:
      typeof event.reported_intensity === 'string' && event.reported_intensity.trim()
        ? event.reported_intensity.trim()
        : null,
  }));
}

export async function fetchEarthquakesWithSession(
  session: AuthSession,
): Promise<{ events: EarthquakeEvent[]; session: AuthSession }> {
  try {
    const events = await fetchEarthquakes(session.access);
    return { events, session };
  } catch (error) {
    if (isUnauthorizedError(error)) {
      const refreshedSession = await refreshSupabaseSession(session);
      const events = await fetchEarthquakes(refreshedSession.access);
      return { events, session: refreshedSession };
    }
    throw error;
  }
}

function resolveAttachmentExtension(attachment: IncidentAttachmentInput, contentType: string): string {
  if (contentType.includes('png')) return 'png';
  if (contentType.includes('webp')) return 'webp';
  if (contentType.includes('jpeg') || contentType.includes('jpg')) return 'jpg';

  const nameSource = attachment.fileName || attachment.uri || '';
  const match = nameSource.toLowerCase().match(/\.(jpg|jpeg|png|webp)(?:[?#].*)?$/);
  if (match?.[1]) {
    return match[1] === 'jpeg' ? 'jpg' : match[1];
  }
  return 'jpg';
}

function buildReporterAttachmentObjectPath(params: {
  userId: number | string;
  ext: string;
}): string {
  const { userId, ext } = params;
  const cleanUserId = String(userId).trim().replace(/[^a-zA-Z0-9_-]/g, '');
  const uniquePart = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return `${cleanUserId}/${uniquePart}.${ext}`;
}

async function uploadIncidentAttachment(params: {
  supabaseUrl: string;
  supabaseKey: string;
  bearerToken: string;
  userId: number | string;
  attachment: IncidentAttachmentInput;
}): Promise<string> {
  const { supabaseUrl, supabaseKey, bearerToken, userId, attachment } = params;
  const contentType = attachment.mimeType?.trim() || 'image/jpeg';
  const ext = resolveAttachmentExtension(attachment, contentType);
  const objectPath = buildReporterAttachmentObjectPath({ userId, ext });

  let fileBuffer: ArrayBuffer;
  try {
    if (/^file:\/\//i.test(attachment.uri)) {
      fileBuffer = await new File(attachment.uri).arrayBuffer();
    } else {
      const fileResponse = await fetchWithTimeout(
        attachment.uri,
        undefined,
        ATTACHMENT_UPLOAD_TIMEOUT_MS,
      );
      if (!fileResponse.ok) {
        throw new Error(`Unable to read captured reporter photo (${fileResponse.status}).`);
      }
      fileBuffer = await fileResponse.arrayBuffer();
    }
  } catch (error) {
    throw new Error(
      `Failed to read captured reporter photo (${formatNetworkFailureReason(error)}).`,
    );
  }

  if (fileBuffer.byteLength === 0) {
    throw new Error('Captured reporter photo is empty.');
  }

  if (fileBuffer.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new Error('Captured reporter photo exceeds the 5 MB limit.');
  }

  const uploadResponse = await fetchWithTimeout(
    `${supabaseUrl}/storage/v1/object/${INCIDENT_ATTACHMENTS_BUCKET}/${objectPath}`,
    {
      method: 'POST',
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${bearerToken}`,
        'Content-Type': contentType,
        'x-upsert': 'false',
      },
      body: fileBuffer,
    },
    ATTACHMENT_UPLOAD_TIMEOUT_MS,
  );

  const uploadBody = await responseBody(uploadResponse);
  if (!uploadResponse.ok) {
    // Storage answers HTTP 400 with statusCode "401"/"403" for an expired token. Report it
    // as 401 so submitIncidentReport renews the sign-in and tries again.
    const storageStatus = String((uploadBody as { statusCode?: unknown } | null)?.statusCode ?? '');
    const status = storageStatus === '401' || storageStatus === '403' ? 401 : uploadResponse.status;
    throw new SupabaseRestError(
      readableError(uploadBody as ApiErrorBody | null, `Failed to upload reporter photo (${uploadResponse.status}).`),
      status,
    );
  }

  return objectPath;
}

// Every incident type (active or not) with its id, kept from the last lookup so that
// submitting a report needs one request (the insert) instead of two. fetchIncidentTypes
// fills it when the report screen loads.
type IncidentTypeIdRow = { incident_types_id?: number; incident_name?: string };
const INCIDENT_TYPE_CACHE_MS = 10 * 60 * 1000;
let incidentTypeIdCache: { rows: IncidentTypeIdRow[]; at: number } | null = null;

function rememberIncidentTypeIds(rows: unknown): void {
  if (Array.isArray(rows) && rows.length > 0) {
    incidentTypeIdCache = { rows: rows as IncidentTypeIdRow[], at: Date.now() };
  }
}

async function submitIncidentReportWithToken(
  session: AuthSession,
  payload: IncidentReportPayload,
): Promise<IncidentReportResponse> {
  const { url: supabaseUrl, key: supabaseKey } = assertValidSupabaseConfig();
  const effectiveToken = session.supabase_access_token || supabaseKey;

  const request = async (
    url: string,
    init?: RequestInit,
    timeoutMs = SUPABASE_FETCH_TIMEOUT_MS,
  ): Promise<Response> => {
    const headers = new Headers(init?.headers);
    headers.set('apikey', supabaseKey);
    headers.set('Authorization', `Bearer ${effectiveToken}`);
    try {
      return await fetchWithTimeout(url, { ...init, headers }, timeoutMs);
    } catch (error) {
      throw new Error(
        `Could not reach Supabase (${formatNetworkFailureReason(error)}). Check your internet connection and EXPO_PUBLIC_SUPABASE_URL.`,
      );
    }
  };

  const loadTypes = async (): Promise<IncidentTypeIdRow[] | null> => {
    const typeResponse = await request(`${supabaseUrl}/rest/v1/incident_types?select=incident_types_id,incident_name`);
    const typeBody = await responseBody(typeResponse);
    if (!typeResponse.ok) {
      throw new SupabaseRestError(
        readableError(typeBody as ApiErrorBody | null, `Supabase incident type lookup failed (${typeResponse.status}).`),
        typeResponse.status,
      );
    }
    rememberIncidentTypeIds(typeBody);
    return typeBody as IncidentTypeIdRow[] | null;
  };

  const cachedTypes =
    incidentTypeIdCache && Date.now() - incidentTypeIdCache.at < INCIDENT_TYPE_CACHE_MS
      ? incidentTypeIdCache.rows
      : null;
  let types: IncidentTypeIdRow[] | null = cachedTypes ?? (await loadTypes());
  const findType = (name: string) =>
    types?.find((t) => t.incident_name?.trim().toLowerCase() === name.trim().toLowerCase());

  // A type that is not in Supabase (such as one a reporter typed for "Others") becomes the
  // report's own incident type: Supabase creates it (hidden from the app lists) and returns
  // its id. If that is not possible (database function not installed yet), the report is
  // filed under "Others" (or "Emergency") with the typed type at the start of the
  // description, e.g. "[Gas smell in the canteen] ...".
  const requestedType = payload.incident_type.trim();
  // A type added since the list was kept: look it up fresh once.
  if (cachedTypes && requestedType && !findType(requestedType)) {
    types = await loadTypes();
  }
  let incidentTypeId: number | undefined = findType(requestedType)?.incident_types_id;
  let reportDescription = payload.description;
  if (typeof incidentTypeId !== 'number' && requestedType && requestedType.toLowerCase() !== 'others') {
    try {
      const rpcResponse = await request(`${supabaseUrl}/rest/v1/rpc/get_or_create_custom_incident_type`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_name: requestedType }),
      });
      const rpcBody = await responseBody(rpcResponse);
      if (rpcResponse.ok && typeof rpcBody === 'number') {
        incidentTypeId = rpcBody;
      }
    } catch {
      // Fall through to "Others" below.
    }
  }
  if (typeof incidentTypeId !== 'number') {
    incidentTypeId = (findType('Others') ?? findType('Emergency'))?.incident_types_id;
    if (requestedType && requestedType.toLowerCase() !== 'others') {
      reportDescription = `[${requestedType}] ${reportDescription}`;
    }
  }

  if (typeof incidentTypeId !== 'number') {
    throw new Error(`Incident type "${payload.incident_type}" not found in Supabase.`);
  }

  // Upload the attachment before inserting into `incident` so the row already has `attachment_url`.
  let attachmentObjectPath: string | null = null;
  if (payload.attachment?.uri) {
    attachmentObjectPath = await uploadIncidentAttachment({
      supabaseUrl,
      supabaseKey,
      bearerToken: effectiveToken,
      userId: session.user.id,
      attachment: payload.attachment,
    });
  }

  const incidentBody: Record<string, unknown> = {
    incident_types_id: incidentTypeId,
    description: reportDescription,
    location_description: payload.location,
    user_id: session.user.id,
    ...(attachmentObjectPath ? { attachment_url: attachmentObjectPath } : {}),
  };

  const createResponse = await request(`${supabaseUrl}/rest/v1/incident`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify(incidentBody),
  });
  const createBody = await responseBody(createResponse);
  if (!createResponse.ok) {
    throw new SupabaseRestError(
      readableError(createBody as ApiErrorBody | null, `Supabase report submission failed (${createResponse.status}).`),
      createResponse.status,
    );
  }

  const created = (createBody as Array<Record<string, unknown>> | null)?.[0];
  const rawId = created?.incident_id ?? created?.id;
  const incidentId = Number(rawId);

  if (!Number.isSafeInteger(incidentId) || typeof (created?.status ?? 'pending') !== 'string') {
    throw new Error('Supabase did not return the saved incident confirmation.');
  }

  return {
    incident_id: incidentId,
    status: String(created?.status ?? 'Pending'),
    reported_at: typeof created?.reported_at === 'string' ? created.reported_at : null,
    notification_sent: false,
  };
}

export async function submitIncidentReport(
  session: AuthSession,
  payload: IncidentReportPayload,
): Promise<{ report: IncidentReportResponse; session: AuthSession }> {
  // An expired token would fail first (after the kiosk's photo upload): renew it up front.
  const expiresAt = getJwtExpiryMs(session.supabase_access_token);
  if (expiresAt !== null && expiresAt <= Date.now()) {
    const renewedSession = await refreshSupabaseSession(session);
    return {
      report: await submitIncidentReportWithToken(renewedSession, payload),
      session: renewedSession,
    };
  }

  try {
    return {
      report: await submitIncidentReportWithToken(session, payload),
      session,
    };
  } catch (error) {
    if (!(error instanceof SupabaseRestError) || error.status !== 401) throw error;
    if (session.supabase_access_token) {
      const refreshedSession = await refreshSupabaseSession(session);
      return {
        report: await submitIncidentReportWithToken(refreshedSession, payload),
        session: refreshedSession,
      };
    }
    throw error;
  }
}

export async function fetchLatestSensorData(
  supabaseAccessToken?: string | null,
): Promise<SensorDataResponse | null> {
  const { url: supabaseUrl, key: supabaseKey } = assertValidSupabaseConfig();
  const bearerToken = supabaseAccessToken?.trim() || supabaseKey;
  const url = `${supabaseUrl}/rest/v1/safe_sensor_data?select=temperature_c,humidity_percent,recorded_at&temperature_c=not.is.null&order=recorded_at.desc&limit=1`;

  const attemptFetch = async (): Promise<SensorDataResponse | null> => {
    const response = await fetchWithTimeout(url, {
      method: 'GET',
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${bearerToken}`,
        'Content-Type': 'application/json',
      },
    });

    const body = await responseBody(response);
    if (!response.ok) {
      throw new SupabaseRestError(
        readableError(body as ApiErrorBody | null, `Failed to fetch sensor data (${response.status}).`),
        response.status,
      );
    }

    const data = body as Array<SensorDataResponse> | null;
    return data && data.length > 0 ? data[0] : null;
  };

  try {
    return await attemptFetch();
  } catch (error) {
    if (error instanceof SupabaseRestError) throw error;

    try {
      return await attemptFetch();
    } catch (retryError) {
      if (retryError instanceof SupabaseRestError) throw retryError;
      throw new Error(
        `Could not reach Supabase to fetch sensor data (${formatNetworkFailureReason(retryError)}). Check EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY, and device network connectivity.`,
      );
    }
  }
}

export async function fetchIncidentTypes(): Promise<IncidentTypeRecord[]> {
  const { url: supabaseUrl, key: supabaseKey } = assertValidSupabaseConfig();

  try {
    const response = await fetchWithTimeout(`${supabaseUrl}/rest/v1/incident_types?select=incident_types_id,incident_name,is_active&order=sort_order.asc.nullslast,incident_types_id.asc`, {
      method: 'GET',
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
        'Content-Type': 'application/json',
      },
    });

    const body = await responseBody(response);
    if (!response.ok) {
      throw new SupabaseRestError(
        readableError(body as ApiErrorBody | null, `Failed to fetch incident types (${response.status}).`),
        response.status,
      );
    }

    if (!Array.isArray(body)) return [];
    rememberIncidentTypeIds(body);
    // Hidden types (such as Emergency and types typed under "Others") are not listed.
    return (body as Array<IncidentTypeRecord & { is_active?: boolean | null }>).filter(
      (row) => row.is_active !== false,
    );
  } catch (error) {
    console.error('fetchIncidentTypes error:', error);
    return [];
  }
}