import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { getJwtExpiryMs, refreshSupabaseSession, type AuthSession } from '../lib/api';

const RENEW_BEFORE_EXPIRY_MS = 10 * 60 * 1000;
const CHECK_INTERVAL_MS = 60 * 1000;
// Also stops a device with a wrong clock from renewing on every check.
const MIN_RENEW_GAP_MS = 5 * 60 * 1000;

/**
 * Renews the 1-hour Supabase token in the background, before it expires. Otherwise the
 * first report after an hour fails, waits for two server calls, and is sent again.
 */
export function useKeepSupabaseTokenFresh(
  session: AuthSession | null,
  saveSession: (session: AuthSession) => Promise<void>,
): void {
  const sessionRef = useRef(session);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  const signedInUserId = session?.user.id ?? null;
  useEffect(() => {
    if (signedInUserId === null) return;
    let active = true;
    let renewing = false;
    let lastRenewedAt = 0;

    const renewIfNeeded = async () => {
      const current = sessionRef.current;
      if (!current || renewing || Date.now() - lastRenewedAt < MIN_RENEW_GAP_MS) return;
      const expiresAt = getJwtExpiryMs(current.supabase_access_token);
      if (expiresAt === null || expiresAt - Date.now() > RENEW_BEFORE_EXPIRY_MS) return;

      renewing = true;
      try {
        const renewed = await refreshSupabaseSession(current);
        const latest = sessionRef.current;
        if (!active || !latest) return;
        // Keep profile changes made while the renewal was running.
        await saveSession({
          ...latest,
          access: renewed.access,
          refresh: renewed.refresh,
          supabase_access_token: renewed.supabase_access_token,
        });
        lastRenewedAt = Date.now();
      } catch {
        // Offline or server busy: the next check tries again, and submitting still renews.
      } finally {
        renewing = false;
      }
    };

    void renewIfNeeded();
    const interval = setInterval(() => void renewIfNeeded(), CHECK_INTERVAL_MS);
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') void renewIfNeeded();
    });
    return () => {
      active = false;
      clearInterval(interval);
      appState.remove();
    };
  }, [signedInUserId, saveSession]);
}
