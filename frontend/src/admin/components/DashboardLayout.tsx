import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Outlet, Link, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  AlertCircle,
  Users,
  UsersRound,
  ScrollText,
  Bell,
  Search,
  ShieldCheck,
  Clock,
  Calendar,
  CheckCheck,
  User,
  LogOut,
  X,
  Lock,
  Mail,
  Phone,
  Edit3,
  Save,
  ArrowLeft,
  Activity,
  MapPin,
  Monitor,
  Trash2,
} from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Avatar, AvatarFallback } from './ui/avatar';
import { Badge } from './ui/badge';
import { Card } from './ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import {
  getAlertExpiresAtMs,
  isEarthquakeAlertActive,
  type EarthquakeAlertRecord,
} from '../useAdminData';
import { fetchAdminProfile, updateAdminProfile, changeAdminPassword } from '../api';
import { AdminDataProvider, useSharedAdminData } from '../context/AdminDataContext';

const menuItems = [
  { icon: LayoutDashboard, label: 'Dashboard', path: '/' },
  { icon: AlertCircle, label: 'Active Incidents', path: '/active-incidents' },
  { icon: Users, label: 'Clinic Staff', path: '/responders' },
  { icon: ShieldCheck, label: 'Clinic Portal', path: '/clinic-portal-accounts' },
  { icon: Monitor, label: 'Kiosk Accounts', path: '/kiosk-accounts' },
  { icon: UsersRound, label: 'Users', path: '/users' },
  { icon: ScrollText, label: 'Incident Logs', path: '/incident-logs' },
  { icon: Bell, label: 'Notifications', path: '/notifications' },
];

interface DashboardLayoutProps {
  displayName: string;
  onLogout: () => void;
}

const triggerBrowserEarthquakeNotification = (alert: EarthquakeAlertRecord) => {
  try {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    const title =
      alert.title ||
      `Earthquake Alert: ${alert.magnitude != null ? `M${alert.magnitude.toFixed(1)}` : 'Alert'} — ${alert.place}`;
    const body =
      alert.message ||
      `${alert.place}${
        alert.distance_from_cdo_km != null ? ` (${alert.distance_from_cdo_km.toFixed(1)} km from USTP CDO)` : ''
      }`;

    if (Notification.permission === 'granted') {
      new Notification(title, { body, tag: `eq-alert-${alert.external_event_id}` });
    } else if (Notification.permission !== 'denied') {
      void Notification.requestPermission().then((perm) => {
        if (perm === 'granted') {
          new Notification(title, { body, tag: `eq-alert-${alert.external_event_id}` });
        }
      });
    }
  } catch {
    // Ignore browser notification errors in restricted contexts
  }
};

