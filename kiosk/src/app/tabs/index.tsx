import React, { useEffect, useState, useRef, useCallback } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  Modal,
  FlatList,
  TextInput,
  Alert,
  Linking,
  Platform,
  useWindowDimensions,
} from 'react-native';
import {
  ShieldAlert,
  HeartPulse,
  Wind,
  Droplets,
  Flame,
  Activity,
  Zap,
  Brain,
  Waves,
  AlertTriangle,
  Bell,
  X,
  ChevronDown,
  MapPin,
  FileText,
  Send,
  Navigation,
  ExternalLink,
} from 'lucide-react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useAudioPlayer } from 'expo-audio';
import type * as NotificationsModule from 'expo-notifications';
import * as Device from 'expo-device';
import Constants from 'expo-constants';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { useAuth } from '../../auth/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { ReporterSnapshotModal } from '../../components/ReporterSnapshotModal';
import { useIdleTimer } from '../../context/IdleTimerContext';
import {
  fetchIncidentTypes,
  fetchEarthquakesWithSession,
  isUnauthorizedError,
  type IncidentAttachmentInput,
  EarthquakeEvent,
  EarthquakeClassification,
} from '../../lib/api';
import {
  getEarthquakeEventKey,
  isAlertActive,
  mergeEarthquakeFeed,
  type EarthquakeAlertRecord,
} from '../../lib/earthquakeAlertExpiry';

// expo-notifications is loaded lazily: where its native code is missing (some
// Expo Go installs), a top-level import throws and takes the whole Home tab down.
// Without it the app still works; it just cannot receive push alerts.
const Notifications: typeof NotificationsModule | null = (() => {
  try {
    return require('expo-notifications') as typeof NotificationsModule;
  } catch (error) {
    console.warn('Push notifications unavailable in this build:', error);
    return null;
  }
})();

Notifications?.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

const EARTHQUAKE_POLL_INTERVAL_MS = (() => {
  const configured = Number(process.env.EXPO_PUBLIC_EARTHQUAKE_POLL_MS);
  return Number.isFinite(configured) && configured >= 1000 ? configured : 2_000;
})();

// The kiosk's EXPO_PUBLIC_API_URL is the backend origin (no /api/auth),
// matching src/lib/api.ts and the other kiosk screens.
const API_BASE_URL = `${
  process.env.EXPO_PUBLIC_API_URL?.trim().replace(/\/+$/, '') ?? ''
}/api/auth`;
const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL?.replace(/\/+$/, '');
const SUPABASE_ANON_KEY =
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ??
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

let mobileRealtimeClient: SupabaseClient | null = null;
// The signed-in Supabase token, read by Realtime on connect and on every heartbeat (~25 s).
// Without this callback the library replaced a token set with realtime.setAuth() by the
// public key at the first heartbeat, and row-level security then hid the rows.
let realtimeAccessToken: string | null = null;

function getMobileRealtimeClient(): SupabaseClient | null {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return null;
  if (!mobileRealtimeClient) {
    mobileRealtimeClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      accessToken: async () => realtimeAccessToken,
    });
  }
  return mobileRealtimeClient;
}

interface IncidentType {
  id: string;
  label: string;
}

type PendingSnapshotTarget =
  | { kind: 'emergency' }
  | { kind: 'detailed'; type: string; location: string; description: string }
  | null;


/** "Others" lets the reporter type their own incident type. */
const isOthersType = (label?: string | null) => (label || '').trim().toLowerCase() === 'others';

