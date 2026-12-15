import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchAdminOverview,
  fetchSupabaseTable,
  markNotificationAsRead as apiMarkNotificationAsRead,
  supabase,
} from './api';
import {
  mapIncidents,
  mapLogs,
  mapNotifications,
  mapResponders,
  mapUsers,
  type LiveNotification,
  type LiveUser,
  type SupabaseOverview,
} from './data/liveData';
import type { Incident, IncidentLog, Responder } from './data/mockData';
import { friendlyError, trackedFetch } from '../connection';
import { playReportSound, unlockReportSound } from '../reportSound';

export interface MagnitudeMonitoringBand {
  min_magnitude: number;
  max_magnitude: number;
  radius_km: number;
}

export interface EarthquakeAlertRecord {
  id: string;
  external_event_id: string;
  title?: string;
  message?: string;
  magnitude: number | null;
  place: string;
  distance_from_cdo_km: number | null;
  reported_intensity?: string | null;
  cdo_intensity?: string | null;
  other_locality_intensity?: string | null;
  classification: string;
  impact_label?: string;
  source?: string;
  event_occurred_at?: string;
  evaluated_at?: string;
  alert_detected_at?: string | null;
  alert_expires_at?: string | null;
  alert_active?: boolean | null;
  alert_display_active?: boolean | null;
  acknowledged?: boolean | null;
}

interface AdminDataState {
  incidents: Incident[];
  responders: Responder[];
  users: LiveUser[];
  logs: IncidentLog[];
  notifications: LiveNotification[];
  earthquakeAlerts: EarthquakeAlertRecord[];
  activeEarthquakeAlerts: EarthquakeAlertRecord[];
  latestActiveEarthquakeAlert: EarthquakeAlertRecord | null;
  isEarthquakeAlertModalOpen: boolean;
  radius_km: number | null;
  blind_zone_km: number | null;
  magnitude_monitoring_radii: MagnitudeMonitoringBand[];
  loading: boolean;
  error: string | null;
  updateIncidentStatus: (id: string | number, status: string) => Promise<void>;
  updateIncident: (id: string | number, updates: any) => Promise<void>;
  updateStatus: (id: string | number, status: string) => Promise<void>;
  deleteNotification: (id: string | number) => Promise<boolean>;
  clearAllNotifications: () => Promise<boolean>;
  markNotificationAsRead: (id: string | number) => Promise<void>;
  dismissEarthquakeAlert: (eventId: string) => void;
  acknowledgeEarthquakeAlert: (eventId: string) => Promise<boolean>;
  stopEarthquakeAlertAudio: () => void;
  refetch: () => Promise<void>;
}

const API_BASE_URL =
  (import.meta as any).env?.VITE_API_BASE_URL?.replace(/\/+$/, '') || '/api/auth';
const EARTHQUAKE_ALERT_DISMISSED_EVENT = 'safe:earthquake-alert-dismissed';
const NOTIFICATION_DELETED_EVENT = 'safe:notification-deleted';
const NOTIFICATIONS_CLEARED_EVENT = 'safe:notifications-cleared';
const CURRENT_MONITORING_EVENT_WINDOW_MS = 5 * 60 * 1000;
const MONITORED_EARTHQUAKE_CLASSIFICATIONS = new Set([
  'earthquake_alert',
  'advisory',
  'monitoring',
]);

export function formatAdminImpactLabel(classification?: string | null): string {
  const normalized = String(classification ?? '').trim().toLowerCase();

  if (normalized === 'earthquake_alert' || normalized === 'advisory') {
    return 'Potential impact';
  }

  return 'Monitoring information';
}

function getEventKey(
  record: Pick<EarthquakeAlertRecord, 'external_event_id' | 'id'> | null | undefined
): string {
  if (!record) return '';

  return String(record.external_event_id || record.id || '').trim();
}