function DashboardLayoutContent({ displayName: initialDisplayName, onLogout }: DashboardLayoutProps) {
  const [isHovered, setIsHovered] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [isRinging, setIsRinging] = useState(false);
  const [isEarthquakeRinging, setIsEarthquakeRinging] = useState(false);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);

  // Selected earthquake event for inspecting history or active modal
  const [selectedEarthquakeModal, setSelectedEarthquakeModal] = useState<EarthquakeAlertRecord | null>(null);
  const [dismissedEarthquakeIds, setDismissedEarthquakeIds] = useState<Set<string>>(() => new Set());
  const seenEarthquakeModalIdsRef = useRef<Set<string>>(new Set());

  // Modal navigation view state: 'view' | 'edit-profile' | 'edit-password'
  const [modalView, setModalView] = useState<'view' | 'edit-profile' | 'edit-password'>('view');

  // Profile data state loaded from Django
  const [displayName, setDisplayName] = useState(initialDisplayName || 'admin');
  const [username, setUsername] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactNumber, setContactNumber] = useState('');

  // Password update state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [feedbackMessage, setFeedbackMessage] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  // Load real profile data when modal opens or component mounts
  useEffect(() => {
    const token = localStorage.getItem('access_token');
    if (token) {
      fetchAdminProfile(token)
        .then((data: any) => {
          setDisplayName(data.name || data.username || initialDisplayName);
          setUsername(data.username || '');
          setContactEmail(data.email || '');
          setContactNumber(data.phone_number || '');
        })
        .catch((err: any) => {
          console.warn('Could not load admin profile from backend:', err);
        });
    }
  }, [isProfileModalOpen, initialDisplayName]);

  // Safe location fallback in case router context is momentarily absent during hot reloads
  const location = useLocation();
  const navigate = useNavigate();
  const currentPath = location?.pathname || '/';

  // Header search filters whatever tab is open, as you type (kept in the URL as ?q=).
  const [headerSearch, setHeaderSearch] = useState('');
  const urlSearchTerm = new URLSearchParams(location?.search || '').get('q') || '';
  useEffect(() => {
    // Follow the URL (e.g. switching tabs) without eating a space being typed.
    setHeaderSearch((current) => (current.trim() === urlSearchTerm.trim() ? current : urlSearchTerm));
  }, [urlSearchTerm]);

  const applyHeaderSearch = (value: string) => {
    const params = new URLSearchParams(location?.search || '');
    const term = value.trim();
    if (term) params.set('q', term);
    else params.delete('q');
    const query = params.toString();
    navigate(`${currentPath}${query ? `?${query}` : ''}`, { replace: true });
  };

  const submitHeaderSearch = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    applyHeaderSearch(headerSearch);
  };

  const pageLabel = menuItems.find((item) => item.path === currentPath)?.label ?? 'this page';

  const initials = (displayName || 'Admin').slice(0, 2).toUpperCase();

  // Consume shared admin data instance from AdminDataProvider
  const {
    notifications: rawNotifications,
    earthquakeAlerts: rawEarthquakeAlerts,
    incidents,
    markNotificationAsRead,
    deleteNotification,
    dismissEarthquakeAlert: hookDismissEarthquakeAlert,
    acknowledgeEarthquakeAlert,
    stopEarthquakeAlertAudio,
  } = useSharedAdminData() as any;

  // Full history feed of earthquake alerts
  const earthquakeAlerts: EarthquakeAlertRecord[] = useMemo(() => {
    const list: EarthquakeAlertRecord[] = Array.isArray(rawEarthquakeAlerts) ? rawEarthquakeAlerts : [];
    const seen = new Set<string>();
    return list
      .filter((item) => {
        if (!item) return false;
        const key = String(item.external_event_id || item.id);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((item) => ({
        ...item,
        external_event_id: String(item.external_event_id || item.id),
      }));
  }, [rawEarthquakeAlerts]);

  // 1-second tick while any unacknowledged, undismissed alert has a future alert_expires_at
  const nowMs = now.getTime();

  useEffect(() => {
    const hasPendingExpiration = earthquakeAlerts.some((eq) => {
      if (String(eq.classification ?? '').trim().toLowerCase() !== 'earthquake_alert') {
        return false;
      }
      if (Boolean(eq.acknowledged) || eq.alert_active === false) return false;
      const key = String(eq.external_event_id || eq.id || '').trim();
      if (key && dismissedEarthquakeIds.has(key)) return false;
      const expiresAtMs = getAlertExpiresAtMs(eq);
      return expiresAtMs !== null && Date.now() < expiresAtMs;
    });

    const intervalMs = hasPendingExpiration ? 1000 : 60_000;
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(timer);
  }, [earthquakeAlerts, dismissedEarthquakeIds]);

  // Active alerts computed dynamically against nowMs and alert_expires_at
  const activeEarthquakeAlerts: EarthquakeAlertRecord[] = useMemo(() => {
    return earthquakeAlerts.filter((eq) =>
      isEarthquakeAlertActive(eq, nowMs, dismissedEarthquakeIds)
    );
  }, [earthquakeAlerts, nowMs, dismissedEarthquakeIds]);

  const latestActiveEarthquakeAlert: EarthquakeAlertRecord | null =
    activeEarthquakeAlerts.length > 0 ? activeEarthquakeAlerts[0] : null;

  const displayedEarthquakeModal: EarthquakeAlertRecord | null = useMemo(() => {
    if (latestActiveEarthquakeAlert) {
      return latestActiveEarthquakeAlert;
    }
    if (
      selectedEarthquakeModal &&
      isEarthquakeAlertActive(selectedEarthquakeModal, nowMs, dismissedEarthquakeIds)
    ) {
      return selectedEarthquakeModal;
    }
    return null;
  }, [
    latestActiveEarthquakeAlert,
    selectedEarthquakeModal,
    nowMs,
    dismissedEarthquakeIds,
  ]);

  // Clear stale modal selection and stop audio as soon as active alert expires, is dismissed, or is acknowledged
  useEffect(() => {
    if (!displayedEarthquakeModal) {
      setSelectedEarthquakeModal(null);
      setIsEarthquakeRinging(false);
      if (typeof stopEarthquakeAlertAudio === 'function') {
        stopEarthquakeAlertAudio();
      }
    }
  }, [displayedEarthquakeModal, stopEarthquakeAlertAudio]);

  const unreadEarthquakeCount = activeEarthquakeAlerts.length;

  // Local state to manage read/unread states instantly in the UI dropdown
  const [readMap, setReadMap] = useState<Record<string, boolean>>({});

  // Filter out notifications whose related incident status is resolved or completed
  const notifications = useMemo(() => {
    const rawList = rawNotifications || [];

    return rawList
      .filter((notification: any) => {
        const incidentId = notification.incident_id || notification.incidentId;
        if (incidentId && incidents) {
          const matchingIncident = incidents.find(
            (inc: any) => String(inc.id || inc.incident_id) === String(incidentId)
          );
          if (matchingIncident) {
            const incStatus = String(matchingIncident.status || '').trim().toLowerCase();
            if (['resolved', 'completed'].includes(incStatus)) {
              return false;
            }
          }
        }
        return true;
      })
      .map((n: Record<string, any>, index: number) => {
        const id = String(n.notification_id || n.id || index + 1);
        const isRead =
          readMap[id] ??
          (String(n.status || '').toLowerCase() === 'read' || Boolean(n.is_read || n.read));

        const isEarthquakeNotif =
          String(n.type || '').toLowerCase() === 'earthquake_alert' ||
          String(n.classification || '').toLowerCase() === 'earthquake_alert' ||
          Boolean(n.earthquake_event_id);

        const incidentId = n.incident_id || n.incidentId;
        const matchingIncident = incidents?.find(
          (inc: any) => String(inc.id || inc.incident_id) === String(incidentId)
        );

        const title =
          n.title ||
          matchingIncident?.type ||
          matchingIncident?.incident_types?.incident_name ||
          matchingIncident?.incident_name ||
          (isEarthquakeNotif ? 'Earthquake Alert' : 'Incident');

        if (isEarthquakeNotif) {
          const magText = n.magnitude != null ? `M${Number(n.magnitude).toFixed(1)} ` : '';
          const placeText = n.place || 'Regional Zone';
          const distText =
            n.distance_from_cdo_km != null
              ? ` (${Number(n.distance_from_cdo_km).toFixed(1)} km from USTP CDO)`
              : '';
          const message = n.message || `${magText}earthquake near ${placeText}${distText}`;
          const timeValue = n.sent_at || n.sentAt || n.created_at;
          const time = timeValue
            ? new Date(timeValue).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            : 'Recent';

          return {
            id,
            title,
            message,
            time,
            path: '/notifications',
            isRead,
            severity: 'critical',
          };
        }

        const rawReporter =
          matchingIncident?.reporterUsername ||
          matchingIncident?.reporter_username ||
          matchingIncident?.reporter_name ||
          matchingIncident?.reporterName ||
          matchingIncident?.username ||
          matchingIncident?.user?.username ||
          matchingIncident?.users?.username ||
          n.reporter_username ||
          n.username;

        const cleanReporter = typeof rawReporter === 'string' ? rawReporter.trim() : '';
        const lowerReporter = cleanReporter.toLowerCase();
        const isAnonymous =
          !cleanReporter ||
          lowerReporter === 'anonymous' ||
          lowerReporter === 'none' ||
          lowerReporter === 'admin' ||
          /^user\s*\d*$/i.test(lowerReporter);

        const reporterDisplay = isAnonymous ? 'Anonymous' : cleanReporter;

        const description =
          matchingIncident?.description || n.message || n.content || 'Emergency alert reported';
        const locationText = matchingIncident?.building || matchingIncident?.location;

        const message = locationText
          ? `${description} at ${locationText} — Submitted by ${reporterDisplay}`
          : `${description} — Submitted by ${reporterDisplay}`;

        const timeValue = n.sent_at || n.sentAt || n.created_at || matchingIncident?.reported_at;
        const time = timeValue
          ? new Date(timeValue).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          : 'Recent';

        const priority = (
          matchingIncident?.status === 'Active'
            ? 'critical'
            : n.priority || n.priority_level || 'urgent'
        ).toLowerCase();

        const notificationPath = incidentId
          ? `/active-incidents?incident=${incidentId}`
          : '/notifications';

        return {
          id,
          title,
          message,
          time,
          path: notificationPath,
          isRead,
          severity: priority,
        };
      });
  }, [rawNotifications, incidents, readMap]);

  const unreadCount = notifications.filter((n: { isRead: boolean }) => !n.isRead).length;

  const markAsRead = async (id: string) => {
    setReadMap((prev) => ({ ...prev, [id]: true }));
    try {
      if (typeof markNotificationAsRead === 'function') {
        await markNotificationAsRead(id);
      }
    } catch (err) {
      console.error('Failed to mark notification as read in Supabase:', err);
    }
  };

  const markAllAsRead = () => {
    const newMap: Record<string, boolean> = {};
    notifications.forEach((n: { id: string }) => {
      newMap[n.id] = true;
      if (typeof markNotificationAsRead === 'function') {
        void markNotificationAsRead(n.id);
      }
    });
    setReadMap(newMap);
  };

  const deleteHeaderNotification = async (id: string) => {
    const success = await deleteNotification(id);
    if (!success) {
      console.error('Failed to delete notification from the header dropdown.');
    }
  };

  const dismissEarthquakeAlert = (eventId: string) => {
    const cleanId = String(eventId || '').trim();
    if (typeof stopEarthquakeAlertAudio === 'function') {
      stopEarthquakeAlertAudio();
    }

    setIsEarthquakeRinging(false);
    setDismissedEarthquakeIds((prev) => {
      const next = new Set(prev);
      next.add(cleanId);
      return next;
    });
    if (typeof hookDismissEarthquakeAlert === 'function') {
      hookDismissEarthquakeAlert(cleanId);
    }
    if (
      selectedEarthquakeModal &&
      String(selectedEarthquakeModal.external_event_id || selectedEarthquakeModal.id) === cleanId
    ) {
      setSelectedEarthquakeModal(null);
    }
  };

  const handleAcknowledgeEarthquake = async (eq: EarthquakeAlertRecord) => {
    const eventId = String(eq.external_event_id || eq.id || '').trim();
    if (typeof stopEarthquakeAlertAudio === 'function') {
      stopEarthquakeAlertAudio();
    }
    setIsEarthquakeRinging(false);
    setDismissedEarthquakeIds((prev) => {
      const next = new Set(prev);
      next.add(eventId);
      return next;
    });
    if (
      selectedEarthquakeModal &&
      String(selectedEarthquakeModal.external_event_id || selectedEarthquakeModal.id) === eventId
    ) {
      setSelectedEarthquakeModal(null);
    }
    if (typeof acknowledgeEarthquakeAlert === 'function') {
      await acknowledgeEarthquakeAlert(eventId);
    }
  };

  const dismissAllEarthquakeAlerts = async () => {
    if (typeof stopEarthquakeAlertAudio === 'function') {
      stopEarthquakeAlertAudio();
    }
    setIsEarthquakeRinging(false);
    const nextDismissed = new Set(dismissedEarthquakeIds);
    for (const eq of activeEarthquakeAlerts) {
      const eqId = String(eq.external_event_id || eq.id || '').trim();
      if (eqId) {
        nextDismissed.add(eqId);
        if (typeof acknowledgeEarthquakeAlert === 'function') {
          await acknowledgeEarthquakeAlert(eqId);
        }
      }
    }
    setDismissedEarthquakeIds(nextDismissed);
    setSelectedEarthquakeModal(null);
  };

  // Handle saving profile changes through Django backend & Supabase sync
  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = localStorage.getItem('access_token');
    if (!token) {
      setFeedbackMessage('Authentication token missing. Please log in again.');
      return;
    }

    setIsSaving(true);
    setFeedbackMessage('');

    try {
      const result = await updateAdminProfile(token, {
        name: displayName,
        username: username,
        email: contactEmail,
        phone_number: contactNumber,
      });

      if (result.user) {
        setDisplayName(result.user.name || result.user.username);
        setUsername(result.user.username);
        setContactEmail(result.user.email);
        setContactNumber(result.user.phone_number);
      }

      if (result.supabase_synced === false) {
        setFeedbackMessage(
          `Profile updated in Django, but Supabase sync warning: ${result.sync_warning}`
        );
      } else {
        setFeedbackMessage('Profile details updated and synchronized successfully!');
      }

      setTimeout(() => {
        setFeedbackMessage('');
        setModalView('view');
      }, 1500);
    } catch (err: any) {
      setFeedbackMessage(err.message || 'Failed to update profile.');
    } finally {
      setIsSaving(false);
    }
  };

  // Handle updating password securely via backend
  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      setFeedbackMessage('New passwords do not match.');
      return;
    }

    const token = localStorage.getItem('access_token');
    if (!token) {
      setFeedbackMessage('Authentication token missing. Please log in again.');
      return;
    }

    setIsSaving(true);
    setFeedbackMessage('');

    try {
      await changeAdminPassword(token, {
        current_password: currentPassword,
        new_password: newPassword,
      });

      setFeedbackMessage('Password updated successfully!');
      setTimeout(() => {
        setFeedbackMessage('');
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        setModalView('view');
      }, 1500);
    } catch (err: any) {
      setFeedbackMessage(err.message || 'Failed to update password.');
    } finally {
      setIsSaving(false);
    }
  };

  // Listen for real-time alert events from useAdminData to animate bell ringing & open earthquake alert modal
  useEffect(() => {
    let ringTimer: ReturnType<typeof setTimeout> | undefined;
    let eqRingTimer: ReturnType<typeof setTimeout> | undefined;

    const handleNewAlert = () => {
      setIsRinging(true);
      if (ringTimer) clearTimeout(ringTimer);
      ringTimer = setTimeout(() => setIsRinging(false), 2500);
    };

    const handleNewEarthquakeAlert = (event: Event) => {
      const customEvent = event as CustomEvent<any>;
      const raw = customEvent?.detail;
      if (!raw) return;

      const eventId = String(
        raw.earthquake_event_id || raw.external_event_id || raw.id || ''
      ).trim();
      const parsedMag =
        typeof raw.magnitude === 'number'
          ? raw.magnitude
          : raw.magnitude != null && raw.magnitude !== ''
          ? Number(raw.magnitude)
          : null;
      const parsedDist =
        typeof raw.distance_from_cdo_km === 'number'
          ? raw.distance_from_cdo_km
          : raw.distance_from_cdo_km != null && raw.distance_from_cdo_km !== ''
          ? Number(raw.distance_from_cdo_km)
          : null;

      const normalized: EarthquakeAlertRecord = {
        id: String(raw.notification_id ?? raw.id ?? eventId ?? Date.now()),
        external_event_id: eventId || String(Date.now()),
        title:
          raw.title ||
          `Earthquake Alert: ${
            parsedMag != null && Number.isFinite(parsedMag) ? `M${parsedMag.toFixed(1)}` : 'Alert'
          } — ${raw.place || 'Unknown Location'}`,
        message: raw.message || '',
        magnitude: parsedMag != null && Number.isFinite(parsedMag) ? parsedMag : null,
        place: String(raw.place || 'Unknown Location'),
        distance_from_cdo_km:
          parsedDist != null && Number.isFinite(parsedDist) ? parsedDist : null,
        reported_intensity: raw.reported_intensity ?? null,
        classification: String(raw.classification || 'earthquake_alert'),
        source: String(raw.source || 'PHIVOLCS'),
        event_occurred_at: raw.event_occurred_at || raw.created_at,
        evaluated_at: raw.evaluated_at || raw.created_at,
        alert_detected_at: raw.alert_detected_at ?? null,
        alert_expires_at: raw.alert_expires_at ?? null,
        alert_active: typeof raw.alert_active === 'boolean' ? raw.alert_active : undefined,
        acknowledged: Boolean(raw.acknowledged),
      };

      if (!isEarthquakeAlertActive(normalized, Date.now(), dismissedEarthquakeIds)) {
        return;
      }

      setIsEarthquakeRinging(true);
      if (eqRingTimer) clearTimeout(eqRingTimer);
      eqRingTimer = setTimeout(() => setIsEarthquakeRinging(false), 3500);

      if (!seenEarthquakeModalIdsRef.current.has(normalized.external_event_id)) {
        seenEarthquakeModalIdsRef.current.add(normalized.external_event_id);
        setSelectedEarthquakeModal(normalized);
        triggerBrowserEarthquakeNotification(normalized);
      }
    };

    window.addEventListener('safe:new-incident-alert', handleNewAlert);
    window.addEventListener('safe:new-earthquake-alert', handleNewEarthquakeAlert);
    return () => {
      if (ringTimer) clearTimeout(ringTimer);
      if (eqRingTimer) clearTimeout(eqRingTimer);
      window.removeEventListener('safe:new-incident-alert', handleNewAlert);
      window.removeEventListener('safe:new-earthquake-alert', handleNewEarthquakeAlert);
    };
  }, [dismissedEarthquakeIds]);

  const currentDate = now.toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const currentTime = now.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#F0F6FF] via-[#E0F2FE] to-[#BAE6FD]">
      {/* Sidebar - Hover Collapsible */}
      <aside
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        className={`fixed left-0 top-0 z-40 h-screen transition-all duration-300 ease-in-out ${
          isHovered ? 'w-64' : 'w-32'
        } bg-gradient-to-r from-[#151130] via-[#1a153b] to-[#231e4d] border-r border-indigo-950/60 flex flex-col justify-between shadow-2xl shadow-slate-950/40 overflow-hidden`}
      >
        <div>
          <Link
            to="/"
            title="Go to Dashboard"
            className="flex flex-col items-center justify-center p-4 border-b border-indigo-950/50 text-center hover:bg-white/5 transition-colors cursor-pointer group"
          >
            <div className="w-24 h-24 flex items-center justify-center -mb-10 shrink-0">
              <img src="/safe-logo.png" alt="SAFE logo" className="w-full h-full object-contain" />
            </div>
            {isHovered && (
              <>
                <h1 className="font-extrabold text-white text-base tracking-wider mt-1 group-hover:text-indigo-200 transition-colors">
                  SAFE
                </h1>
                <p className="text-[10px] text-indigo-300 font-medium">Emergency Monitor</p>
              </>
            )}
          </Link>

          <nav className="max-h-[calc(100vh-200px)] overflow-y-auto p-2 space-y-1.5">
            {menuItems.map((item) => {
              const Icon = item.icon;
              const isActive = currentPath === item.path;

              return (
                <Link
                  key={item.path}
                  to={item.path}
                  title={!isHovered ? item.label : undefined}
                  className={`flex items-center ${
                    isHovered ? 'gap-3 px-3.5' : 'justify-center px-0'
                  } py-3 rounded-xl transition-all font-semibold outline-none ${
                    isActive
                      ? 'bg-white text-[#201b50] shadow-lg shadow-slate-950/50 ring-2 ring-indigo-300'
                      : 'bg-white/5 text-white/90 shadow-sm shadow-slate-950/20 hover:bg-white hover:text-[#201b50] hover:shadow-md'
                  }`}
                >
                  <Icon
                    className={`w-5 h-5 shrink-0 ${
                      isActive ? 'text-indigo-600' : 'text-indigo-300 group-hover:text-indigo-600'
                    }`}
                  />
                  <span
                    className={`text-sm font-semibold whitespace-nowrap transition-opacity duration-200 ${
                      isHovered ? 'opacity-100' : 'opacity-0 hidden'
                    }`}
                  >
                    {item.label}
                  </span>
                </Link>
              );
            })}
          </nav>
        </div>
        <div className="p-3 border-t border-indigo-950/50 bg-[#110d26]" />
      </aside>

      {/* Main Content */}
      <div className={`transition-all duration-300 ease-in-out ${isHovered ? 'ml-64' : 'ml-32'}`}>
        <header className="sticky top-0 z-30 bg-[#201b50] backdrop-blur-sm border-b border-indigo-950/40 shadow-xl shadow-slate-950/20">
          <div className="flex items-center justify-between px-6 py-4">
            <div className="flex items-center gap-4 flex-1">
              <form onSubmit={submitHeaderSearch} role="search" className="relative w-full max-w-md">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/70" />
                <Input
                  type="search"
                  value={headerSearch}
                  onChange={(event) => {
                    setHeaderSearch(event.target.value);
                    applyHeaderSearch(event.target.value);
                  }}
                  aria-label={`Search ${pageLabel}`}
                  placeholder={`Search ${pageLabel}...`}
                  className="pl-10 bg-white/10 border-white/20 text-white placeholder:text-white/70 focus:bg-white focus:text-slate-900 focus:placeholder:text-slate-400 focus:border-white transition-all rounded-xl"
                />
              </form>
            </div>

            <div className="flex items-center gap-3 sm:gap-4">
              <div className="hidden lg:flex items-center gap-4 text-sm text-white/90 font-medium">
                <div className="flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-indigo-300" />
                  <span>{currentDate}</span>
                </div>
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-indigo-300" />
                  <span>{currentTime}</span>
                </div>
              </div>

              {/* Earthquake Alerts Dropdown (History + Active Count) */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    title="Earthquake Alerts"
                    className="relative text-amber-200 hover:bg-white/10 hover:text-white focus:outline-none cursor-pointer rounded-xl px-2.5"
                  >
                    <Activity
                      className={`w-5 h-5 transition-transform ${
                        isEarthquakeRinging ? 'animate-bounce text-rose-300 scale-125' : ''
                      }`}
                    />
                    <span className="hidden xl:inline text-xs font-bold ml-1.5">EQ Alerts</span>
                    {unreadEarthquakeCount > 0 && (
                      <Badge className="absolute -top-1 -right-1 w-5 h-5 flex items-center justify-center p-0 bg-rose-600 text-white text-xs border-2 border-[#201b50] animate-pulse rounded-full">
                        {unreadEarthquakeCount}
                      </Badge>
                    )}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="w-80 sm:w-96 bg-white border-rose-100 text-slate-800 shadow-xl rounded-2xl"
                >
                  <DropdownMenuLabel className="flex justify-between items-center py-3 px-4 border-b border-slate-100">
                    <span className="font-bold text-sm text-slate-900 flex items-center gap-1.5">
                      <Activity className="w-4 h-4 text-rose-600" />
                      Earthquake Alerts
                    </span>
                    {unreadEarthquakeCount > 0 ? (
                      <button
                        type="button"
                        onClick={() => void dismissAllEarthquakeAlerts()}
                        className="flex items-center gap-1 text-xs text-rose-600 hover:underline cursor-pointer font-semibold"
                      >
                        <CheckCheck className="w-3.5 h-3.5" />
                        Acknowledge all
                      </button>
                    ) : (
                      <span className="text-xs text-slate-400">No active alerts</span>
                    )}
                  </DropdownMenuLabel>

                  <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                    {earthquakeAlerts.length > 0 ? (
                      earthquakeAlerts.map((eq) => {
                        const eqId = String(eq.external_event_id || eq.id);
                        const isActive = isEarthquakeAlertActive(eq, nowMs, dismissedEarthquakeIds);
                        const isAcknowledgedOrExpired = !isActive;
                        const magLabel =
                          eq.magnitude != null ? `M${Number(eq.magnitude).toFixed(1)}` : 'Alert';
                        const distLabel =
                          eq.distance_from_cdo_km != null
                            ? `${Number(eq.distance_from_cdo_km).toFixed(1)} km from USTP CDO`
                            : 'Regional zone';

                        return (
                          <div
                            key={eqId}
                            onClick={() => {
                              if (isActive) {
                                setSelectedEarthquakeModal(eq);
                              } else {
                                navigate('/notifications');
                              }
                            }}
                            className={`flex flex-col items-start gap-1 p-3.5 transition-colors cursor-pointer ${
                              isAcknowledgedOrExpired
                                ? 'opacity-65 bg-transparent hover:bg-slate-50 text-slate-500'
                                : 'bg-rose-50/60 hover:bg-rose-50 text-slate-800'
                            }`}
                          >
                            <div className="flex items-center justify-between w-full gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                {isActive && (
                                  <span className="w-2 h-2 rounded-full bg-rose-600 shrink-0 animate-ping" />
                                )}
                                <span className="text-xs font-extrabold text-slate-900 truncate">
                                  {eq.title || `Earthquake Alert: ${magLabel} — ${eq.place}`}
                                </span>
                              </div>
                              <Badge
                                className={
                                  isActive
                                    ? 'bg-rose-600 text-white text-[10px] shrink-0'
                                    : 'bg-slate-200 text-slate-700 text-[10px] shrink-0'
                                }
                              >
                                {isActive ? 'ACTIVE' : 'ARCHIVED'}
                              </Badge>
                            </div>
                            <p className="text-xs text-slate-600 line-clamp-2">
                              {eq.message || `${magLabel} near ${eq.place} (${distLabel})`}
                            </p>
                            <div className="flex items-center justify-between w-full pt-1 text-[11px] text-slate-400">
                              <span className="flex items-center gap-1">
                                <MapPin className="w-3 h-3" />
                                {distLabel}
                              </span>
                              {isActive && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    dismissEarthquakeAlert(eqId);
                                  }}
                                  className="text-rose-600 hover:underline font-semibold"
                                >
                                  Dismiss
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    ) : (
                      <div className="p-6 text-center text-xs text-slate-400">
                        No earthquake alerts recorded yet.
                      </div>
                    )}
                  </div>
                </DropdownMenuContent>
              </DropdownMenu>

              {/* Incident Notifications Dropdown */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    title="Notifications"
                    className="relative text-white hover:bg-white/10 hover:text-white focus:outline-none cursor-pointer rounded-xl"
                  >
                    <Bell className={`w-5 h-5 ${isRinging ? 'animate-bounce text-amber-300' : ''}`} />
                    {unreadCount > 0 && (
                      <Badge className="absolute -top-1 -right-1 w-5 h-5 flex items-center justify-center p-0 bg-red-500 text-white text-xs border-2 border-[#201b50] rounded-full">
                        {unreadCount}
                      </Badge>
                    )}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="w-80 sm:w-96 bg-white border-slate-100 text-slate-800 shadow-xl rounded-2xl"
                >
                  <DropdownMenuLabel className="flex justify-between items-center py-3 px-4 border-b border-slate-100">
                    <span className="font-bold text-sm text-slate-900">Notifications</span>
                    {unreadCount > 0 ? (
                      <button
                        type="button"
                        onClick={markAllAsRead}
                        className="flex items-center gap-1 text-xs text-indigo-600 hover:underline cursor-pointer font-semibold"
                      >
                        <CheckCheck className="w-3.5 h-3.5" />
                        Mark all as read
                      </button>
                    ) : (
                      <span className="text-xs text-slate-400">All caught up</span>
                    )}
                  </DropdownMenuLabel>

                  <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                    {notifications.length > 0 ? (
                      notifications.map((notif: any) => (
                        <div
                          key={notif.id}
                          onClick={() => {
                            void markAsRead(notif.id);
                            navigate(notif.path);
                          }}
                          className={`flex items-start justify-between gap-2 p-3.5 transition-colors cursor-pointer ${
                            notif.isRead
                              ? 'bg-white hover:bg-slate-50 text-slate-500'
                              : 'bg-indigo-50/50 hover:bg-indigo-50 text-slate-900'
                          }`}
                        >
                          <div className="space-y-1 min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              {!notif.isRead && (
                                <span className="w-2 h-2 rounded-full bg-indigo-600 shrink-0" />
                              )}
                              <span className="text-xs font-bold truncate">{notif.title}</span>
                            </div>
                            <p className="text-xs text-slate-600 line-clamp-2">{notif.message}</p>
                            <span className="text-[11px] text-slate-400 block">{notif.time}</span>
                          </div>
                          <button
                            type="button"
                            title="Delete notification"
                            onClick={(e) => {
                              e.stopPropagation();
                              void deleteHeaderNotification(notif.id);
                            }}
                            className="p-1 text-slate-400 hover:text-rose-600 rounded-lg transition-colors shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))
                    ) : (
                      <div className="p-6 text-center text-xs text-slate-400">
                        No active notifications.
                      </div>
                    )}
                  </div>
                </DropdownMenuContent>
              </DropdownMenu>

              {/* Profile Menu */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    className="flex items-center gap-2.5 text-white hover:bg-white/10 px-2.5 py-1.5 rounded-xl cursor-pointer"
                  >
                    <Avatar className="w-8 h-8 border border-indigo-300/50">
                      <AvatarFallback className="bg-indigo-600 text-white text-xs font-bold">
                        {initials}
                      </AvatarFallback>
                    </Avatar>
                    <span className="hidden sm:inline text-sm font-semibold">{displayName}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="w-52 bg-white border-slate-100 text-slate-800 shadow-xl rounded-xl"
                >
                  <DropdownMenuLabel className="text-xs text-slate-500">
                    Signed in as <span className="font-bold text-slate-800">{displayName}</span>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => {
                      setModalView('view');
                      setFeedbackMessage('');
                      setIsProfileModalOpen(true);
                    }}
                    className="cursor-pointer gap-2"
                  >
                    <User className="w-4 h-4 text-indigo-600" />
                    Profile & Security
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={onLogout}
                    className="cursor-pointer gap-2 text-rose-600 focus:text-rose-600"
                  >
                    <LogOut className="w-4 h-4" />
                    Log out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </header>

        {/* Page Content */}
        <main className="p-6">
          <Outlet />
        </main>
      </div>

      {/* Active Earthquake Modal */}
      {displayedEarthquakeModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <Card className="w-full max-w-lg bg-white border-rose-200 shadow-2xl rounded-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-600 flex items-center justify-center">
                  <Activity className="w-5 h-5 animate-pulse" />
                </div>
                <div>
                  <Badge className="bg-rose-600 text-white text-[10px] mb-1">EARTHQUAKE ALERT</Badge>
                  <h2 className="text-lg font-bold text-slate-900">
                    {displayedEarthquakeModal.title ||
                      `M${displayedEarthquakeModal.magnitude?.toFixed(1) ?? '—'} — ${
                        displayedEarthquakeModal.place
                      }`}
                  </h2>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  dismissEarthquakeAlert(
                    String(displayedEarthquakeModal.external_event_id || displayedEarthquakeModal.id)
                  )
                }
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-sm text-slate-700">
              {displayedEarthquakeModal.message ||
                `Seismic activity detected near ${displayedEarthquakeModal.place}.`}
            </p>

            <div className="grid grid-cols-2 gap-3 text-xs bg-slate-50 p-3.5 rounded-xl border border-slate-200/80">
              <div>
                <span className="text-slate-400 block">Magnitude</span>
                <span className="font-bold text-slate-800">
                  {displayedEarthquakeModal.magnitude != null
                    ? `M${displayedEarthquakeModal.magnitude.toFixed(1)}`
                    : '—'}
                </span>
              </div>
              <div>
                <span className="text-slate-400 block">Distance from USTP CDO</span>
                <span className="font-bold text-slate-800">
                  {displayedEarthquakeModal.distance_from_cdo_km != null
                    ? `${displayedEarthquakeModal.distance_from_cdo_km.toFixed(1)} km`
                    : '—'}
                </span>
              </div>
            </div>

            <div className="flex justify-end gap-2.5 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  dismissEarthquakeAlert(
                    String(displayedEarthquakeModal.external_event_id || displayedEarthquakeModal.id)
                  )
                }
              >
                Dismiss
              </Button>
              <Button
                type="button"
                className="bg-rose-600 hover:bg-rose-700 text-white"
                onClick={() => void handleAcknowledgeEarthquake(displayedEarthquakeModal)}
              >
                Acknowledge Alert
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* Admin Profile & Security Modal */}
      {isProfileModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => {
            setIsProfileModalOpen(false);
            setFeedbackMessage('');
          }}
        >
          <Card
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white border-slate-200 shadow-2xl rounded-2xl p-6 space-y-5 text-slate-900"
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-slate-100 pb-3.5">
              <div className="flex items-center gap-2.5">
                {modalView !== 'view' && (
                  <button
                    type="button"
                    aria-label="Back to profile"
                    onClick={() => {
                      setFeedbackMessage('');
                      setModalView('view');
                    }}
                    className="p-1.5 text-slate-600 hover:text-slate-950 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                )}
                <div>
                  <h3 className="font-bold text-base text-slate-950 leading-tight">
                    {modalView === 'view' && 'Admin Profile'}
                    {modalView === 'edit-profile' && 'Edit Profile'}
                    {modalView === 'edit-password' && 'Change Password'}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    {modalView === 'view' && 'Account details and security settings'}
                    {modalView === 'edit-profile' && 'Update your display name, handle, and contact info'}
                    {modalView === 'edit-password' && 'Choose a strong password for your admin account'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => {
                  setIsProfileModalOpen(false);
                  setFeedbackMessage('');
                }}
                className="p-1.5 text-slate-400 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Feedback Banner */}
            {feedbackMessage && (
              <div className="text-xs font-medium px-3.5 py-2.5 rounded-xl bg-indigo-50 text-indigo-800 border border-indigo-200">
                {feedbackMessage}
              </div>
            )}

            {/* Profile Overview */}
            {modalView === 'view' && (
              <div className="space-y-5">
                <div className="flex items-center gap-3.5 p-3.5 rounded-xl bg-slate-50 border border-slate-200/80">
                  <Avatar className="w-12 h-12 border-2 border-indigo-200 shrink-0">
                    <AvatarFallback className="bg-indigo-600 text-white text-sm font-bold">
                      {initials}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-sm text-slate-950 truncate">
                        {displayName}
                      </span>
                      <Badge className="bg-indigo-100 text-indigo-700 hover:bg-indigo-100 text-[10px] font-semibold px-2 py-0.5">
                        Admin
                      </Badge>
                    </div>
                    {username && (
                      <p className="text-xs text-slate-500 truncate mt-0.5">@{username}</p>
                    )}
                  </div>
                </div>

                <div className="space-y-2.5 text-sm">
                  <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl border border-slate-100 bg-white">
                    <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
                      <Mail className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <span className="text-[11px] text-slate-400 block">Email Address</span>
                      <span className="text-xs font-medium text-slate-900 truncate block">
                        {contactEmail || 'No email set'}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl border border-slate-100 bg-white">
                    <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
                      <Phone className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <span className="text-[11px] text-slate-400 block">Phone Number</span>
                      <span className="text-xs font-medium text-slate-900 truncate block">
                        {contactNumber || 'No phone number set'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 pt-1">
                  <Button
                    type="button"
                    onClick={() => {
                      setFeedbackMessage('');
                      setModalView('edit-profile');
                    }}
                    className="flex-1 gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-xl cursor-pointer"
                  >
                    <Edit3 className="w-4 h-4" />
                    Edit Profile
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setFeedbackMessage('');
                      setModalView('edit-password');
                    }}
                    className="flex-1 gap-1.5 bg-white hover:bg-slate-50 text-slate-900 border-slate-300 font-semibold rounded-xl cursor-pointer"
                  >
                    <Lock className="w-4 h-4 text-slate-700" />
                    Password
                  </Button>
                </div>
              </div>
            )}

            {/* Edit Profile Form */}
            {modalView === 'edit-profile' && (
              <form onSubmit={handleSaveProfile} className="space-y-3.5">
                <div>
                  <label className="text-xs font-semibold text-slate-800 block mb-1.5">
                    Display Name
                  </label>
                  <Input
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Enter display name"
                    required
                    className="bg-white text-slate-950 placeholder:text-slate-400 border-slate-300 focus:bg-white focus:text-slate-950 focus:border-indigo-600 focus:ring-2 focus:ring-indigo-600/20 rounded-xl [&:-webkit-autofill]:shadow-[inset_0_0_0px_1000px_white] [&:-webkit-autofill]:[-webkit-text-fill-color:#09090b]"
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-800 block mb-1.5">
                    Username
                  </label>
                  <Input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Enter username"
                    required
                    className="bg-white text-slate-950 placeholder:text-slate-400 border-slate-300 focus:bg-white focus:text-slate-950 focus:border-indigo-600 focus:ring-2 focus:ring-indigo-600/20 rounded-xl [&:-webkit-autofill]:shadow-[inset_0_0_0px_1000px_white] [&:-webkit-autofill]:[-webkit-text-fill-color:#09090b]"
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-800 block mb-1.5">
                    Email
                  </label>
                  <Input
                    type="email"
                    value={contactEmail}
                    onChange={(e) => setContactEmail(e.target.value)}
                    placeholder="admin@example.com"
                    className="bg-white text-slate-950 placeholder:text-slate-400 border-slate-300 focus:bg-white focus:text-slate-950 focus:border-indigo-600 focus:ring-2 focus:ring-indigo-600/20 rounded-xl [&:-webkit-autofill]:shadow-[inset_0_0_0px_1000px_white] [&:-webkit-autofill]:[-webkit-text-fill-color:#09090b]"
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-800 block mb-1.5">
                    Phone Number
                  </label>
                  <Input
                    value={contactNumber}
                    onChange={(e) => setContactNumber(e.target.value)}
                    placeholder="e.g. +63 9XX XXX XXXX"
                    className="bg-white text-slate-950 placeholder:text-slate-400 border-slate-300 focus:bg-white focus:text-slate-950 focus:border-indigo-600 focus:ring-2 focus:ring-indigo-600/20 rounded-xl [&:-webkit-autofill]:shadow-[inset_0_0_0px_1000px_white] [&:-webkit-autofill]:[-webkit-text-fill-color:#09090b]"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setFeedbackMessage('');
                      setModalView('view');
                    }}
                    className="bg-white hover:bg-slate-50 text-slate-800 border-slate-300 rounded-xl cursor-pointer"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    disabled={isSaving}
                    className="gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-xl cursor-pointer"
                  >
                    <Save className="w-4 h-4" />
                    {isSaving ? 'Saving...' : 'Save Changes'}
                  </Button>
                </div>
              </form>
            )}

            {/* Change Password Form */}
            {modalView === 'edit-password' && (
              <form onSubmit={handleSavePassword} className="space-y-3.5">
                <div>
                  <label className="text-xs font-semibold text-slate-800 block mb-1.5">
                    Current Password
                  </label>
                  <Input
                    type="password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Enter current password"
                    required
                    className="bg-white text-slate-950 placeholder:text-slate-400 border-slate-300 focus:bg-white focus:text-slate-950 focus:border-indigo-600 focus:ring-2 focus:ring-indigo-600/20 rounded-xl [&:-webkit-autofill]:shadow-[inset_0_0_0px_1000px_white] [&:-webkit-autofill]:[-webkit-text-fill-color:#09090b]"
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-800 block mb-1.5">
                    New Password
                  </label>
                  <Input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Enter new password"
                    required
                    className="bg-white text-slate-950 placeholder:text-slate-400 border-slate-300 focus:bg-white focus:text-slate-950 focus:border-indigo-600 focus:ring-2 focus:ring-indigo-600/20 rounded-xl [&:-webkit-autofill]:shadow-[inset_0_0_0px_1000px_white] [&:-webkit-autofill]:[-webkit-text-fill-color:#09090b]"
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-800 block mb-1.5">
                    Confirm New Password
                  </label>
                  <Input
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter new password"
                    required
                    className="bg-white text-slate-950 placeholder:text-slate-400 border-slate-300 focus:bg-white focus:text-slate-950 focus:border-indigo-600 focus:ring-2 focus:ring-indigo-600/20 rounded-xl [&:-webkit-autofill]:shadow-[inset_0_0_0px_1000px_white] [&:-webkit-autofill]:[-webkit-text-fill-color:#09090b]"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setFeedbackMessage('');
                      setModalView('view');
                    }}
                    className="bg-white hover:bg-slate-50 text-slate-800 border-slate-300 rounded-xl cursor-pointer"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    disabled={isSaving}
                    className="gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-xl cursor-pointer"
                  >
                    <Save className="w-4 h-4" />
                    {isSaving ? 'Updating...' : 'Update Password'}
                  </Button>
                </div>
              </form>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}

export function DashboardLayout(props: DashboardLayoutProps) {
  return (
    <AdminDataProvider>
      <DashboardLayoutContent {...props} />
    </AdminDataProvider>
  );
}

export default DashboardLayout;