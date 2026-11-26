import { useCallback, useEffect, useState } from 'react';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { Eye, EyeOff, HeartPulse, LockKeyhole, UserRound, Mail, ArrowLeft, Send } from 'lucide-react';
import ClinicStaffDashboard from './ClinicStaffDashboard';

interface AuthResponse {
  access: string;
  refresh: string;
  supabase_access_token: string | null;
  user: {
    id: number;
    username: string;
    role: string;
  };
}

export interface GlobalRealtimeAlertEvent {
  id: string;
  sourceTable: 'earthquake_monitoring' | 'notification';
  eventType: string;
  receivedAt: string;
  payload: Record<string, any>;
}

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '/api/auth';
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL?.replace(/\/+$/, '');
const SUPABASE_KEY =
  import.meta.env.VITE_SUPABASE_ANON_KEY ?? import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

let globalRealtimeClient: SupabaseClient | null = null;

function hasRequiredJwtClaims(token: string | null | undefined): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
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
}

export function getGlobalRealtimeClient(): SupabaseClient | null {
  if (!SUPABASE_URL || !SUPABASE_KEY) return null;
  if (!globalRealtimeClient) {
    globalRealtimeClient = createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        storageKey: 'safe-clinic-staff-supabase-auth',
      },
    });
  }
  return globalRealtimeClient;
}

export async function ensureValidSupabaseTokenForRealtime(forceRefresh = false): Promise<string | null> {
  const existingToken = localStorage.getItem('clinic_staff_supabase_token');
  const djangoToken = localStorage.getItem('clinic_staff_access_token');

  if (!forceRefresh && existingToken && hasRequiredJwtClaims(existingToken)) {
    return existingToken;
  }

  if (!djangoToken) return existingToken || null;

  try {
    const res = await fetch(`${API_BASE_URL}/token/supabase/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${djangoToken}`,
      },
    });

    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data?.supabase_access_token) {
        localStorage.setItem('clinic_staff_supabase_token', data.supabase_access_token);
        return data.supabase_access_token;
      }
    }
  } catch {
    // Fall back to existing token if refresh call is temporarily unreachable
  }

  return existingToken || null;
}

