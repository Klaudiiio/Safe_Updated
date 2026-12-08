import { usePathname, useRouter } from 'expo-router';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from 'react';
import { Keyboard, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useAuth } from '../auth/AuthContext';

/** No touch or typing for this long → ask whether someone is still using the kiosk. */
export const KIOSK_IDLE_TIMEOUT_MS = 10_000;
/** How long the "Are you still there?" prompt stays before the kiosk resets. */
export const KIOSK_IDLE_PROMPT_SECONDS = 5;
/** A clean, untouched dashboard shows the idle screen (clock, temperature, hotlines) after this long. */
export const KIOSK_SCREENSAVER_TIMEOUT_MS = 60 * 1000;

const DASHBOARD_PATHS = new Set(['/tabs', '/tabs/index']);
const isDashboardPath = (path: string) => DASHBOARD_PATHS.has(path.replace(/\/+$/, '') || '/');

interface IdleTimerContextValue {
  /** Call on any user interaction (touch, typing) to restart the idle countdown. */
  registerActivity: () => void;
  /** Mark that the dashboard has something open or filled in that a reset should clear. */
  setDashboardDirty: (dirty: boolean) => void;
  /** Pause idle tracking for a reason (e.g. a report is being submitted). */
  setIdleBlocked: (reason: string, blocked: boolean) => void;
  /** Increases every time the kiosk resets itself; screens clear their state when it changes. */
  resetCount: number;
  /** True while the dashboard idle screen is showing. */
  screensaverVisible: boolean;
  /** Hide the idle screen (any touch on it calls this). */
  wakeFromScreensaver: () => void;
}

const IdleTimerContext = createContext<IdleTimerContextValue | null>(null);