function getEventTimeMs(record: EarthquakeAlertRecord): number {
  const candidate = record.event_occurred_at || record.alert_detected_at || record.evaluated_at;

  if (!candidate) return 0;

  const parsed = Date.parse(String(candidate));

  return Number.isFinite(parsed) ? parsed : 0;
}

export function getAlertExpiresAtMs(
  record: EarthquakeAlertRecord | null | undefined
): number | null {
  if (!record || !record.alert_expires_at) return null;

  const parsed = Date.parse(String(record.alert_expires_at));

  return Number.isFinite(parsed) ? parsed : null;
}

export function isEarthquakeAlertActive(
  record: EarthquakeAlertRecord | null | undefined,
  nowMs: number = Date.now(),
  dismissedIds: Set<string> = new Set()
): boolean {
  if (!record) return false;

  const classification = String(record.classification ?? '').trim().toLowerCase();

  if (!MONITORED_EARTHQUAKE_CLASSIFICATIONS.has(classification)) {
    return false;
  }

  if (record.acknowledged) return false;

  const eventKey = getEventKey(record);

  if (eventKey && dismissedIds.has(eventKey)) return false;

  if (classification !== 'earthquake_alert') {
    const eventTimeMs = getEventTimeMs(record);
    const eventAgeMs = nowMs - eventTimeMs;

    return (
      eventTimeMs > 0 &&
      eventAgeMs >= 0 &&
      eventAgeMs <= CURRENT_MONITORING_EVENT_WINDOW_MS
    );
  }

  if (record.alert_display_active === true) return true;

  if (record.alert_active === false) return false;

  const expiresAtMs = getAlertExpiresAtMs(record);

  if (expiresAtMs === null) return false;

  return nowMs < expiresAtMs;
}

const isAdminAudienceNotification = (row: any): boolean => {
  if (!row || typeof row !== 'object') return false;

  const audience = String(row.audience ?? '').trim().toLowerCase();

  if (!audience) return true;

  return audience === 'admin';
};

const isEarthquakeAlertPayload = (row: any): boolean => {
  if (!row || typeof row !== 'object') return false;

  const classVal = String(row.classification ?? '').trim().toLowerCase();
  const notifTypeVal = String(row.notification_type ?? row.type ?? '').trim().toLowerCase();

  return classVal === 'earthquake_alert' || notifTypeVal === 'earthquake_alert';
};

const isEarthquakeMonitoringPayload = (row: any): boolean => {
  if (!row || typeof row !== 'object') return false;

  const classification = String(row.classification ?? '').trim().toLowerCase();

  return MONITORED_EARTHQUAKE_CLASSIFICATIONS.has(classification) ||
    isEarthquakeAlertPayload(row);
};