export default function App() {
  const [role, setRole] = useState(() => localStorage.getItem('clinic_staff_role'));
  const [isForgotPassword, setIsForgotPassword] = useState(false);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [recoveryEmail, setRecoveryEmail] = useState('');

  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [loading, setLoading] = useState(false);

  const [globalRealtimeStatus, setGlobalRealtimeStatus] = useState<
    'disconnected' | 'connecting' | 'connected' | 'error'
  >('disconnected');
  const [latestGlobalEvent, setLatestGlobalEvent] = useState<GlobalRealtimeAlertEvent | null>(null);

  const signOut = useCallback(() => {
    [
      'access_token',
      'refresh_token',
      'supabase_access_token',
      'supabase_token',
      'role',
      'name',
    ].forEach((key) => localStorage.removeItem(`clinic_staff_${key}`));

    setUsername('');
    setPassword('');
    setRole(null);
    setGlobalRealtimeStatus('disconnected');
    setLatestGlobalEvent(null);
  }, []);

  useEffect(() => {
    if (role !== 'clinic_staff') {
      setGlobalRealtimeStatus('disconnected');
      return;
    }

    const client = getGlobalRealtimeClient();

    if (!client) {
      console.error(
        'Supabase Realtime unavailable: missing Supabase URL or API key.'
      );
      setGlobalRealtimeStatus('error');
      return;
    }

    let isMounted = true;
    let channel: ReturnType<typeof client.channel> | null = null;

    setGlobalRealtimeStatus('connecting');

    const setupGlobalChannel = async () => {
      try {
        const sbToken = await ensureValidSupabaseTokenForRealtime(false);

        if (!isMounted) return;

        if (hasRequiredJwtClaims(sbToken)) {
          client.realtime.setAuth(sbToken!);
        } else if (sbToken) {
          console.warn(
            'Supabase JWT is missing required role or exp claims.'
          );
        }

        channel = client
          .channel('global-clinic-delivery')
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'earthquake_monitoring',
            },
            (payload) => {
              if (!isMounted) return;

              const row = (payload.new || payload.old || {}) as Record<
                string,
                any
              >;

              const eventId = String(
                row.external_event_id ||
                  row.earthquake_event_id ||
                  row.id ||
                  Date.now()
              );

              setLatestGlobalEvent({
                id: `eq-${payload.eventType}-${eventId}-${Date.now()}`,
                sourceTable: 'earthquake_monitoring',
                eventType: payload.eventType,
                receivedAt: new Date().toISOString(),
                payload: row,
              });
            }
          )
          .on(
            'postgres_changes',
            {
              event: 'INSERT',
              schema: 'public',
              table: 'notification',
            },
            (payload) => {
              if (!isMounted) return;

              const row = (payload.new || {}) as Record<string, any>;

              const notifType = String(
                row.type || row.notification_type || ''
              ).toLowerCase();

              if (
                notifType === 'earthquake_alert' ||
                notifType === 'incident_assignment' ||
                Boolean(row.earthquake_event_id)
              ) {
                setLatestGlobalEvent({
                  id: `notif-${String(
                    row.notification_id || row.id || Date.now()
                  )}-${Date.now()}`,
                  sourceTable: 'notification',
                  eventType: payload.eventType,
                  receivedAt: new Date().toISOString(),
                  payload: row,
                });
              }
            }
          )
          .subscribe((status, err) => {
            if (!isMounted) return;

            if (status === 'SUBSCRIBED') {
              console.log('Global Realtime channel connected.');
              setGlobalRealtimeStatus('connected');
            } else if (
              status === 'CHANNEL_ERROR' ||
              status === 'TIMED_OUT'
            ) {
              console.error(
                'Global Realtime channel error:',
                err || status
              );

              setGlobalRealtimeStatus('error');
            } else if (status === 'CLOSED') {
              console.warn('Global Realtime channel closed.');
              setGlobalRealtimeStatus('disconnected');
            }
          });
      } catch (setupError) {
        if (!isMounted) return;

        console.error(
          'Failed to initialize Global Realtime channel:',
          setupError
        );

        setGlobalRealtimeStatus('error');
      }
    };

    void setupGlobalChannel();

    const tokenSyncInterval = window.setInterval(async () => {
      try {
        if (!isMounted) return;

        const freshToken =
          await ensureValidSupabaseTokenForRealtime(true);

        if (!isMounted) return;

        if (hasRequiredJwtClaims(freshToken)) {
          client.realtime.setAuth(freshToken!);
        }
      } catch (tokenError) {
        console.error(
          'Failed to refresh Supabase Realtime token:',
          tokenError
        );
      }
    }, 10 * 60 * 1000);

    return () => {
      isMounted = false;

      window.clearInterval(tokenSyncInterval);

      if (channel) {
        void client.removeChannel(channel).then((status) => {
          console.log(
            'Global Realtime channel cleanup:',
            status
          );
        }).catch((cleanupError) => {
          console.error(
            'Failed to remove Global Realtime channel:',
            cleanupError
          );
        });

        channel = null;
      }

      setGlobalRealtimeStatus('disconnected');
    };
  }, [role]);

  useEffect(() => {
    const handleStorageChange = (event: StorageEvent) => {
      if (event.key === 'clinic_staff_role') {
        setRole(event.newValue);
      }
    };
    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, []);

  const signIn = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setError('');
    setSuccessMsg('');
    try {
      const response = await fetch(`${API_BASE_URL}/login/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = await response.json() as AuthResponse & { detail?: string };
      if (!response.ok) throw new Error(data.detail ?? 'Invalid username or password.');
      if (data.user.role !== 'clinic_staff') throw new Error('This portal is only for clinic staff accounts.');

      localStorage.setItem('clinic_staff_access_token', data.access);
      localStorage.setItem('clinic_staff_refresh_token', data.refresh);
      if (data.supabase_access_token) {
        localStorage.setItem('clinic_staff_supabase_token', data.supabase_access_token);
        const client = getGlobalRealtimeClient();
        if (client && hasRequiredJwtClaims(data.supabase_access_token)) {
          client.realtime.setAuth(data.supabase_access_token);
        }
      } else {
        localStorage.removeItem('clinic_staff_supabase_token');
      }
      localStorage.setItem('clinic_staff_role', data.user.role);
      localStorage.setItem('clinic_staff_name', data.user.username);
      setRole(data.user.role);
    } catch (signInError) {
      setError(signInError instanceof Error ? signInError.message : 'Unable to sign in.');
      setPassword('');
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordReset = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setError('');
    setSuccessMsg('');
    try {
      const response = await fetch(`${API_BASE_URL}/password-reset/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: recoveryEmail }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error((data as any).detail || 'Failed to send password reset instructions.');
      }
      setSuccessMsg('Password reset instructions have been sent to your email address.');
      setRecoveryEmail('');
    } catch (resetError) {
      setError(resetError instanceof Error ? resetError.message : 'Unable to send recovery instructions.');
    } finally {
      setLoading(false);
    }
  };

  if (role === 'clinic_staff') {
    return (
      <ClinicStaffDashboard
        displayName={localStorage.getItem('clinic_staff_name') ?? username ?? 'Clinic Staff'}
        onLogout={signOut}
        globalRealtimeStatus={globalRealtimeStatus}
        latestGlobalEvent={latestGlobalEvent}
      />
    );
  }

  return (
    <main className="login-page">
      <section className="login-card">
        <div className="login-brand"><HeartPulse /></div>
        <h1>Clinic Staff Portal</h1>
        <p>
          {isForgotPassword ? 'Reset your clinic staff password' : 'Sign in to manage your assigned incidents and availability.'}
        </p>

        {error && <div className="login-error" role="alert">{error}</div>}
        {successMsg && (
          <div role="status" style={{ marginBottom: '16px', padding: '10px', background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '8px', color: '#065f46', fontSize: '13px' }}>
            {successMsg}
          </div>
        )}

        {!isForgotPassword ? (
          <form onSubmit={signIn}>
            <label htmlFor="username">Username</label>
            <div className="input-wrap">
              <UserRound />
              <input
                id="username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                required
                autoComplete="username"
                placeholder="Enter your username"
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '12px' }}>
              <label htmlFor="password" style={{ margin: 0 }}>Password</label>
              <button
                type="button"
                onClick={() => {
                  setIsForgotPassword(true);
                  setError('');
                  setSuccessMsg('');
                }}
                style={{ background: 'none', border: 'none', color: '#2563eb', fontSize: '12px', cursor: 'pointer', padding: 0 }}
              >
                Forgot password?
              </button>
            </div>

            <div
              style={{
                position: 'relative',
                display: 'flex',
                alignItems: 'center',
                width: '100%',
                border: '1px solid #cbd5e1',
                borderRadius: '8px',
                backgroundColor: '#fff',
                overflow: 'hidden',
                paddingLeft: '38px',
                paddingRight: '38px',
                marginTop: '6px'
              }}
            >
              <LockKeyhole
                size={18}
                style={{
                  position: 'absolute',
                  left: '12px',
                  color: '#94a3b8',
                  pointerEvents: 'none'
                }}
              />
              <input
                id="password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
                autoComplete="current-password"
                placeholder="Enter your password"
                style={{
                  width: '100%',
                  border: 'none',
                  outline: 'none',
                  padding: '10px 0',
                  fontSize: '14px',
                  background: 'transparent',
                }}
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                style={{
                  position: 'absolute',
                  right: '12px',
                  background: 'transparent',
                  border: 'none',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#64748b',
                  padding: '4px',
                }}
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>

            <button disabled={loading} type="submit" style={{ marginTop: '16px' }}>
              {loading ? 'Signing in...' : 'Sign in'}
            </button>
          </form>
        ) : (
          <form onSubmit={handlePasswordReset}>
            <label htmlFor="recovery-email">Email Address</label>
            <div
              style={{
                position: 'relative',
                display: 'flex',
                alignItems: 'center',
                width: '100%',
                border: '1px solid #cbd5e1',
                borderRadius: '8px',
                backgroundColor: '#fff',
                overflow: 'hidden',
                paddingLeft: '38px',
                marginTop: '6px',
                marginBottom: '12px'
              }}
            >
              <Mail
                size={18}
                style={{
                  position: 'absolute',
                  left: '12px',
                  color: '#94a3b8',
                  pointerEvents: 'none'
                }}
              />
              <input
                id="recovery-email"
                type="email"
                value={recoveryEmail}
                onChange={(event) => setRecoveryEmail(event.target.value)}
                required
                autoComplete="email"
                placeholder="Enter your staff email"
                style={{
                  width: '100%',
                  border: 'none',
                  outline: 'none',
                  padding: '10px 0',
                  fontSize: '14px',
                  background: 'transparent',
                }}
              />
            </div>

            <button disabled={loading} type="submit" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
              <Send size={16} />
              {loading ? 'Sending Instructions...' : 'Send Reset Link'}
            </button>

            <button
              type="button"
              onClick={() => {
                setIsForgotPassword(false);
                setError('');
                setSuccessMsg('');
              }}
              style={{
                marginTop: '10px',
                width: '100%',
                background: '#f1f5f9',
                color: '#334155',
                border: '1px solid #cbd5e1',
                padding: '10px',
                borderRadius: '8px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                fontWeight: 500
              }}
            >
              <ArrowLeft size={16} />
              Back to Sign In
            </button>
          </form>
        )}
      </section>
    </main>
  );
}