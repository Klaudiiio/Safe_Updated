import * as SecureStore from 'expo-secure-store';
import Constants from 'expo-constants';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type PropsWithChildren,
} from 'react';
import {
  authenticate,
  authenticateKiosk,
  fetchProfileWithSession,
  submitIncidentReport as submitIncidentReportRequest,
  syncProfile as syncProfileRequest,
  updateProfile as updateProfileRequest,
  type AuthSession,
  type AuthUser,
  type IncidentAttachmentInput,
  type KioskDeviceInfo,
  type IncidentReportPayload,
  type IncidentReportResponse,
  type ProfileUpdatePayload,
} from '../lib/api';
import { useKeepSupabaseTokenFresh } from './useKeepSupabaseTokenFresh';

const SESSION_KEY = 'safe-user-session';
const KIOSK_CREDENTIALS_KEY = 'safe-kiosk-credentials';
const IS_KIOSK_MODE = Constants.expoConfig?.extra?.appMode === 'kiosk';

interface KioskCredentials {
  username: string;
  password: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  session: AuthSession | null;
  loading: boolean;
  storageError: string | null;
  isKioskMode: boolean;
  kioskDevice: KioskDeviceInfo | null;
  kioskNeedsSetup: boolean;
  kioskSetupError: string | null;
  supabaseSynced: boolean | null;
  syncWarning: string | null;
  saveSession: (nextSession: AuthSession) => Promise<void>;
  updateSession: (nextSession: AuthSession | null) => Promise<void>;
  syncProfile: () => Promise<void>;
  updateProfile: (payload: ProfileUpdatePayload) => Promise<any>;
  refreshProfile: () => Promise<void>;
  submitIncidentReport: (payload: IncidentReportPayload) => Promise<IncidentReportResponse>;
  submitEmergencyReport: (attachment?: IncidentAttachmentInput | null) => Promise<IncidentReportResponse>;
  signIn: (username: string, password: string) => Promise<void>;
  signUp: (payload: Record<string, string>) => Promise<void>;
  signOut: () => Promise<void>;
  configureKiosk: (code: string, deviceSecret: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: PropsWithChildren) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [kioskDevice, setKioskDevice] = useState<KioskDeviceInfo | null>(null);
  const [kioskNeedsSetup, setKioskNeedsSetup] = useState(false);
  const [kioskSetupError, setKioskSetupError] = useState<string | null>(null);

