import { useCallback, useEffect, useState } from 'react';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  Mail,
  Send,
  ShieldAlert,
  User,
} from 'lucide-react';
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
  sourceTable: 'earthquake_monitoring' | 'notification' | 'responder_notification';
  eventType: string;
  receivedAt: string;
  payload: Record<string, any>;
}

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '/api/auth';
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL?.replace(/\/+$/, '');
const SUPABASE_KEY =
  import.meta.env.VITE_SUPABASE_ANON_KEY ?? import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

let globalRealtimeClient: SupabaseClient | null = null;

function getInitialClinicPortalRole(): string | null {
  const savedRole = localStorage.getItem('clinic_staff_role');

  if (savedRole === 'clinic_portal' || savedRole === 'clinic_staff') {
    return savedRole;
  }

  return null;

  [
    'clinic_staff_access_token',
    'clinic_staff_refresh_token',
    'clinic_staff_supabase_token',
    'clinic_staff_role',
    'clinic_staff_name',
  ].forEach((key) => localStorage.removeItem(key));
  return null;
}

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
      // Realtime asks this for the token on connect and on every heartbeat (~25 s).
      // Without it, the library replaced a token set with realtime.setAuth() by the
      // public key at the first heartbeat, so row-level security hid every incident and
      // the page stayed "connected" without receiving any report.
      accessToken: async () => {
        const token = localStorage.getItem('clinic_staff_supabase_token');
        return hasRequiredJwtClaims(token) ? token : null;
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
  const [role, setRole] = useState(getInitialClinicPortalRole);

  const [viewState, setViewState] = useState<
    'signin' | 'request-reset' | 'verify-otp' | 'new-password'
  >('signin');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);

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
    setViewState('signin');
    setError('');
    setSuccessMsg('');
    setRole(null);
    setGlobalRealtimeStatus('disconnected');
    setLatestGlobalEvent(null);
  }, []);

  useEffect(() => {
    if (role !== 'clinic_portal' && role !== 'clinic_staff') {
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
              table: 'responder_notification',
            },
            (payload) => {
              if (!isMounted) return;

              const row = (payload.new || {}) as Record<string, any>;
              if (String(row.recipient_type || '').toLowerCase() !== 'clinic') return;

              const notifType = String(row.notification_type || '').toLowerCase();

              if (
                notifType === 'earthquake_alert' ||
                notifType === 'incident_assignment' ||
                Boolean(row.earthquake_event_id)
              ) {
                setLatestGlobalEvent({
                  id: `notif-${String(
                    row.responder_notification_id || row.id || Date.now()
                  )}-${Date.now()}`,
                  sourceTable: 'responder_notification',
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
      const response = await fetch(`${API_BASE_URL}/clinic-login/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = await response.json() as AuthResponse & { detail?: string };
      if (!response.ok) throw new Error(data.detail ?? 'Invalid username or password.');
      if (!['clinic_portal', 'clinic_staff'].includes(data.user.role)) {
  throw new Error('This portal is only for authorized clinic accounts.');
}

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
      setSuccessMsg('Clinic sign-in successful. Opening portal...');
      window.setTimeout(() => setRole(data.user.role), 700);
    } catch (signInError) {
      setError(signInError instanceof Error ? signInError.message : 'Unable to sign in.');
      setPassword('');
    } finally {
      setLoading(false);
    }
  };

  const handleRequestReset = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setError('');
    setSuccessMsg('');
    setOtpCode('');
    try {
      const response = await fetch(`${API_BASE_URL}/password-reset/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: recoveryEmail, flow: 'clinic_portal' }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.detail || data.error || 'Failed to send verification code.');
      }

      setSuccessMsg('Verification code sent to your email.');
      setViewState('verify-otp');
    } catch (resetError) {
      setError(resetError instanceof Error ? resetError.message : 'Unable to request password reset.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setError('');
    setSuccessMsg('');
    try {
      const response = await fetch(`${API_BASE_URL}/verify-otp/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: recoveryEmail, otp: otpCode, flow: 'clinic_portal' }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.detail || data.error || 'Invalid or expired verification code.');
      }

      setSuccessMsg('Code verified. Choose a new password.');
      setViewState('new-password');
    } catch (verifyError) {
      setError(verifyError instanceof Error ? verifyError.message : 'Unable to verify the code.');
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmReset = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setSuccessMsg('');
    if (newPassword !== confirmPassword) {
      setError('New passwords do not match.');
      return;
    }
    if (newPassword.trim().length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }

    setLoading(true);
    try {
      const response = await fetch(`${API_BASE_URL}/confirm-password-reset/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: recoveryEmail,
          otp: otpCode,
          new_password: newPassword,
          flow: 'clinic_portal',
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.detail || data.error || 'Failed to reset password.');
      }

      setSuccessMsg('Password reset successfully. Sign in with your new password.');
      setViewState('signin');
      setRecoveryEmail('');
      setOtpCode('');
      setNewPassword('');
      setConfirmPassword('');
      setPassword('');
    } catch (resetError) {
      setError(resetError instanceof Error ? resetError.message : 'Unable to reset password.');
    } finally {
      setLoading(false);
    }
  };

  const getSubtitleText = () => {
    switch (viewState) {
      case 'request-reset':
        return 'Enter your email to receive a verification code';
      case 'verify-otp':
        return 'Enter the 6-digit code sent to your email';
      case 'new-password':
        return 'Choose a secure new password';
      default:
        return '';
    }
  };

  if (role === 'clinic_portal' || role === 'clinic_staff') {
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
    <main className="min-h-screen bg-gradient-to-br from-[#0F0C29] via-[#24243E] to-[#302B63] flex items-center justify-center p-4 font-sans text-slate-100">
      <section className="w-full max-w-md bg-[#161230]/90 border border-indigo-950/80 rounded-3xl shadow-2xl p-6 sm:p-8 backdrop-blur-xl">
        <header className="text-center mb-8">
          <img
            src="/safe-logo.png"
            alt="SAFE logo"
            className="inline-block w-32 h-32 object-contain mb-3"
          />
          <h1 className="text-2xl font-extrabold tracking-tight text-white">SAFE Clinic Portal</h1>
          {getSubtitleText() && (
            <p className="text-xs text-indigo-300/80 mt-1 font-medium">{getSubtitleText()}</p>
          )}
        </header>

        {error && (
          <div role="alert" className="mb-4 p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-300 text-xs font-medium">
            {error}
          </div>
        )}
        {successMsg && (
          <div role="status" className="mb-4 p-3 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-emerald-300 text-xs font-medium flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {viewState === 'signin' && (
          <form onSubmit={signIn} className="space-y-4">
            <div>
              <label htmlFor="clinic-username" className="block text-xs font-bold text-indigo-200 uppercase tracking-wider mb-1">
                Clinic Username
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-indigo-400">
                  <User className="w-4 h-4" />
                </div>
                <input
                  id="clinic-username"
                  type="text"
                  autoComplete="username"
                  required
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="Enter clinic username"
                  className="w-full pl-10 pr-4 py-3 bg-[#0d0a20] border border-indigo-950 rounded-2xl text-white placeholder-indigo-400/50 text-sm focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition shadow-inner font-medium"
                />
              </div>
            </div>

            <div>
              <label htmlFor="clinic-password" className="block text-xs font-bold text-indigo-200 uppercase tracking-wider mb-1">
                Password
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-indigo-400">
                  <Lock className="w-4 h-4" />
                </div>
                <input
                  id="clinic-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Enter your password"
                  className="w-full pl-10 pr-10 py-3 bg-[#0d0a20] border border-indigo-950 rounded-2xl text-white placeholder-indigo-400/50 text-sm focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition shadow-inner font-medium"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((shown) => !shown)}
                  className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-indigo-400 hover:text-indigo-200 focus:outline-none cursor-pointer"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <div className="flex justify-end mt-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setViewState('request-reset');
                    setError('');
                    setSuccessMsg('');
                  }}
                  className="text-xs text-indigo-400 hover:text-indigo-300 transition font-bold focus:outline-none cursor-pointer"
                >
                  Forgot password?
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full mt-2 py-3.5 bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white font-extrabold rounded-2xl text-sm transition shadow-lg shadow-indigo-600/30 disabled:opacity-50 cursor-pointer"
            >
              {loading ? 'Signing in...' : 'Sign in to Clinic Portal'}
            </button>
          </form>
        )}

        {viewState === 'request-reset' && (
          <form onSubmit={handleRequestReset} className="space-y-4">
            <div>
              <label htmlFor="clinic-recovery-email" className="block text-xs font-bold text-indigo-200 uppercase tracking-wider mb-1">
                Clinic Email Address
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-indigo-400">
                  <Mail className="w-4 h-4" />
                </div>
                <input
                  id="clinic-recovery-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={recoveryEmail}
                  onChange={(event) => setRecoveryEmail(event.target.value)}
                  placeholder="Enter clinic email"
                  className="w-full pl-10 pr-4 py-3 bg-[#0d0a20] border border-indigo-950 rounded-2xl text-white placeholder-indigo-400/50 text-sm focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition shadow-inner font-medium"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={loading}
              className="w-full mt-2 py-3.5 bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white font-extrabold rounded-2xl text-sm transition shadow-lg shadow-indigo-600/30 disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
            >
              <Send className="w-4 h-4" />
              {loading ? 'Sending Code...' : 'Send Verification Code'}
            </button>
            <button
              type="button"
              onClick={() => {
                setViewState('signin');
                setError('');
                setSuccessMsg('');
              }}
              className="w-full py-3 bg-[#1e1940] hover:bg-[#282156] text-indigo-200 font-bold rounded-2xl text-sm transition flex items-center justify-center gap-2 cursor-pointer border border-indigo-950"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to Sign In
            </button>
          </form>
        )}

        {viewState === 'verify-otp' && (
          <form onSubmit={handleVerifyOtp} className="space-y-4">
            <div>
              <label htmlFor="clinic-otp-code" className="block text-xs font-bold text-indigo-200 uppercase tracking-wider mb-1">
                Verification Code (OTP)
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-indigo-400">
                  <ShieldAlert className="w-4 h-4" />
                </div>
                <input
                  id="clinic-otp-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  value={otpCode}
                  onChange={(event) => setOtpCode(event.target.value)}
                  placeholder="Enter 6-digit code"
                  className="w-full pl-10 pr-4 py-3 bg-[#0d0a20] border border-indigo-950 rounded-2xl text-white placeholder-indigo-400/50 text-sm tracking-widest focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition shadow-inner font-bold"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={loading}
              className="w-full mt-2 py-3.5 bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white font-extrabold rounded-2xl text-sm transition shadow-lg shadow-indigo-600/30 disabled:opacity-50 cursor-pointer"
            >
              {loading ? 'Verifying...' : 'Verify Code'}
            </button>
            <button
              type="button"
              onClick={() => {
                setViewState('request-reset');
                setError('');
                setSuccessMsg('');
              }}
              className="w-full py-3 bg-[#1e1940] hover:bg-[#282156] text-indigo-200 font-bold rounded-2xl text-sm transition flex items-center justify-center gap-2 cursor-pointer border border-indigo-950"
            >
              <ArrowLeft className="w-4 h-4" />
              Resend Code / Change Email
            </button>
          </form>
        )}

        {viewState === 'new-password' && (
          <form onSubmit={handleConfirmReset} className="space-y-4">
            <div>
              <label htmlFor="clinic-new-password" className="block text-xs font-bold text-indigo-200 uppercase tracking-wider mb-1">
                New Password
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-indigo-400">
                  <Lock className="w-4 h-4" />
                </div>
                <input
                  id="clinic-new-password"
                  type={showNewPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  placeholder="At least 6 characters"
                  className="w-full pl-10 pr-10 py-3 bg-[#0d0a20] border border-indigo-950 rounded-2xl text-white placeholder-indigo-400/50 text-sm focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition shadow-inner font-medium"
                />
              </div>
            </div>
            <div>
              <label htmlFor="clinic-confirm-password" className="block text-xs font-bold text-indigo-200 uppercase tracking-wider mb-1">
                Confirm New Password
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-indigo-400">
                  <Lock className="w-4 h-4" />
                </div>
                <input
                  id="clinic-confirm-password"
                  type={showNewPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  placeholder="Re-enter new password"
                  className="w-full pl-10 pr-10 py-3 bg-[#0d0a20] border border-indigo-950 rounded-2xl text-white placeholder-indigo-400/50 text-sm focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition shadow-inner font-medium"
                />
                <button
                  type="button"
                  onClick={() => setShowNewPassword((shown) => !shown)}
                  className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-indigo-400 hover:text-indigo-200 focus:outline-none cursor-pointer"
                  aria-label={showNewPassword ? 'Hide passwords' : 'Show passwords'}
                >
                  {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <button
              type="submit"
              disabled={loading}
              className="w-full mt-2 py-3.5 bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white font-extrabold rounded-2xl text-sm transition shadow-lg shadow-indigo-600/30 disabled:opacity-50 cursor-pointer"
            >
              {loading ? 'Resetting Password...' : 'Reset Password'}
            </button>
          </form>
        )}

      </section>
    </main>
  );
}