const commonIncidentsGrid = [
  { id: 'cardiac', title: 'Cardiac Arrest', icon: HeartPulse, label: 'Cardiac arrest' },
  { id: 'respiratory', title: 'Respiratory Distress', icon: Wind, label: 'Respiratory distress' },
  { id: 'bleeding', title: 'Severe Bleeding', icon: Droplets, label: 'Severe bleeding' },
  { id: 'fire', title: 'Fire', icon: Flame, label: 'Fire' },
  { id: 'seizure', title: 'Seizure', icon: Brain, label: 'Seizure' },
  { id: 'fainting', title: 'Fainting', icon: Activity, label: 'Fainting' },
  { id: 'earthquake', title: 'Earthquake', icon: Waves, label: 'Earthquake' },
  { id: 'electrical', title: 'Electrical Shock', icon: Zap, label: 'Electrical shock' },
  { id: 'assault', title: 'Physical Assault', icon: ShieldAlert, label: 'Physical assault' },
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

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

/**
 * Date and time the earthquake happened, in Philippine time (UTC+8, no daylight saving),
 * e.g. "December 5, 2026 • 2:13 PM PHT". Computed by hand so it does not depend on the
 * phone's time zone or Intl support.
 */
function formatEarthquakeDateTime(eq: EarthquakeEvent | null | undefined): string | null {
  if (!eq) return null;
  const ms = getEventTimestampMs(eq);
  if (!ms) return null;
  const pht = new Date(ms + 8 * 60 * 60 * 1000);
  const hours24 = pht.getUTCHours();
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  const minutes = String(pht.getUTCMinutes()).padStart(2, '0');
  const period = hours24 < 12 ? 'AM' : 'PM';
  return `${MONTH_NAMES[pht.getUTCMonth()]} ${pht.getUTCDate()}, ${pht.getUTCFullYear()} • ${hours12}:${minutes} ${period} PHT`;
}


function getEarthquakeEventId(eq: EarthquakeEvent | null | undefined): string {
  if (!eq) return '';
  return getEarthquakeEventKey(eq as EarthquakeAlertRecord);
}

function isEarthquakeAlertActive(
  eq: EarthquakeEvent | null | undefined,
  dismissedIds: string[]
): boolean {
  if (!eq) return false;

  const eventId = getEarthquakeEventId(eq);
  if (eventId && dismissedIds.includes(eventId)) return false;

  return isAlertActive(eq as EarthquakeEvent & EarthquakeAlertRecord);
}

function formatClassificationLabel(classification?: EarthquakeClassification): string {
  switch (classification) {
    case 'earthquake_alert':
    case 'advisory':
      return 'Potential impact';
    default:
      return 'Monitoring information';
  }
}

function formatIntensitySummary(eq: EarthquakeEvent | null | undefined): string | null {
  if (!eq) return null;
  const cdoIntensity = (eq as any).cdo_intensity;
  const otherIntensity =
    (eq as any).other_locality_intensity || (!cdoIntensity ? eq.reported_intensity : null);

  if (cdoIntensity && otherIntensity) {
    return `Verified CDO locality intensity: ${cdoIntensity} | PHIVOLCS-reported intensity for another locality: ${otherIntensity}`;
  }
  if (cdoIntensity) {
    return `Verified CDO locality intensity: ${cdoIntensity}`;
  }
  if (otherIntensity) {
    return `PHIVOLCS-reported intensity for another locality: ${otherIntensity}`;
  }
  return null;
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

  const occurredAt = row.event_occurred_at || row.created_at || new Date().toISOString();
  const cdoIntensity = row.cdo_intensity ?? null;
  const otherIntensity =
    row.other_locality_intensity ?? (!cdoIntensity ? row.reported_intensity ?? null : null);

  return {
    id: eventId,
    external_event_id: row.external_event_id || eventId,
    magnitude: Number.isFinite(parsedMag as number) ? parsedMag : null,
    place: String(row.place || row.location || 'Regional Seismic Zone'),
    time: occurredAt,
    event_occurred_at: occurredAt,
    url: row.url || 'https://www.phivolcs.dost.gov.ph/',
    depth_km: Number.isFinite(parsedDepth as number) ? parsedDepth : null,
    distance_from_cdo_km: Number.isFinite(parsedDist) ? parsedDist : 0,
    reported_intensity: cdoIntensity ?? row.reported_intensity ?? null,
    cdo_intensity: cdoIntensity,
    other_locality_intensity: otherIntensity,
    classification,
    source: String(row.source || 'PHIVOLCS'),
    alert_detected_at: row.alert_detected_at ?? null,
    alert_expires_at: row.alert_expires_at ?? null,
    alert_active: typeof row.alert_active === 'boolean' ? row.alert_active : undefined,
    alert_display_active:
      typeof row.alert_display_active === 'boolean' ? row.alert_display_active : undefined,
    acknowledged: Boolean(row.acknowledged),
  } as EarthquakeEvent;
}

export default function HomeScreen() {
  const { session, submitIncidentReport, updateSession, kioskDevice } = useAuth();
  const { isDark } = useTheme();

  // Layout: landscape tablets show the whole dashboard on one screen, and text
  // scales with the screen's short side (1.0 on phones, up to 1.6 on tablets).
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const isLandscape = windowWidth > windowHeight;
  const uiScale = Math.min(1.6, Math.max(1, Math.min(windowWidth, windowHeight) / 420));
  const fs = (size: number) => Math.round(size * uiScale);
  const [emergencyArea, setEmergencyArea] = useState({ width: 0, height: 0 });

  const [expoPushToken, setExpoPushToken] = useState<string | null>(null);
  const [realtimeSubscribed, setRealtimeSubscribed] = useState(false);

  const [earthquakes, setEarthquakes] = useState<EarthquakeEvent[]>([]);
  const [dismissedQuakeIds, setDismissedQuakeIds] = useState<string[]>([]);

  const player = useAudioPlayer(require('../../../assets/alert.mp3'));

  const [dropdownIncidents, setDropdownIncidents] = useState<IncidentType[]>([]);
  const [selectedIncident, setSelectedIncident] = useState<IncidentType | null>(null);
  const [dropdownModalVisible, setDropdownModalVisible] = useState(false);
  const [reportModalVisible, setReportModalVisible] = useState(false);

  const [confirmationModalVisible, setConfirmationModalVisible] = useState(false);
  const [submittedDetails, setSubmittedDetails] = useState<{
    type: string;
    location: string;
    description: string;
  } | null>(null);

  const kioskDefaultLocation = kioskDevice?.location || 'Building 9 1st Floor';
  const [locationInput, setLocationInput] = useState(kioskDefaultLocation);
  const [descriptionInput, setDescriptionInput] = useState('');
  const [otherTypeInput, setOtherTypeInput] = useState('');

  const [pendingSnapshotTarget, setPendingSnapshotTarget] = useState<PendingSnapshotTarget>(null);
  const [submitting, setSubmitting] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const KIOSK_DEFAULT_LOCATION = kioskDefaultLocation;

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  }, []);

  const stopAlertSiren = useCallback(() => {
    try {
      player.loop = false;
      player.pause();
      player.seekTo(0);
    } catch (err) {
      console.warn('Error stopping alert sound:', err);
    }
  }, [player]);

  const upsertRealtimeEarthquake = useCallback((rawRow: any) => {
    const normalized = normalizeRealtimeEarthquakeRow(rawRow);
    if (!normalized) return;

    const normalizedId = getEarthquakeEventId(normalized);
    setEarthquakes((previous) => {
      const previousAlert = previous.find(
        (event) =>
          getEarthquakeEventId(event) === normalizedId &&
          isAlertActive(event as EarthquakeAlertRecord)
      );
      const eventToStore =
        previousAlert &&
        !(normalized as EarthquakeAlertRecord).acknowledged &&
        normalized.classification !== 'earthquake_alert'
          ? previousAlert
          : normalized;
      const filtered = previous.filter(
        (ev) =>
          getEarthquakeEventId(ev) !== normalizedId &&
          ev.id !== normalized.id &&
          (ev as any).external_event_id !== normalized.id
      );
      return [eventToStore, ...filtered].sort(
        (a, b) => getEventTimestampMs(b) - getEventTimestampMs(a)
      );
    });
  }, []);

  useEffect(() => {
    if (!Notifications) return;
    let isMounted = true;

    const registerPushToken = async () => {
      try {
        if (Platform.OS === 'android') {
          // Custom sounds exist only in installed builds; if the channel cannot use the
          // sound (e.g. in Expo Go), create it with the default sound instead.
          const channelBase = {
            name: 'Emergency Alerts',
            importance: Notifications.AndroidImportance.MAX,
            vibrationPattern: [0, 250, 250, 250],
            lightColor: '#DC2626',
          };
          try {
            await Notifications.setNotificationChannelAsync('emergency-alerts', { ...channelBase, sound: 'alert.mp3' });
          } catch {
            try {
              await Notifications.setNotificationChannelAsync('emergency-alerts', channelBase);
            } catch (channelErr) {
              console.warn('Notification channel setup skipped:', channelErr);
            }
          }
        }

        if (!Device.isDevice) {
          return;
        }

        const { status: existingStatus } = await Notifications.getPermissionsAsync();
        let finalStatus = existingStatus;
        if (existingStatus !== 'granted') {
          const { status } = await Notifications.requestPermissionsAsync();
          finalStatus = status;
        }

        if (finalStatus !== 'granted') {
          return;
        }

        const projectId =
          Constants?.expoConfig?.extra?.eas?.projectId ??
          (Constants as any)?.easConfig?.projectId;

        if (!projectId || projectId === 'YOUR_EAS_PROJECT_ID') {
          return;
        }

        const tokenResponse = await Notifications.getExpoPushTokenAsync({ projectId });
        const token = tokenResponse?.data;
        if (!token || !isMounted) return;

        setExpoPushToken(token);

        if (session?.access) {
          try {
            await fetch(`${API_BASE_URL}/push-tokens/register/`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${session.access}`,
              },
              body: JSON.stringify({
                expo_push_token: token,
                platform: Platform.OS,
              }),
            });
          } catch {
            // Backend push token registration endpoint is optional if handled elsewhere
          }
        }
      } catch (pushErr) {
        console.warn('Expo push registration skipped or failed:', pushErr);
      }
    };

    void registerPushToken();

    const receivedSub = Notifications.addNotificationReceivedListener((notification) => {
      const data = notification?.request?.content?.data as Record<string, any> | undefined;
      if (
        data &&
        (data.classification === 'earthquake_alert' ||
          data.type === 'earthquake_alert' ||
          data.external_event_id ||
          data.earthquake_event_id)
      ) {
        upsertRealtimeEarthquake({
          ...data,
          id:
            data.external_event_id ||
            data.earthquake_event_id ||
            notification?.request?.identifier,
          classification: data.classification || 'earthquake_alert',
        });
      }
    });

    const responseSub = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response?.notification?.request?.content?.data as Record<string, any> | undefined;
      if (
        data &&
        (data.classification === 'earthquake_alert' ||
          data.type === 'earthquake_alert' ||
          data.external_event_id ||
          data.earthquake_event_id)
      ) {
        upsertRealtimeEarthquake({
          ...data,
          id:
            data.external_event_id ||
            data.earthquake_event_id ||
            response?.notification?.request?.identifier,
          classification: data.classification || 'earthquake_alert',
        });
      }
    });

    return () => {
      isMounted = false;
      receivedSub.remove();
      responseSub.remove();
    };
  }, [session?.access, upsertRealtimeEarthquake]);

  useEffect(() => {
    const rtClient = getMobileRealtimeClient();
    if (!rtClient) return;

    realtimeAccessToken = session?.supabase_access_token || null;
    void rtClient.realtime.setAuth();

    const channelId = `safe-user-quake-${Math.random().toString(36).slice(2, 9)}`;

    const quakeChannel = rtClient
      .channel(channelId)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'earthquake_monitoring',
        },
        (payload: any) => {
          if (payload?.eventType === 'DELETE') {
            const oldId = String(
              payload?.old?.external_event_id || payload?.old?.id || ''
            );
            if (oldId) {
              setEarthquakes((prev) =>
                prev.filter((event) => {
                  const matchesDeletedEvent =
                    getEarthquakeEventId(event) === oldId || String(event.id) === oldId;
                  return (
                    !matchesDeletedEvent ||
                    isAlertActive(event as EarthquakeAlertRecord)
                  );
                })
              );
            }
            return;
          }
          if (__DEV__) {
            // How long the row took to reach this device (shown in the Expo terminal).
            const savedAt = Date.parse(payload?.new?.evaluated_at || payload?.new?.event_occurred_at || '');
            console.log(
              `[Realtime] earthquake ${payload?.eventType} ${payload?.new?.external_event_id ?? ''}` +
                (Number.isFinite(savedAt) ? ` arrived ${((Date.now() - savedAt) / 1000).toFixed(1)} s after it was saved` : '')
            );
          }
          upsertRealtimeEarthquake(payload?.new);
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notification',
        },
        (payload: any) => {
          const row = payload?.new as Record<string, any> | undefined;
          if (
            row &&
            (String(row.type || '').toLowerCase() === 'earthquake_alert' ||
              String(row.classification || '').toLowerCase() === 'earthquake_alert' ||
              row.earthquake_event_id)
          ) {
            upsertRealtimeEarthquake({
              ...row,
              id: row.earthquake_event_id || row.external_event_id || row.id,
              classification: row.classification || 'earthquake_alert',
            });
          }
        }
      )
      .subscribe((status: string, err?: Error) => {
        if (__DEV__) console.log(`[Realtime] earthquake channel: ${status}`, err ?? '');
        setRealtimeSubscribed(status === 'SUBSCRIBED');
      });

    return () => {
      setRealtimeSubscribed(false);
      void rtClient.removeChannel(quakeChannel);
    };
  }, [session?.supabase_access_token, upsertRealtimeEarthquake]);

  useEffect(() => {
    const loadAllIncidentTypes = async () => {
      // If the list cannot be loaded, still offer "Others".
      const dbTypes = await fetchIncidentTypes().catch((err) => {
        console.warn('Failed to load incident types:', err);
        return [];
      });
      const commonNamesLower = new Set(commonIncidentsGrid.map((g) => g.label.toLowerCase()));
      const remainingTypes = (dbTypes || [])
        .filter((t: any) => !commonNamesLower.has(t.incident_name.toLowerCase()))
        .filter((t: any) => !isOthersType(t.incident_name))
        .map((t: any) => ({
          id: String(t.incident_types_id),
          label: t.incident_name,
        }));
      // "Others" is always last, so reporters can type an incident that is not listed.
      setDropdownIncidents([...remainingTypes, { id: 'others', label: 'Others' }]);
    };

    // On a slow connection a check can take longer than the interval: skip a tick
    // rather than stacking requests.
    let earthquakeFetchInFlight = false;
    const loadEarthquakeFeed = async () => {
      if (!session || earthquakeFetchInFlight) return;
      earthquakeFetchInFlight = true;
      try {
        const res = await fetchEarthquakesWithSession(session);
        const events = res.events || [];
        setEarthquakes((previous) =>
          mergeEarthquakeFeed(previous, events).sort(
            (a, b) => getEventTimestampMs(b) - getEventTimestampMs(a)
          )
        );

        if (
          res.session &&
          updateSession &&
          (res.session.access !== session.access ||
            res.session.refresh !== session.refresh ||
            res.session.supabase_access_token !== session.supabase_access_token)
        ) {
          await updateSession(res.session);
        }
      } catch (err) {
        if (isUnauthorizedError(err)) {
          // The account behind this sign-in was deleted or disabled: sign out.
          console.warn('Signed out: this kiosk account is no longer valid.', err);
          await updateSession(null);
        } else {
          console.error('Failed to load earthquake feed:', err);
        }
      } finally {
        earthquakeFetchInFlight = false;
      }
    };

    loadAllIncidentTypes();
    loadEarthquakeFeed();

    const earthquakeInterval = setInterval(loadEarthquakeFeed, EARTHQUAKE_POLL_INTERVAL_MS);

    return () => {
      clearInterval(earthquakeInterval);
    };
  }, [session, updateSession]);

  const activeEarthquakeAlerts = earthquakes.filter((eq) =>
    isEarthquakeAlertActive(eq, dismissedQuakeIds)
  );

  const latestAlert = activeEarthquakeAlerts.length > 0 ? activeEarthquakeAlerts[0] : null;

  // Kiosk idle timeout: after 10s without interaction the kiosk asks if someone is
  // still there, then returns to a clean dashboard (see IdleTimerContext).
  const { registerActivity, setDashboardDirty, setIdleBlocked, resetCount } = useIdleTimer();
  const dashboardDirty =
    dropdownModalVisible ||
    reportModalVisible ||
    confirmationModalVisible ||
    descriptionInput.trim().length > 0 ||
    otherTypeInput.trim().length > 0;

  useEffect(() => {
    setDashboardDirty(dashboardDirty);
  }, [dashboardDirty, setDashboardDirty]);

  useEffect(() => () => setDashboardDirty(false), [setDashboardDirty]);

  // Never interrupt a report that is being photographed or saved, or an active earthquake alert.
  useEffect(() => {
    setIdleBlocked('report-in-progress', submitting || Boolean(pendingSnapshotTarget));
  }, [submitting, pendingSnapshotTarget, setIdleBlocked]);

  useEffect(() => {
    setIdleBlocked('earthquake-alert', Boolean(latestAlert));
  }, [latestAlert, setIdleBlocked]);

  useEffect(
    () => () => {
      setIdleBlocked('report-in-progress', false);
      setIdleBlocked('earthquake-alert', false);
    },
    [setIdleBlocked],
  );

  const lastHandledResetRef = useRef(resetCount);
  useEffect(() => {
    if (resetCount === lastHandledResetRef.current) return;
    lastHandledResetRef.current = resetCount;
    setDropdownModalVisible(false);
    setReportModalVisible(false);
    setConfirmationModalVisible(false);
    setSelectedIncident(null);
    setDescriptionInput('');
    setOtherTypeInput('');
    setLocationInput(KIOSK_DEFAULT_LOCATION);
  }, [resetCount, KIOSK_DEFAULT_LOCATION]);
  const latestAlertId = getEarthquakeEventId(latestAlert);
  const reportUrl = (latestAlert as any)?.url || (latestAlert as any)?.detail_url || '';
  const intensitySummary = formatIntensitySummary(latestAlert);

  useEffect(() => {
    if (!latestAlertId || latestAlert?.acknowledged) {
      stopAlertSiren();
      return;
    }

    try {
      player.loop = true;
      player.seekTo(0);
      player.play();
    } catch (audioErr) {
      console.warn('Error playing alert sound:', audioErr);
    }

    return () => {
      stopAlertSiren();
    };
  }, [latestAlertId, latestAlert?.acknowledged, player, stopAlertSiren]);

  const dispatchReportTarget = async (
    target: Exclude<PendingSnapshotTarget, null>,
    attachment: IncidentAttachmentInput | null,
  ) => {
    if (submitting) return;
    setSubmitting(true);

    const payload =
      target.kind === 'emergency'
        ? {
            incident_type: 'Emergency',
            description: 'Immediate',
            location: KIOSK_DEFAULT_LOCATION,
            attachment,
          }
        : {
            incident_type: target.type,
            description: target.description,
            location: target.location,
            attachment,
          };

    try {
      await submitIncidentReport(payload);
      if (target.kind === 'detailed') {
        setReportModalVisible(false);
        setSelectedIncident(null);
      }
      showToast(
        target.kind === 'emergency'
          ? 'Emergency report saved. Contact emergency services or clinic staff directly.'
          : `${payload.incident_type} report saved. Contact emergency services or clinic staff directly.`,
      );
      setSubmittedDetails({
        type: payload.incident_type,
        location: payload.location,
        description: payload.description,
      });
      setConfirmationModalVisible(true);
    } catch (err) {
      if (target.kind === 'detailed') {
        setReportModalVisible(true);
      }
      Alert.alert(
        'Submission Error',
        err instanceof Error ? err.message : 'Failed to save incident report.',
      );
    } finally {
      setSubmitting(false);
      setPendingSnapshotTarget(null);
    }
  };

  const handleImmediateEmergencyReport = () => {
    if (submitting) return;
    setPendingSnapshotTarget({ kind: 'emergency' });
  };

  const openReportForm = (item: IncidentType) => {
    setSelectedIncident(item);
    setLocationInput(KIOSK_DEFAULT_LOCATION);
    setDescriptionInput('');
    setOtherTypeInput('');
    setDropdownModalVisible(false);
    setReportModalVisible(true);
  };

  const handleSubmitDetailedReport = () => {
    if (!selectedIncident || submitting) return;
    if (!locationInput.trim()) {
      Alert.alert('Required Field', 'Please enter a building or location number.');
      return;
    }
    const others = isOthersType(selectedIncident.label);
    if (others && !otherTypeInput.trim()) {
      Alert.alert('Required Field', 'Please type what kind of incident it is.');
      return;
    }
    if (!descriptionInput.trim()) {
      Alert.alert('Required Field', 'Please describe what happened before submitting the report.');
      return;
    }

    setReportModalVisible(false);
    setPendingSnapshotTarget({
      kind: 'detailed',
      // For "Others" the typed text is the incident type itself.
      type: others ? otherTypeInput.trim() : selectedIncident.label,
      location: locationInput.trim(),
      description: descriptionInput.trim(),
    });
  };

  // In landscape the emergency button fills the space left beside the incident grid.
  const emergencyButtonSize = isLandscape
    ? Math.max(140, Math.min(emergencyArea.width, emergencyArea.height) * 0.92)
    : Math.round(200 * Math.min(uiScale, 1.3));

  const incidentRows = [
    commonIncidentsGrid.slice(0, 3),
    commonIncidentsGrid.slice(3, 6),
    commonIncidentsGrid.slice(6, 9),
  ];

  return (
    <LinearGradient
      colors={['#F0F6FF', '#E0F2FE', '#BAE6FD']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={styles.gradientContainer}
    >
      <ScrollView
        contentContainerStyle={[styles.container, isLandscape && styles.containerLandscape]}
      >
        {toastMessage && (
          <View style={styles.toastContainer}>
            <Bell size={16} color="#000000" />
            <Text style={styles.toastText}>{toastMessage}</Text>
            <TouchableOpacity onPress={() => setToastMessage(null)}>
              <X size={16} color="#64748B" />
            </TouchableOpacity>
          </View>
        )}

        {/* Centered Modal Earthquake Warning Card */}
        <Modal
          visible={Boolean(latestAlert)}
          transparent={true}
          animationType="fade"
          onRequestClose={() => {}}
        >
          {latestAlert && (
            <View style={styles.centeredModalOverlay}>
              <View style={styles.quakeCenteredCard}>
                <View style={styles.quakeIconCircle}>
                  <AlertTriangle size={42} color="#EF4444" />
                </View>

                <Text style={styles.quakeClassificationBadge}>
                  {formatClassificationLabel(latestAlert.classification).toUpperCase()}
                </Text>

                <Text style={styles.quakeModalTitle}>POTENTIAL IMPACT ALERT</Text>

                <Text style={styles.quakeMagnitudeText}>
                  {latestAlert.magnitude !== null ? `Mag ${latestAlert.magnitude.toFixed(1)} — ` : ''}
                  {latestAlert.place}
                </Text>
                {formatEarthquakeDateTime(latestAlert) ? (
                  <Text style={styles.quakeDateTimeText}>
                    {`Occurred: ${formatEarthquakeDateTime(latestAlert)}`}
                  </Text>
                ) : null}
                <Text style={styles.quakeMetaText}>
                  {latestAlert.distance_from_cdo_km !== null ? `${latestAlert.distance_from_cdo_km} km from USTP CDO` : 'PHIVOLCS Bulletin'}
                  {' | Depth: '}
                  {latestAlert.depth_km !== null ? `${latestAlert.depth_km} km` : '—'}
                  {intensitySummary ? `\n${intensitySummary}` : ''}
                </Text>

                <View style={styles.quakeModalDivider} />

                <View style={styles.quakeInstructionsBox}>
                  <Text style={styles.quakeInstructionHeader}>DROP, COVER, AND HOLD ON</Text>
                  <Text style={styles.quakeInstructionBody}>
                    Drop to your hands and knees; take cover under sturdy furniture and protect your head and neck; hold on until the shaking stops.
                  </Text>
                </View>

                {reportUrl ? (
                  <TouchableOpacity
                    style={styles.quakeLinkBtn}
                    onPress={() => Linking.openURL(reportUrl)}
                  >
                    <Text style={styles.quakeLinkText}>View PHIVOLCS Report</Text>
                    <ExternalLink size={12} color="#60A5FA" />
                  </TouchableOpacity>
                ) : null}

                <View style={styles.quakeButtonRow}>
                  <TouchableOpacity
                    style={styles.quakeDismissActionBtn}
                    onPress={() => {
                      if (latestAlert) {
                        stopAlertSiren();
                        const targetId = getEarthquakeEventId(latestAlert);
                        if (targetId) {
                          setDismissedQuakeIds((prev) =>
                            prev.includes(targetId) ? prev : [...prev, targetId]
                          );
                        }
                      }
                    }}
                  >
                    <Text style={styles.quakeDismissText}>Dismiss</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          )}
        </Modal>

        {/* Dashboard: stacked in portrait; side by side and screen-filling in landscape */}
        <View style={[styles.dashboard, isLandscape && styles.dashboardLandscape]}>
          {/* Left: common incidents + full list */}
          <View style={isLandscape ? styles.incidentColumn : undefined}>
            <View style={styles.sectionHeaderRow}>
              <AlertTriangle size={fs(14)} color="#D97706" />
              <Text style={[styles.sectionTitle, { fontSize: fs(13) }]}>Common Incident</Text>
            </View>

            {/* 3x3 Grid */}
            <View style={[styles.gridContainer, isLandscape && styles.gridContainerLandscape]}>
              {incidentRows.map((row, rowIndex) => (
                <View key={rowIndex} style={[styles.gridRow, isLandscape && styles.gridRowLandscape]}>
                  {row.map((item) => {
                    const IconComponent = item.icon;
                    const targetObj = { id: item.id, label: item.label };
                    const isSelected = selectedIncident?.label === item.label;

                    return (
                      <TouchableOpacity
                        key={item.id}
                        style={[
                          styles.gridCard,
                          isLandscape && styles.gridCardLandscape,
                          isSelected && styles.gridCardSelected,
                        ]}
                        onPress={() => openReportForm(targetObj)}
                      >
                        <View
                          style={[
                            styles.gridIconBox,
                            { width: fs(28), height: fs(28), borderRadius: fs(8) },
                          ]}
                        >
                          <IconComponent size={fs(18)} color="#0284C7" />
                        </View>
                        <Text style={[styles.gridCardText, { fontSize: fs(11) }]} numberOfLines={2}>
                          {item.title}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              ))}
            </View>

            {/* List of Incidents Dropdown Button */}
            <TouchableOpacity
              style={[styles.dropdownButton, isLandscape && styles.dropdownButtonLandscape]}
              onPress={() => setDropdownModalVisible(true)}
            >
              <Text style={[styles.dropdownButtonText, { fontSize: fs(13) }]} numberOfLines={1}>
                List of Incidents
              </Text>
              <ChevronDown size={fs(18)} color="#64748B" />
            </TouchableOpacity>
          </View>

          {/* Right (landscape) / bottom (portrait): warning + big red emergency button */}
          <View style={isLandscape ? styles.emergencyColumn : styles.emergencyButtonWrapper}>
            <View style={styles.emergencyNoticeBox}>
              <Text style={[styles.emergencyNoticeTitle, { fontSize: fs(11) }]}>Reporter Photo Warning</Text>
              <Text style={[styles.emergencyNoticeText, { fontSize: fs(11), lineHeight: fs(16) }]}>
                Emergency Report takes a front camera photo after a 3s countdown. It won’t alert responders, so contact clinic staff directly. If the photo fails, your report submits right away.
              </Text>
            </View>
            <View
              style={isLandscape ? styles.emergencyArea : undefined}
              onLayout={
                isLandscape
                  ? (event) => {
                      const { width, height } = event.nativeEvent.layout;
                      setEmergencyArea((current) =>
                        Math.abs(current.width - width) < 1 && Math.abs(current.height - height) < 1
                          ? current
                          : { width, height },
                      );
                    }
                  : undefined
              }
            >
              <TouchableOpacity
                style={[
                  styles.emergencyButton,
                  {
                    width: emergencyButtonSize,
                    height: emergencyButtonSize,
                    borderRadius: emergencyButtonSize / 2,
                  },
                  submitting && styles.buttonDisabled,
                ]}
                activeOpacity={0.85}
                disabled={submitting}
                onPress={handleImmediateEmergencyReport}
              >
                <ShieldAlert
                  size={Math.round(emergencyButtonSize * 0.18)}
                  color="#ffffff"
                  style={{ marginBottom: 4 }}
                />
                <Text
                  style={[
                    styles.emergencyButtonText,
                    { fontSize: Math.max(16, Math.round(emergencyButtonSize * 0.08)) },
                  ]}
                >
                  {submitting ? 'SAVING...' : 'Emergency Report'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>

        {/* Modal 1: Dropdown Selection List */}
        <Modal
          visible={dropdownModalVisible}
          animationType="slide"
          transparent={true}
          onRequestClose={() => setDropdownModalVisible(false)}
        >
          <View style={styles.modalOverlay} onTouchStart={registerActivity}>
            <View style={styles.modalContent}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>List of Incidents</Text>
                <TouchableOpacity onPress={() => setDropdownModalVisible(false)}>
                  <X size={20} color="#000000" />
                </TouchableOpacity>
              </View>
              <View style={styles.modalWarningBanner}>
                <Text style={styles.modalWarningText}>
                  A photo of the reporter will be captured via the front camera after a 3-second countdown before saving any selected incident. Reports do not notify responders.
                </Text>
              </View>
              <FlatList
                data={dropdownIncidents}
                keyExtractor={(item) => item.id}
                renderItem={({ item }) => (
                  <TouchableOpacity
                    style={styles.modalItem}
                    onPress={() => openReportForm(item)}
                  >
                    <Text style={styles.modalItemTitle}>{item.label}</Text>
                  </TouchableOpacity>
                )}
              />
            </View>
          </View>
        </Modal>

        {/* Modal 2: Report Details Form */}
        <Modal
          visible={reportModalVisible}
          animationType="fade"
          transparent={true}
          onRequestClose={() => setReportModalVisible(false)}
        >
          <View style={styles.modalOverlay} onTouchStart={registerActivity}>
            <View style={styles.formModalContent}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>
                  Report: {selectedIncident?.label}
                </Text>
                <TouchableOpacity onPress={() => setReportModalVisible(false)}>
                  <X size={20} color="#000000" />
                </TouchableOpacity>
              </View>

              <View style={styles.modalWarningBanner}>
                <Text style={styles.modalWarningText}>
                  Submitting will open the front camera with a 3-second countdown to take a photo of the reporter before attaching it. This does not notify responders.
                </Text>
              </View>

              <View style={styles.inputGroup}>
                <View style={styles.inputLabelRow}>
                  <MapPin size={14} color="#0284C7" />
                  <Text style={styles.inputLabel}>Building / Location (set for this kiosk)</Text>
                </View>
                <TextInput
                  disableFullscreenUI
                  style={styles.textInput}
                  value={locationInput}
                  editable={false}
                  placeholder="e.g. Building 9 1st Floor"
                  placeholderTextColor="#94A3B8"
                />
              </View>

              {isOthersType(selectedIncident?.label) && (
                <View style={styles.inputGroup}>
                  <View style={styles.inputLabelRow}>
                    <AlertTriangle size={14} color="#0284C7" />
                    <Text style={styles.inputLabel}>What kind of incident? *</Text>
                  </View>
                  <TextInput
                    disableFullscreenUI
                    style={styles.textInput}
                    value={otherTypeInput}
                    onChangeText={(text) => {
                      registerActivity();
                      setOtherTypeInput(text);
                    }}
                    placeholder="e.g. Gas smell in the canteen"
                    placeholderTextColor="#94A3B8"
                    maxLength={80}
                  />
                </View>
              )}

              <View style={styles.inputGroup}>
                <View style={styles.inputLabelRow}>
                  <FileText size={14} color="#0284C7" />
                  <Text style={styles.inputLabel}>Description of Situation *</Text>
                </View>
                <TextInput
                  disableFullscreenUI
                  style={[styles.textInput, styles.textArea]}
                  value={descriptionInput}
                  onChangeText={(text) => {
                    registerActivity();
                    setDescriptionInput(text);
                  }}
                  placeholder="Describe what happened or condition..."
                  placeholderTextColor="#94A3B8"
                  multiline
                  numberOfLines={4}
                  textAlignVertical="top"
                />
              </View>

              <TouchableOpacity
                style={[styles.submitReportButton, submitting && styles.buttonDisabled]}
                onPress={handleSubmitDetailedReport}
                disabled={submitting}
              >
                <Send size={16} color="#ffffff" />
                <Text style={styles.submitReportButtonText}>
                  {submitting ? 'Saving...' : 'Submit Incident Report'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>

        {/* Modal 3: Confirmation Card */}
        <Modal
          visible={confirmationModalVisible}
          animationType="fade"
          transparent={true}
          onRequestClose={() => setConfirmationModalVisible(false)}
        >
          <View style={styles.modalOverlay} onTouchStart={registerActivity}>
            <View style={styles.refCard}>
              <View style={styles.refIconCircle}>
                <AlertTriangle size={36} color="#ef4444" />
              </View>

              <Text style={styles.refTitle}>Report Saved</Text>
              <Text style={styles.refSubtitle}>
                Your report was saved for staff review. This app does not contact responders—please contact emergency services or clinic staff directly.
              </Text>

              <View style={styles.refDivider} />

              {submittedDetails && (
                <View style={styles.refDetailsContainer}>
                  <View style={styles.refRow}>
                    <View style={styles.refIconBox}>
                      <MapPin size={16} color="#2563eb" />
                    </View>
                    <View style={styles.refTextGroup}>
                      <Text style={styles.refLabelText}>Type</Text>
                      <Text style={styles.refValueText} numberOfLines={1}>{submittedDetails.type}</Text>
                    </View>
                  </View>

                  <View style={styles.refRow}>
                    <View style={styles.refIconBox}>
                      <Navigation size={15} color="#2563eb" />
                    </View>
                    <View style={styles.refTextGroup}>
                      <Text style={styles.refLabelText}>Location</Text>
                      <Text style={styles.refValueText} numberOfLines={1}>{submittedDetails.location}</Text>
                    </View>
                  </View>

                  <View style={styles.refRow}>
                    <View style={styles.refIconBox}>
                      <FileText size={15} color="#2563eb" />
                    </View>
                    <View style={styles.refTextGroup}>
                      <Text style={styles.refLabelText}>Description</Text>
                      <Text style={styles.refValueText} numberOfLines={1}>{submittedDetails.description}</Text>
                    </View>
                  </View>

                  <View style={styles.refRow}>
                    <View style={styles.refIconBox}>
                      <Bell size={15} color="#2563eb" />
                    </View>
                    <View style={styles.refTextGroup}>
                      <Text style={styles.refLabelText}>Status</Text>
                      <View style={styles.statusBadge}>
                        <View style={styles.statusDot} />
                        <Text style={styles.statusBadgeText}>Saved (No Alert Sent)</Text>
                      </View>
                    </View>
                  </View>
                </View>
              )}

              <TouchableOpacity
                style={styles.refButton}
                onPress={() => setConfirmationModalVisible(false)}
              >
                <Text style={styles.refButtonText}>OK</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>

        <ReporterSnapshotModal
          visible={Boolean(pendingSnapshotTarget)}
          isEmergency={pendingSnapshotTarget?.kind === 'emergency'}
          onCancel={() => {
            const target = pendingSnapshotTarget;
            setPendingSnapshotTarget(null);
            if (target?.kind === 'detailed') {
              setReportModalVisible(true);
            }
          }}
          onConfirmPhoto={(captured) => {
            if (!pendingSnapshotTarget) return;
            const target = pendingSnapshotTarget;
            setPendingSnapshotTarget(null);
            void dispatchReportTarget(target, captured);
          }}
          onSkipPhotoForEmergency={() => {
            if (!pendingSnapshotTarget) return;
            const target = pendingSnapshotTarget;
            setPendingSnapshotTarget(null);
            void dispatchReportTarget(target, null);
          }}
        />
      </ScrollView>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  gradientContainer: { flex: 1 },
  container: { flexGrow: 1, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 40 },
  containerLandscape: { paddingTop: 12, paddingBottom: 12, paddingHorizontal: 16 },
  dashboard: { flexGrow: 1 },
  dashboardLandscape: { flex: 1, flexDirection: 'row', gap: 16 },
  incidentColumn: { flex: 3, minHeight: 0 },
  emergencyColumn: { flex: 2, gap: 10, minHeight: 0 },
  emergencyArea: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 0 },
  toastContainer: {
    position: 'absolute', top: 10, left: 20, right: 20, zIndex: 99,
    borderRadius: 14, borderWidth: 1, borderColor: '#BAE6FD',
    flexDirection: 'row', alignItems: 'center', paddingVertical: 12, paddingHorizontal: 16,
    gap: 10, backgroundColor: '#FFFFFF', shadowColor: '#000', shadowOpacity: 0.1, shadowRadius: 6, elevation: 4
  },
  toastText: { fontSize: 13, fontWeight: '600', flex: 1, color: '#000000' },

  centeredModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  quakeCenteredCard: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: '#1E293B',
    borderRadius: 28,
    padding: 24,
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#EF4444',
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 20,
    elevation: 20,
  },
  quakeIconCircle: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: '#FEF2F2',
    borderWidth: 2,
    borderColor: '#FCA5A5',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  quakeClassificationBadge: {
    fontSize: 10,
    fontWeight: '800',
    color: '#FBBF24',
    backgroundColor: 'rgba(127, 29, 29, 0.75)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    letterSpacing: 0.8,
    marginBottom: 6,
  },
  quakeModalTitle: {
    fontSize: 22,
    fontWeight: '900',
    color: '#EF4444',
    textAlign: 'center',
    letterSpacing: 0.5,
    marginBottom: 8,
  },
  quakeMagnitudeText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
    textAlign: 'center',
    marginBottom: 4,
  },
  quakeDateTimeText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#FCA5A5',
    textAlign: 'center',
    marginTop: 4,
    marginBottom: 2,
  },
  quakeMetaText: {
    fontSize: 12,
    fontWeight: '500',
    color: '#94A3B8',
    textAlign: 'center',
    marginBottom: 16,
  },
  quakeModalDivider: {
    width: '100%',
    height: 1,
    backgroundColor: '#334155',
    marginBottom: 16,
  },
  quakeInstructionsBox: {
    width: '100%',
    backgroundColor: '#0F172A',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#334155',
    marginBottom: 16,
  },
  quakeInstructionHeader: {
    fontSize: 12,
    fontWeight: '800',
    color: '#F87171',
    textAlign: 'center',
    marginBottom: 6,
    letterSpacing: 0.5,
  },
  quakeInstructionBody: {
    fontSize: 12,
    fontWeight: '500',
    color: '#CBD5E1',
    textAlign: 'center',
    lineHeight: 18,
  },
  quakeLinkBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 20,
  },
  quakeLinkText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#60A5FA',
    textDecorationLine: 'underline',
  },
  quakeButtonRow: {
    width: '100%',
  },
  quakeDismissActionBtn: {
    width: '100%',
    minHeight: 46,
    borderRadius: 23,
    backgroundColor: '#DC2626',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#DC2626',
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 4,
  },
  quakeDismissText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 0.5,
  },


  sectionHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginBottom: 12 },
  sectionTitle: { fontSize: 13, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5, color: '#000000' },

  gridContainer: { gap: 8, marginBottom: 16 },
  gridContainerLandscape: { flex: 1, marginBottom: 10 },
  gridRow: { flexDirection: 'row', gap: 8 },
  gridRowLandscape: { flex: 1 },
  gridCard: {
    flex: 1, borderWidth: 1, borderColor: '#BAE6FD', borderRadius: 12,
    paddingVertical: 12, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center',
    minHeight: 78, backgroundColor: '#FFFFFF',
    shadowColor: '#BAE6FD', shadowOpacity: 0.15, shadowRadius: 3, elevation: 1
  },
  gridCardLandscape: { minHeight: 0 },
  gridCardSelected: { backgroundColor: '#E0F2FE', borderColor: '#0284C7' },
  gridIconBox: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center', marginBottom: 6, backgroundColor: '#F0F6FF' },
  gridCardText: { fontSize: 11, fontWeight: '600', textAlign: 'center', color: '#000000' },

  dropdownButtonLandscape: { marginBottom: 0 },
  dropdownButton: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    borderWidth: 1, borderColor: '#BAE6FD', borderRadius: 12, paddingVertical: 14, paddingHorizontal: 16,
    marginBottom: 16, backgroundColor: '#FFFFFF',
    shadowColor: '#BAE6FD', shadowOpacity: 0.15, shadowRadius: 3, elevation: 1
  },
  dropdownButtonText: { fontSize: 13, fontWeight: '600', color: '#000000' },

  emergencyButtonWrapper: { alignItems: 'center', justifyContent: 'center', marginVertical: 10, gap: 10 },
  emergencyNoticeBox: {
    width: '100%',
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FCA5A5',
    borderRadius: 14,
    padding: 12,
    gap: 3,
  },
  emergencyNoticeTitle: { fontSize: 11, fontWeight: '800', color: '#991B1B', textTransform: 'uppercase', letterSpacing: 0.5 },
  emergencyNoticeText: { fontSize: 11, lineHeight: 16, color: '#7F1D1D', fontWeight: '500' },
  emergencyButton: {
    width: 200, height: 200, borderRadius: 100, backgroundColor: '#dc2626',
    borderWidth: 6, borderColor: '#fca5a560', alignItems: 'center', justifyContent: 'center',
    shadowColor: '#ef4444', shadowOffset: { width: 0, height: 8 }, shadowOpacity: 0.5, shadowRadius: 16, elevation: 12
  },
  emergencyButtonText: { color: '#ffffff', fontSize: 16, fontWeight: '900', textAlign: 'center', letterSpacing: 0.5, marginTop: 4 },
  buttonDisabled: { opacity: 0.6 },

  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', alignItems: 'center', padding: 20 },
  modalContent: { width: '100%', borderRadius: 20, padding: 20, maxHeight: '65%', backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#BAE6FD' },
  formModalContent: { width: '100%', borderRadius: 20, padding: 20, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#BAE6FD' },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  modalTitle: { fontSize: 16, fontWeight: 'bold', color: '#000000' },
  modalWarningBanner: {
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FCD34D',
    borderRadius: 12,
    padding: 10,
    marginBottom: 14,
  },
  modalWarningText: { fontSize: 11, lineHeight: 16, color: '#92400E', fontWeight: '600' },
  modalItem: { paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' },
  modalItemTitle: { fontSize: 14, fontWeight: '600', color: '#000000' },

  inputGroup: { marginBottom: 16 },
  inputLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 },
  inputLabel: { fontSize: 12, fontWeight: '600', color: '#000000' },
  textInput: { borderWidth: 1, borderColor: '#BAE6FD', backgroundColor: '#F8FAFC', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: '#000000' },
  textArea: { height: 90 },
  submitReportButton: { backgroundColor: '#0284C7', borderRadius: 12, paddingVertical: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 4 },
  submitReportButtonText: { color: '#ffffff', fontSize: 15, fontWeight: 'bold' },

  refCard: { width: '100%', maxWidth: 360, backgroundColor: '#ffffff', borderRadius: 32, padding: 24, alignItems: 'center', shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 20, elevation: 15 },
  refIconCircle: { width: 72, height: 72, borderRadius: 36, backgroundColor: '#fef2f2', borderWidth: 2, borderColor: '#fee2e2', alignItems: 'center', justifyContent: 'center', marginBottom: 16 },
  refTitle: { color: '#000000', fontSize: 22, fontWeight: '800', textAlign: 'center', marginBottom: 6 },
  refSubtitle: { color: '#475569', fontSize: 13, textAlign: 'center', lineHeight: 18, marginBottom: 16 },
  refDivider: { width: '100%', height: 1, backgroundColor: '#f1f5f9', marginBottom: 16 },
  refDetailsContainer: { width: '100%', gap: 14, marginBottom: 20 },
  refRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  refIconBox: { width: 34, height: 34, borderRadius: 10, backgroundColor: '#eff6ff', alignItems: 'center', justifyContent: 'center' },
  refTextGroup: { flex: 1 },
  refLabelText: { fontSize: 11, fontWeight: '600', color: '#64748b' },
  refValueText: { fontSize: 14, fontWeight: '700', color: '#000000' },
  statusBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  statusDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#ef4444' },
  statusBadgeText: { fontSize: 13, fontWeight: '800', color: '#dc2626' },
  refButton: { width: '100%', paddingVertical: 14, borderRadius: 16, backgroundColor: '#0284c7', alignItems: 'center' },
  refButtonText: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
});