export function IdleTimerProvider({ children }: PropsWithChildren) {
  const { isKioskMode, session } = useAuth();
  const pathname = usePathname();
  const router = useRouter();

  const lastActivityRef = useRef(Date.now());
  const blockersRef = useRef(new Set<string>());
  const [blockedCount, setBlockedCount] = useState(0);
  const [dashboardDirty, setDashboardDirty] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [promptVisible, setPromptVisible] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(KIOSK_IDLE_PROMPT_SECONDS);
  const [resetCount, setResetCount] = useState(0);
  const [screensaverVisible, setScreensaverVisible] = useState(false);

  const registerActivity = useCallback(() => {
    lastActivityRef.current = Date.now();
  }, []);

  const setIdleBlocked = useCallback((reason: string, blocked: boolean) => {
    const blockers = blockersRef.current;
    const had = blockers.has(reason);
    if (blocked && !had) blockers.add(reason);
    else if (!blocked && had) blockers.delete(reason);
    else return;
    lastActivityRef.current = Date.now();
    setBlockedCount(blockers.size);
  }, []);

  // Typing does not produce touch events, so an open keyboard counts as activity.
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => {
      setKeyboardVisible(true);
      lastActivityRef.current = Date.now();
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      setKeyboardVisible(false);
      lastActivityRef.current = Date.now();
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  // Only watch for idleness when there is something to return from: another tab,
  // or an open/filled-in form on the dashboard. A clean dashboard is left alone.
  const awayFromDashboard = !isDashboardPath(pathname);
  const tracking =
    isKioskMode &&
    Boolean(session) &&
    pathname.startsWith('/tabs') &&
    (awayFromDashboard || dashboardDirty) &&
    !keyboardVisible &&
    blockedCount === 0;

  // Any change in what is being tracked counts as fresh activity.
  useEffect(() => {
    lastActivityRef.current = Date.now();
    if (!tracking) setPromptVisible(false);
  }, [tracking, pathname]);

  useEffect(() => {
    if (!tracking || promptVisible) return;
    const timer = setInterval(() => {
      if (Date.now() - lastActivityRef.current >= KIOSK_IDLE_TIMEOUT_MS) {
        setSecondsLeft(KIOSK_IDLE_PROMPT_SECONDS);
        setPromptVisible(true);
      }
    }, 500);
    return () => clearInterval(timer);
  }, [tracking, promptVisible]);

  // The idle screen: only on a clean dashboard with nothing open, no keyboard and
  // nothing blocking (a report being sent or an earthquake alert hides it).
  const screensaverAllowed =
    isKioskMode &&
    Boolean(session) &&
    isDashboardPath(pathname) &&
    !dashboardDirty &&
    !keyboardVisible &&
    blockedCount === 0;

  useEffect(() => {
    if (!screensaverAllowed) {
      setScreensaverVisible(false);
      return;
    }
    if (screensaverVisible) return;
    const timer = setInterval(() => {
      if (Date.now() - lastActivityRef.current >= KIOSK_SCREENSAVER_TIMEOUT_MS) {
        setScreensaverVisible(true);
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [screensaverAllowed, screensaverVisible]);

  const wakeFromScreensaver = useCallback(() => {
    lastActivityRef.current = Date.now();
    setScreensaverVisible(false);
  }, []);

  const returnToDashboard = useCallback(() => {
    setPromptVisible(false);
    Keyboard.dismiss();
    setResetCount((count) => count + 1);
    lastActivityRef.current = Date.now();
    if (!isDashboardPath(pathname)) router.navigate('/tabs');
  }, [pathname, router]);

  useEffect(() => {
    if (!promptVisible) return;
    if (secondsLeft <= 0) {
      returnToDashboard();
      return;
    }
    const timer = setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [promptVisible, secondsLeft, returnToDashboard]);

  const stillHere = useCallback(() => {
    setPromptVisible(false);
    lastActivityRef.current = Date.now();
  }, []);

  const value = useMemo(
    () => ({
      registerActivity,
      setDashboardDirty,
      setIdleBlocked,
      resetCount,
      screensaverVisible,
      wakeFromScreensaver,
    }),
    [registerActivity, setIdleBlocked, resetCount, screensaverVisible, wakeFromScreensaver],
  );

  return (
    <IdleTimerContext.Provider value={value}>
      {/* onTouchStart sees every touch on the main screen without blocking it. */}
      <View style={styles.flex} onTouchStart={registerActivity}>
        {children}
      </View>

      <Modal visible={promptVisible} transparent animationType="fade" onRequestClose={stillHere}>
        <View style={styles.overlay}>
          <View style={styles.card}>
            <Text style={styles.title}>Are you still there?</Text>
            <Text style={styles.body}>
              The kiosk will return to the dashboard in{' '}
              <Text style={styles.seconds}>{Math.max(secondsLeft, 0)}</Text>
              {secondsLeft === 1 ? ' second' : ' seconds'}.
            </Text>
            <TouchableOpacity
              style={styles.primaryButton}
              onPress={stillHere}
              accessibilityRole="button"
              accessibilityLabel="I am still using the kiosk"
            >
              <Text style={styles.primaryButtonText}>Yes, I&apos;m still here</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.secondaryButton}
              onPress={returnToDashboard}
              accessibilityRole="button"
              accessibilityLabel="Return to the kiosk dashboard now"
            >
              <Text style={styles.secondaryButtonText}>Return to dashboard</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </IdleTimerContext.Provider>
  );
}

const NOOP_CONTEXT: IdleTimerContextValue = {
  registerActivity: () => {},
  setDashboardDirty: () => {},
  setIdleBlocked: () => {},
  resetCount: 0,
  screensaverVisible: false,
  wakeFromScreensaver: () => {},
};

export function useIdleTimer(): IdleTimerContextValue {
  return useContext(IdleTimerContext) ?? NOOP_CONTEXT;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 24,
    alignItems: 'center',
  },
  title: { fontSize: 22, fontWeight: '800', color: '#000000', marginBottom: 8, textAlign: 'center' },
  body: { fontSize: 15, color: '#475569', textAlign: 'center', marginBottom: 20, lineHeight: 22 },
  seconds: { fontWeight: '800', color: '#DC2626' },
  primaryButton: {
    width: '100%',
    backgroundColor: '#0284C7',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
    marginBottom: 10,
  },
  primaryButtonText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  secondaryButton: { width: '100%', paddingVertical: 12, alignItems: 'center' },
  secondaryButtonText: { color: '#0284C7', fontSize: 15, fontWeight: '600' },
});