  const saveSession = useCallback(async (nextSession: AuthSession) => {
    try {
      await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(nextSession));
      setSession(nextSession);
      setStorageError(null);
    } catch {
      throw new Error('Could not securely save your session on this device. Please try again.');
    }
  }, []);

  useKeepSupabaseTokenFresh(session, saveSession);

  const signOut = useCallback(async () => {
    if (IS_KIOSK_MODE) {
      try {
        const stored = await SecureStore.getItemAsync(KIOSK_CREDENTIALS_KEY);
        if (stored) {
          const credentials = JSON.parse(stored) as KioskCredentials;
          const authenticated = await authenticateKiosk(
            credentials.username,
            credentials.password,
          );
          await saveSession(authenticated.session);
          setKioskDevice(authenticated.kiosk);
          setKioskNeedsSetup(false);
          setKioskSetupError(null);
          return;
        }
      } catch (error) {
        setKioskSetupError(
          error instanceof Error ? error.message : 'Kiosk authentication failed.',
        );
      }

      setSession(null);
      setKioskDevice(null);
      setKioskNeedsSetup(true);
      return;
    }

    try {
      await SecureStore.deleteItemAsync(SESSION_KEY);
    } catch (error) {
      console.warn('Could not clear SecureStore session key:', error);
    } finally {
      setSession(null);
      setStorageError(null);
    }
  }, [saveSession]);

  const updateSession = useCallback(
    async (nextSession: AuthSession | null) => {
      if (!nextSession) {
        await signOut();
        return;
      }
      await saveSession(nextSession);
    },
    [saveSession, signOut],
  );

  const configureKiosk = useCallback(async (username: string, password: string) => {
    setKioskSetupError(null);
    const authenticated = await authenticateKiosk(username, password);
    try {
      await SecureStore.setItemAsync(
        KIOSK_CREDENTIALS_KEY,
        JSON.stringify({ username: username.trim(), password }),
      );
      await saveSession(authenticated.session);
    } catch {
      throw new Error('Could not securely save kiosk credentials on this device.');
    }
    setKioskDevice(authenticated.kiosk);
    setKioskNeedsSetup(false);
  }, [saveSession]);

  useEffect(() => {
    let active = true;
    const restoreSession = async () => {
      try {
        if (IS_KIOSK_MODE) {
          const stored = await SecureStore.getItemAsync(KIOSK_CREDENTIALS_KEY);
          if (!stored) {
            if (active) setKioskNeedsSetup(true);
            return;
          }

          const credentials = JSON.parse(stored) as KioskCredentials;
          const authenticated = await authenticateKiosk(
            credentials.username,
            credentials.password,
          );
          if (!active) return;

          setKioskDevice(authenticated.kiosk);
          setKioskNeedsSetup(false);
          await saveSession(authenticated.session);
          return;
        }

        const stored = await SecureStore.getItemAsync(SESSION_KEY);
        if (stored && active) setSession(JSON.parse(stored) as AuthSession);
      } catch (error) {
        if (active) {
          if (IS_KIOSK_MODE) {
            setKioskNeedsSetup(true);
            setKioskSetupError(
              error instanceof Error ? error.message : 'Kiosk authentication failed.',
            );
          } else {
            setStorageError('Could not restore the saved sign-in. Please sign in again.');
          }
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    void restoreSession();
    return () => {
      active = false;
    };
  }, [saveSession]);

  const signIn = useCallback(async (username: string, password: string) => {
    await saveSession(await authenticate('login', { username, password }));
  }, [saveSession]);

  const signUp = useCallback(async (payload: Record<string, string>) => {
    await saveSession(await authenticate('register', payload));
  }, [saveSession]);

  const syncProfile = useCallback(async () => {
    if (!session) throw new Error('Sign in before syncing your profile.');

    const result = await syncProfileRequest(session.access);
    await saveSession({
      ...session,
      supabase_synced: result.supabase_synced,
      sync_warning: result.sync_warning,
    });
  }, [session, saveSession]);

  const updateProfile = useCallback(async (payload: ProfileUpdatePayload) => {
    if (!session) throw new Error('Sign in before updating your profile.');

    const result = await updateProfileRequest(session.access, payload);
    await saveSession({
      ...session,
      supabase_synced: result.supabase_synced,
      sync_warning: result.sync_warning,
      user: {
        ...session.user,
        ...result.user,
      },
    });
    return result;
  }, [session, saveSession]);

  const refreshProfile = useCallback(async () => {
    if (!session) return;
    try {
      const res = await fetchProfileWithSession(session);
      if (res.session !== session) {
        await saveSession(res.session);
      }
      const updatedUser = res.user;

      const currentUser = session.user;
      const hasChanges =
        updatedUser.name !== currentUser.name ||
        updatedUser.username !== currentUser.username ||
        updatedUser.student_id !== currentUser.student_id ||
        updatedUser.course !== currentUser.course ||
        updatedUser.phone_number !== currentUser.phone_number ||
        updatedUser.role !== currentUser.role;

      if (!hasChanges) return;

      await saveSession({
        ...res.session,
        user: {
          ...res.session.user,
          ...updatedUser,
        },
      });
    } catch (error) {
      console.warn('Could not refresh profile details:', error);
      if (error instanceof Error && (error.message.includes('401') || error.message.includes('expired'))) {
        await signOut();
      }
    }
  }, [session, saveSession, signOut]);

  const submitIncidentReport = useCallback(async (payload: IncidentReportPayload) => {
    if (!session) throw new Error('Sign in before submitting an incident report.');

    const normalizedPayload: IncidentReportPayload = {
      ...payload,
      attachment: payload.attachment ?? null,
    };

    try {
      const result = await submitIncidentReportRequest(session, normalizedPayload);
      if (result.session !== session) await saveSession(result.session);
      return result.report;
    } catch (error) {
      if (error instanceof Error && (error.message.includes('401') || error.message.includes('expired'))) {
        await signOut();
      }
      throw error;
    }
  }, [session, saveSession, signOut]);

  const submitEmergencyReport = useCallback(async (attachment?: IncidentAttachmentInput | null) => {
    if (!session) throw new Error('Sign in before submitting an emergency report.');

    const emergencyPayload: IncidentReportPayload = {
      incident_type: 'emergency',
      location: kioskDevice?.location || 'Building 9 1st Floor',
      description: 'Immediate emergency needed',
      attachment: attachment ?? null,
    };

    try {
      const result = await submitIncidentReportRequest(session, emergencyPayload);
      if (result.session !== session) await saveSession(result.session);
      return result.report;
    } catch (error) {
      if (error instanceof Error && (error.message.includes('401') || error.message.includes('expired'))) {
        await signOut();
      }
      throw error;
    }
  }, [session, kioskDevice?.location, saveSession, signOut]);

  const value = useMemo(() => ({
    user: session?.user ?? null,
    session,
    loading,
    storageError,
    isKioskMode: IS_KIOSK_MODE,
    kioskDevice,
    kioskNeedsSetup,
    kioskSetupError,
    supabaseSynced: typeof session?.supabase_synced === 'boolean' ? session.supabase_synced : null,
    syncWarning: session?.supabase_synced === false
      ? session.sync_warning ?? 'Your account is saved in Django, but its Supabase profile could not be synchronized yet.'
      : null,
    saveSession,
    updateSession,
    syncProfile,
    updateProfile,
    refreshProfile,
    submitIncidentReport,
    submitEmergencyReport,
    signIn,
    signUp,
    signOut,
    configureKiosk,
  }), [session, loading, storageError, kioskDevice, kioskNeedsSetup, kioskSetupError, saveSession, updateSession, signIn, signUp, signOut, syncProfile, updateProfile, refreshProfile, submitIncidentReport, submitEmergencyReport, configureKiosk]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider.');
  return context;
}