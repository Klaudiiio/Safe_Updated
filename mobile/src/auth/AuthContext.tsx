import * as SecureStore from 'expo-secure-store';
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
  fetchProfileWithSession,
  removeAvatar as removeAvatarRequest,
  uploadAvatar as uploadAvatarRequest,
  submitIncidentReport as submitIncidentReportRequest,
  syncProfile as syncProfileRequest,
  updateProfile as updateProfileRequest,
  type AuthSession,
  type AuthUser,
  type IncidentReportPayload,
  type IncidentReportResponse,
  type ProfileUpdatePayload,
} from '../lib/api';
import { useKeepSupabaseTokenFresh } from './useKeepSupabaseTokenFresh';


const SESSION_KEY = 'safe-user-session';

interface AuthContextValue {
  user: AuthUser | null;
  session: AuthSession | null;
  loading: boolean;
  storageError: string | null;
  supabaseSynced: boolean | null;
  syncWarning: string | null;
  saveSession: (nextSession: AuthSession) => Promise<void>;
  updateSession: (nextSession: AuthSession | null) => Promise<void>;
  syncProfile: () => Promise<void>;
  updateProfile: (payload: ProfileUpdatePayload) => Promise<any>;
  refreshProfile: () => Promise<void>;
  /** Pass a base64 JPEG to set a new picture, or null to remove the current one. */
  updateAvatar: (imageBase64: string | null) => Promise<void>;
  submitIncidentReport: (payload: IncidentReportPayload) => Promise<IncidentReportResponse>;
  submitEmergencyReport: (location: string) => Promise<IncidentReportResponse>;
  signIn: (username: string, password: string) => Promise<void>;
  signUp: (payload: Record<string, string>) => Promise<void>;
  signOut: () => Promise<void>;
}


const AuthContext = createContext<AuthContextValue | null>(null);


export function AuthProvider({ children }: PropsWithChildren) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [storageError, setStorageError] = useState<string | null>(null);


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
    try {
      await SecureStore.deleteItemAsync(SESSION_KEY);
    } catch (error) {
      console.warn('Could not clear SecureStore session key:', error);
    } finally {
      setSession(null);
      setStorageError(null);
    }
  }, []);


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

  useEffect(() => {
    let active = true;
    const restoreSession = async () => {
      try {
        const stored = await SecureStore.getItemAsync(SESSION_KEY);
        if (stored && active) setSession(JSON.parse(stored) as AuthSession);
      } catch (error) {
        if (active) {
          setStorageError('Could not restore the saved sign-in. Please sign in again.');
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
        updatedUser.role !== currentUser.role ||
        (updatedUser.avatar_url ?? null) !== (currentUser.avatar_url ?? null);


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


  const updateAvatar = useCallback(async (imageBase64: string | null) => {
    if (!session) throw new Error('Sign in before changing your profile picture.');

    try {
      const result = imageBase64
        ? await uploadAvatarRequest(session, imageBase64)
        : await removeAvatarRequest(session);
      await saveSession({
        ...result.session,
        user: {
          ...result.session.user,
          ...result.user,
        },
      });
    } catch (error) {
      if (error instanceof Error && (error.message.includes('401') || error.message.includes('expired'))) {
        await signOut();
      }
      throw error;
    }
  }, [session, saveSession, signOut]);


  const submitIncidentReport = useCallback(async (payload: IncidentReportPayload) => {
    if (!session) throw new Error('Sign in before submitting an incident report.');


    try {
      const result = await submitIncidentReportRequest(session, payload);
      if (result.session !== session) await saveSession(result.session);
      return result.report;
    } catch (error) {
      if (error instanceof Error && (error.message.includes('401') || error.message.includes('expired'))) {
        await signOut();
      }
      throw error;
    }
  }, [session, saveSession, signOut]);


  const submitEmergencyReport = useCallback(async (location: string) => {
    if (!session) throw new Error('Sign in before submitting an emergency report.');

    // The location is always entered manually by the reporter.
    const trimmedLocation = location.trim();
    if (!trimmedLocation) throw new Error('Enter your building or location before sending an emergency.');

    const emergencyPayload: IncidentReportPayload = {
      incident_type: 'emergency',
      location: trimmedLocation,
      description: 'Immediate emergency needed',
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
  }, [session, saveSession, signOut]);


  const value = useMemo(() => ({
    user: session?.user ?? null,
    session,
    loading,
    storageError,
    supabaseSynced: typeof session?.supabase_synced === 'boolean' ? session.supabase_synced : null,
    syncWarning: session?.supabase_synced === false
      ? session.sync_warning ?? 'Your account is saved in Django, but its Supabase profile could not be synchronized yet.'
      : null,
    saveSession,
    updateSession,
    syncProfile,
    updateProfile,
    refreshProfile,
    updateAvatar,
    submitIncidentReport,
    submitEmergencyReport,
    signIn,
    signUp,
    signOut,
  }), [session, loading, storageError, saveSession, updateSession, signIn, signUp, signOut, syncProfile, updateProfile, refreshProfile, updateAvatar, submitIncidentReport, submitEmergencyReport]);


  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}


export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider.');
  return context;
}