export const normalizeEarthquakeAlert = (row: any): EarthquakeAlertRecord | null => {
  if (!row || typeof row !== 'object') return null;

  if (!isEarthquakeMonitoringPayload(row)) return null;

  const rowClassification = String(row.classification ?? '').trim().toLowerCase();
  const classification = MONITORED_EARTHQUAKE_CLASSIFICATIONS.has(rowClassification)
    ? rowClassification
    : 'earthquake_alert';

  const eventId = String(
    row.external_event_id || row.earthquake_event_id || row.event_id || row.id || ''
  ).trim();

  if (!eventId) return null;

  const parsedMag =
    typeof row.magnitude === 'number'
      ? row.magnitude
      : row.magnitude != null && row.magnitude !== ''
      ? Number(row.magnitude)
      : null;

  const parsedDist =
    typeof row.distance_from_cdo_km === 'number'
      ? row.distance_from_cdo_km
      : row.distance_from_cdo_km != null && row.distance_from_cdo_km !== ''
      ? Number(row.distance_from_cdo_km)
      : null;

  const cdoIntensity = row.cdo_intensity ?? null;

  const otherIntensity =
    row.other_locality_intensity ?? (!cdoIntensity ? row.reported_intensity ?? null : null);

  return {
    id: eventId,
    external_event_id: eventId,
    title:
      row.title ||
      `Earthquake ${classification === 'earthquake_alert' ? 'Alert' : 'Update'}: ${
        parsedMag != null ? `M${parsedMag.toFixed(1)}` : 'Event'
      } — ${
        row.place || 'Unknown Location'
      }`,
    message: row.message || row.description || '',
    magnitude: Number.isFinite(parsedMag as number) ? parsedMag : null,
    place: String(row.place || 'Unknown Location'),
    distance_from_cdo_km: Number.isFinite(parsedDist as number) ? parsedDist : null,
    reported_intensity: cdoIntensity ?? row.reported_intensity ?? null,
    cdo_intensity: cdoIntensity,
    other_locality_intensity: otherIntensity,
    classification,
    impact_label: formatAdminImpactLabel(classification),
    source: String(row.source || 'PHIVOLCS'),
    event_occurred_at: row.event_occurred_at || row.sent_at || row.created_at,
    evaluated_at: row.evaluated_at || row.created_at,
    alert_detected_at: row.alert_detected_at ?? null,
    alert_expires_at: row.alert_expires_at ?? null,
    alert_active: typeof row.alert_active === 'boolean' ? row.alert_active : null,
    alert_display_active:
      typeof row.alert_display_active === 'boolean' ? row.alert_display_active : null,
    acknowledged: Boolean(row.acknowledged),
  };
};

function mergeEarthquakeAlerts(
  existingAlerts: EarthquakeAlertRecord[],
  incomingRows: any[]
): EarthquakeAlertRecord[] {
  const eqMap = new Map<string, EarthquakeAlertRecord>();

  for (const item of existingAlerts) {
    const normalizedExisting = normalizeEarthquakeAlert(item);

    if (!normalizedExisting) continue;

    eqMap.set(normalizedExisting.external_event_id, normalizedExisting);
  }

  for (const raw of incomingRows) {
    const normalized = normalizeEarthquakeAlert(raw);

    if (!normalized) continue;

    const prev = eqMap.get(normalized.external_event_id);

    eqMap.set(normalized.external_event_id, {
      ...prev,
      ...normalized,
      title: normalized.title || prev?.title,
      message: normalized.message || prev?.message || '',
      magnitude: normalized.magnitude ?? prev?.magnitude ?? null,
      place: normalized.place || prev?.place || 'Unknown Location',
      distance_from_cdo_km:
        normalized.distance_from_cdo_km ?? prev?.distance_from_cdo_km ?? null,
      cdo_intensity: normalized.cdo_intensity ?? prev?.cdo_intensity ?? null,
      other_locality_intensity:
        normalized.other_locality_intensity ?? prev?.other_locality_intensity ?? null,
      reported_intensity:
        normalized.reported_intensity ?? prev?.reported_intensity ?? null,
      event_occurred_at:
        normalized.event_occurred_at ?? prev?.event_occurred_at,
      alert_detected_at:
        normalized.alert_detected_at ?? prev?.alert_detected_at ?? null,
      alert_expires_at:
        normalized.alert_expires_at ?? prev?.alert_expires_at ?? null,
      alert_active:
        typeof normalized.alert_active === 'boolean'
          ? normalized.alert_active
          : prev?.alert_active ?? true,
      alert_display_active:
        typeof normalized.alert_display_active === 'boolean'
          ? normalized.alert_display_active
          : prev?.alert_display_active ?? null,
      acknowledged: Boolean(normalized.acknowledged || prev?.acknowledged),
    });
  }

  return Array.from(eqMap.values()).sort(
    (a, b) => getEventTimeMs(b) - getEventTimeMs(a)
  );
}

export function useAdminData(): AdminDataState {
  const [data, setData] = useState<{
    incidents: Incident[];
    responders: Responder[];
    users: LiveUser[];
    logs: IncidentLog[];
    notifications: LiveNotification[];
    earthquakeAlerts: EarthquakeAlertRecord[];
    radius_km: number | null;
    blind_zone_km: number | null;
    magnitude_monitoring_radii: MagnitudeMonitoringBand[];
    loading: boolean;
    error: string | null;
  }>({
    incidents: [],
    responders: [],
    users: [],
    logs: [],
    notifications: [],
    earthquakeAlerts: [],
    radius_km: null,
    blind_zone_km: null,
    magnitude_monitoring_radii: [],
    loading: true,
    error: null,
  });

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [dismissedQuakeIds, setDismissedQuakeIds] = useState<Set<string>>(() => new Set());
  const dismissedQuakeIdsRef = useRef<Set<string>>(dismissedQuakeIds);

  dismissedQuakeIdsRef.current = dismissedQuakeIds;

  const audioElementRef = useRef<HTMLAudioElement | null>(null);
  const playedAlertIdsRef = useRef<Set<string>>(new Set());

  const stopEarthquakeAlertAudio = useCallback(() => {
    try {
      const audio = audioElementRef.current;

      if (audio) {
        audio.pause();
        audio.currentTime = 0;
      }
    } catch {
      // Ignore audio pause errors
    }
  }, []);

  const playAdminAlertSound = useCallback((alertId?: string) => {
    try {
      stopEarthquakeAlertAudio();

      if (!audioElementRef.current) {
        audioElementRef.current = new Audio(
          'https://assets.mixkit.co/active_storage/sfx/2869/2869-preview.mp3'
        );
      }

      const audio = audioElementRef.current;
      audio.currentTime = 0;

      void audio.play().catch(() => {
        // Ignore browser autoplay restrictions
      });

      if (alertId) {
        playedAlertIdsRef.current.add(alertId);
      }
    } catch {
      // Ignore audio errors
    }
  }, [stopEarthquakeAlertAudio]);

  useEffect(() => {
    const hasPendingAlert = data.earthquakeAlerts.some((eq) =>
      isEarthquakeAlertActive(eq, Date.now(), dismissedQuakeIds)
    );

    setNowMs(Date.now());

    if (!hasPendingAlert) return;

    const tickInterval = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);

    return () => clearInterval(tickInterval);
  }, [data.earthquakeAlerts, dismissedQuakeIds]);

  const activeEarthquakeAlerts = useMemo(() => {
    return data.earthquakeAlerts.filter((eq) =>
      isEarthquakeAlertActive(eq, nowMs, dismissedQuakeIds)
    );
  }, [data.earthquakeAlerts, nowMs, dismissedQuakeIds]);

  const latestActiveEarthquakeAlert =
    activeEarthquakeAlerts.length > 0 ? activeEarthquakeAlerts[0] : null;

  const isEarthquakeAlertModalOpen = Boolean(latestActiveEarthquakeAlert);

  useEffect(() => {
    if (!latestActiveEarthquakeAlert) {
      stopEarthquakeAlertAudio();
      return;
    }

    return () => {
      stopEarthquakeAlertAudio();
    };
  }, [latestActiveEarthquakeAlert, stopEarthquakeAlertAudio]);

  const dismissEarthquakeAlert = useCallback((eventId: string) => {
    const cleanId = String(eventId || '').trim();

    if (!cleanId) return;

    setDismissedQuakeIds((prev) => {
      if (prev.has(cleanId)) return prev;

      const next = new Set(prev);
      next.add(cleanId);
      dismissedQuakeIdsRef.current = next;

      return next;
    });

    window.dispatchEvent(
      new CustomEvent(EARTHQUAKE_ALERT_DISMISSED_EVENT, {
        detail: { eventId: cleanId },
      })
    );
  }, []);

  useEffect(() => {
    const handleDismissedEarthquakeAlert = (event: Event) => {
      const detail = (event as CustomEvent<{ eventId?: string }>).detail;
      const cleanId = String(detail?.eventId || '').trim();

      if (!cleanId) return;

      setDismissedQuakeIds((prev) => {
        if (prev.has(cleanId)) return prev;

        const next = new Set(prev);
        next.add(cleanId);
        dismissedQuakeIdsRef.current = next;
        return next;
      });
    };

    window.addEventListener(
      EARTHQUAKE_ALERT_DISMISSED_EVENT,
      handleDismissedEarthquakeAlert
    );

    return () => {
      window.removeEventListener(
        EARTHQUAKE_ALERT_DISMISSED_EVENT,
        handleDismissedEarthquakeAlert
      );
    };
  }, []);

  const acknowledgeEarthquakeAlert = useCallback(
    async (eventId: string): Promise<boolean> => {
      const cleanId = String(eventId || '').trim();

      if (!cleanId) return false;

      stopEarthquakeAlertAudio();

      setDismissedQuakeIds((prev) => {
        const next = new Set(prev);
        next.add(cleanId);
        dismissedQuakeIdsRef.current = next;

        return next;
      });

      setData((current) => ({
        ...current,
        earthquakeAlerts: current.earthquakeAlerts.map((eq) =>
          getEventKey(eq) === cleanId
            ? { ...eq, acknowledged: true, alert_active: false, alert_display_active: false }
            : eq
        ),
      }));

      try {
        const token =
          localStorage.getItem('access_token') ||
          localStorage.getItem('clinic_staff_access_token') ||
          '';

        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
        };

        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }

        const res = await trackedFetch(
          `${API_BASE_URL}/earthquakes/${encodeURIComponent(cleanId)}/acknowledge/`,
          {
            method: 'POST',
            headers,
          }
        );

        return res.ok;
      } catch {
        return false;
      }
    },
    [stopEarthquakeAlertAudio]
  );

  // When notifications were last deleted here. A reload that started before that can still
  // contain them, so its notification list is ignored.
  const lastNotificationRemovalRef = useRef(0);

  const loadData = useCallback(async (signal?: AbortSignal) => {
    const startedAt = Date.now();
    try {
      const overview: SupabaseOverview = await fetchAdminOverview(signal);
      const processedIncidents = mapIncidents(overview);
      const processedNotifs = mapNotifications(overview).filter(isAdminAudienceNotification);

      const monitoringRows = Array.isArray(overview.earthquake_monitoring)
        ? overview.earthquake_monitoring
        : [];

      setData((current) => {
        // The database list is complete: one that is missing from it was deleted elsewhere.
        const mergedNotifications =
          startedAt <= lastNotificationRemovalRef.current ? current.notifications : processedNotifs;

        const alertCandidateRows = [
          ...monitoringRows,
          ...mergedNotifications.filter(isEarthquakeAlertPayload),
        ];

        const mergedEarthquakeAlerts = mergeEarthquakeAlerts(
          current.earthquakeAlerts,
          alertCandidateRows
        );

        const nextRadii = Array.isArray((overview as any).magnitude_monitoring_radii)
          ? (overview as any).magnitude_monitoring_radii
          : current.magnitude_monitoring_radii;

        const nextRadiusKm =
          typeof (overview as any).radius_km === 'number'
            ? (overview as any).radius_km
            : current.radius_km;

        const nextBlindZoneKm =
          typeof (overview as any).blind_zone_km === 'number'
            ? (overview as any).blind_zone_km
            : current.blind_zone_km;

        return {
          incidents: processedIncidents,
          responders: mapResponders(overview),
          users: mapUsers(overview),
          logs: mapLogs(overview),
          notifications: mergedNotifications,
          earthquakeAlerts: mergedEarthquakeAlerts,
          radius_km: nextRadiusKm,
          blind_zone_km: nextBlindZoneKm,
          magnitude_monitoring_radii: nextRadii,
          earthquakeMonitoringMetadata:
            (overview as any).earthquake_monitoring_metadata ?? {},
          loading: false,
          error: null,
        };
      });

      setNowMs(Date.now());
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;

      setData((current) => ({
        ...current,
        loading: false,
        error: friendlyError(error, 'Unable to load dashboard data.'),
      }));
    }
  }, []);

  const updateIncidentStatus = useCallback(async (id: string | number, status: string) => {
    try {
      if (!supabase) throw new Error('Supabase client not initialized');

      const { error: updateError } = await supabase
        .from('incidents')
        .update({ status })
        .eq('id', id);

      if (updateError) {
        const { error: altError } = await supabase
          .from('incident')
          .update({ status })
          .eq('incident_id', id);

        if (altError) throw altError;
      }

      await loadData();
    } catch (err) {
      console.error('Failed to update incident status in Supabase:', err);
    }
  }, [loadData]);

  const updateIncident = useCallback(async (id: string | number, updates: any) => {
    try {
      if (!supabase) throw new Error('Supabase client not initialized');

      const { error: updateError } = await supabase
        .from('incidents')
        .update(updates)
        .eq('id', id);

      if (updateError) throw updateError;

      await loadData();
    } catch (err) {
      console.error('Failed to update incident details:', err);
    }
  }, [loadData]);

  const deleteNotification = useCallback(async (id: string | number): Promise<boolean> => {
    try {
      if (!supabase) throw new Error('Supabase client not initialized');

      const { data: deletedRows, error } = await supabase
        .from('notification')
        .delete()
        .eq('notification_id', id)
        .eq('audience', 'admin')
        .select();

      if (error) throw error;

      // Nothing deleted: fine if it was already gone, a failure if it is still there.
      if (!deletedRows || deletedRows.length === 0) {
        const remaining = await fetchSupabaseTable(
          `notification?select=notification_id&audience=eq.admin&notification_id=eq.${encodeURIComponent(String(id))}`
        );
        if (remaining.length > 0) throw new Error('Deletion blocked by Supabase RLS policies.');
      }
      lastNotificationRemovalRef.current = Date.now();

      setData((current) => ({
        ...current,
        notifications: current.notifications.filter(
          (n: any) => String(n.notification_id || n.id) !== String(id)
        ),
        earthquakeAlerts: current.earthquakeAlerts.filter((eq) => eq.id !== String(id)),
      }));
      window.dispatchEvent(
        new CustomEvent(NOTIFICATION_DELETED_EVENT, { detail: { id: String(id) } })
      );

      return true;
    } catch (err) {
      console.error('Failed to delete notification:', err);
      return false;
    }
  }, []);

  const clearAllNotifications = useCallback(async (): Promise<boolean> => {
    try {
      if (!supabase) throw new Error('Supabase client not initialized');

      const { data: deletedRows, error } = await supabase
        .from('notification')
        .delete()
        .gt('notification_id', 0)
        .eq('audience', 'admin')
        .select();

      if (error) throw error;

      // Nothing deleted: fine if the list was already empty, a failure if rows are still there.
      if (!deletedRows || deletedRows.length === 0) {
        const remaining = await fetchSupabaseTable(
          'notification?select=notification_id&audience=eq.admin&limit=1'
        );
        if (remaining.length > 0) throw new Error('Clear all blocked by Supabase RLS policies.');
      }
      lastNotificationRemovalRef.current = Date.now();

      setData((current) => ({
        ...current,
        notifications: [],
        earthquakeAlerts: [],
      }));
      window.dispatchEvent(new Event(NOTIFICATIONS_CLEARED_EVENT));

      return true;
    } catch (err) {
      console.error('Failed to clear all notifications:', err);
      return false;
    }
  }, []);

  const markNotificationAsRead = useCallback(async (id: string | number) => {
    try {
      await apiMarkNotificationAsRead(id);

      setData((current) => ({
        ...current,
        notifications: current.notifications.map((n: any) =>
          String(n.notification_id || n.id) === String(id)
            ? { ...n, unread: false, is_read: true, status: 'read' }
            : n
        ),
      }));
    } catch (err) {
      console.error('Failed to mark notification as read:', err);
    }
  }, []);

  useEffect(() => {
    const handleNotificationDeleted = (event: Event) => {
      const { id } = (event as CustomEvent<{ id?: string }>).detail ?? {};
      if (id === undefined) return;

      lastNotificationRemovalRef.current = Date.now();
      setData((current) => ({
        ...current,
        notifications: current.notifications.filter(
          (notification: any) =>
            String(notification.notification_id || notification.id) !== id
        ),
        earthquakeAlerts: current.earthquakeAlerts.filter((alert) => alert.id !== id),
      }));
    };
    const handleNotificationsCleared = () => {
      lastNotificationRemovalRef.current = Date.now();
      setData((current) => ({
        ...current,
        notifications: [],
        earthquakeAlerts: [],
      }));
    };

    window.addEventListener(NOTIFICATION_DELETED_EVENT, handleNotificationDeleted);
    window.addEventListener(NOTIFICATIONS_CLEARED_EVENT, handleNotificationsCleared);
    return () => {
      window.removeEventListener(NOTIFICATION_DELETED_EVENT, handleNotificationDeleted);
      window.removeEventListener(NOTIFICATIONS_CLEARED_EVENT, handleNotificationsCleared);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    window.addEventListener('pointerdown', unlockReportSound);
    window.addEventListener('keydown', unlockReportSound);
    let currentChannel: any = null;
    let refreshInProgress = false;

    void Promise.resolve().then(() => {
      if (active) return loadData(controller.signal);
      return undefined;
    });

    // Realtime remains the primary update mechanism; polling is a fallback.
    const refreshInterval = window.setInterval(async () => {
      if (
        !active ||
        document.visibilityState !== 'visible' ||
        refreshInProgress
      ) {
        return;
      }

      refreshInProgress = true;

      try {
        await loadData();
      } finally {
        refreshInProgress = false;
      }
    }, 30000);

    // Fast check for new reports: every 3 s ask Supabase only for the newest incident id
    // (a tiny request) and reload everything only when a newer one exists, so new reports
    // appear within about 3 s even if Realtime misses them.
    let newestIncidentId: number | null = null;
    let checkingNewest = false;
    const newIncidentCheck = window.setInterval(async () => {
      if (!active || checkingNewest || refreshInProgress) return;
      checkingNewest = true;
      try {
        const rows = await fetchSupabaseTable(
          'incident?select=incident_id&order=incident_id.desc&limit=1'
        );
        const latest = Number(rows[0]?.incident_id);
        if (Number.isFinite(latest)) {
          if (newestIncidentId !== null && latest > newestIncidentId) {
            playReportSound(latest);
            refreshInProgress = true;
            try {
              await loadData();
            } finally {
              refreshInProgress = false;
            }
          }
          newestIncidentId = latest;
        }
      } catch {
        // The 30 s reload above still runs.
      } finally {
        checkingNewest = false;
      }
    }, 3000);

    try {
      if (supabase) {
        const client = supabase;
        const channelName = `admin-global-realtime-${Math.random().toString(36).substring(2, 9)}`;

        currentChannel = client
          .channel(channelName)
          .on(
            'postgres_changes',
            { event: 'INSERT', schema: 'public', table: 'notification' },
            async (payload: any) => {
              if (!active) return;

              const newRow = payload?.new;

              if (!isAdminAudienceNotification(newRow)) {
                return;
              }

              // Sound and popup first; the full data reload follows without holding them up.
              if (isEarthquakeAlertPayload(newRow)) {
                const normalizedAlert = normalizeEarthquakeAlert(newRow);

                if (normalizedAlert) {
                  setNowMs(Date.now());

                  setData((current) => ({
                    ...current,
                    earthquakeAlerts: mergeEarthquakeAlerts(
                      current.earthquakeAlerts,
                      [normalizedAlert]
                    ),
                  }));

                  if (
                    isEarthquakeAlertActive(
                      normalizedAlert,
                      Date.now(),
                      dismissedQuakeIdsRef.current
                    ) &&
                    !playedAlertIdsRef.current.has(normalizedAlert.external_event_id)
                  ) {
                    playAdminAlertSound(normalizedAlert.external_event_id);
                  }
                }

                window.dispatchEvent(
                  new CustomEvent('safe:new-earthquake-alert', {
                    detail: newRow,
                  })
                );
              } else if (
                newRow?.incident_id != null &&
                String(newRow.notification_type ?? '').toLowerCase() === 'incident_report'
              ) {
                playReportSound(newRow.incident_id);
              } else {
                playAdminAlertSound();
              }

              window.dispatchEvent(
                new CustomEvent('safe:new-incident-alert', {
                  detail: newRow,
                })
              );

              void loadData();
            }
          )
          .on(
            'postgres_changes',
            { event: 'DELETE', schema: 'public', table: 'notification' },
            async () => {
              if (!active) return;

              await loadData();
            }
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'earthquake_monitoring' },
            async (payload: any) => {
              if (!active) return;

              const eqRow = payload?.new;

              if (isEarthquakeMonitoringPayload(eqRow)) {
                const normalizedAlert = normalizeEarthquakeAlert(eqRow);

                if (normalizedAlert) {
                  setNowMs(Date.now());

                  setData((current) => ({
                    ...current,
                    earthquakeAlerts: mergeEarthquakeAlerts(
                      current.earthquakeAlerts,
                      [normalizedAlert]
                    ),
                  }));

                  if (normalizedAlert.classification === 'earthquake_alert') {
                    if (
                      isEarthquakeAlertActive(
                        normalizedAlert,
                        Date.now(),
                        dismissedQuakeIdsRef.current
                      ) &&
                      !playedAlertIdsRef.current.has(normalizedAlert.external_event_id)
                    ) {
                      playAdminAlertSound(normalizedAlert.external_event_id);
                    } else if (
                      !isEarthquakeAlertActive(
                        normalizedAlert,
                        Date.now(),
                        dismissedQuakeIdsRef.current
                      )
                    ) {
                      stopEarthquakeAlertAudio();
                    }
                  }
                }

                window.dispatchEvent(
                  new CustomEvent('safe:new-earthquake-alert', {
                    detail: eqRow,
                  })
                );
              }
            }
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'responder' },
            async () => {
              if (!active) return;

              await loadData();
            }
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'incident' },
            async () => {
              if (!active) return;

              await loadData();
            }
          );

        currentChannel.subscribe((status: string, err: any) => {
          console.log(`🔌 Supabase Realtime Status [${channelName}]:`, status);

          if (err) {
            console.error('❌ Supabase Realtime Subscription Error:', err);
          }
        });
      }
    } catch (e) {
      console.warn('Could not set up realtime subscription', e);
    }

    return () => {
      active = false;
      window.removeEventListener('pointerdown', unlockReportSound);
      window.removeEventListener('keydown', unlockReportSound);
      window.clearInterval(refreshInterval);
      window.clearInterval(newIncidentCheck);
      controller.abort();
      stopEarthquakeAlertAudio();

      if (currentChannel && supabase) {
        try {
          void supabase.removeChannel(currentChannel);
        } catch {
          // Cleanup ignore
        }
      }
    };
  }, [loadData, playAdminAlertSound, stopEarthquakeAlertAudio]);

  return {
    ...data,
    activeEarthquakeAlerts,
    latestActiveEarthquakeAlert,
    isEarthquakeAlertModalOpen,
    updateIncidentStatus,
    updateIncident,
    updateStatus: updateIncidentStatus,
    deleteNotification,
    clearAllNotifications,
    markNotificationAsRead,
    dismissEarthquakeAlert,
    acknowledgeEarthquakeAlert,
    stopEarthquakeAlertAudio,
    refetch: loadData,
  };
}