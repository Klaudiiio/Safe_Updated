export const NO_CONNECTION_MESSAGE = 'No connection. Check your internet and try again.';
export const NOT_AVAILABLE_MESSAGE = 'SAFE is not available right now. Please try again in a few minutes.';
const SESSION_EXPIRED_MESSAGE = 'Your session has expired. Please sign in again.';
const TOO_MANY_TRIES_MESSAGE = 'Too many attempts. Please wait a moment and try again.';

const PROBE_TIMEOUT_MS = 4000;
/** A request without its own limit is given up on after this long. */
const REQUEST_TIMEOUT_MS = 45000;
const RECENT_SERVER_ERROR_MS = 3000;

let safeIsDown = false;
let lastServerErrorAt = 0;
let runningCheck: Promise<void> | null = null;

/** True when this site's own address answers: the internet works, so the problem is SAFE. */
async function internetWorks(): Promise<boolean> {
  if (!navigator.onLine) return false;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    await fetch(`/?connection-check=${Date.now()}`, {
      method: 'HEAD',
      cache: 'no-store',
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

/** Works out why a request failed, so friendlyError() can say which one it is. */
export function diagnoseConnection(): Promise<void> {
  if (!runningCheck) {
    runningCheck = internetWorks()
      .then((works) => {
        safeIsDown = works;
      })
      .finally(() => {
        runningCheck = null;
      });
  }
  return runningCheck;
}

/** fetch() that gives up on a stuck request and notes why a request failed. */
export async function trackedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(input, { ...init, signal: init?.signal ?? controller.signal });
    if (response.status >= 500) lastServerErrorAt = Date.now();
    return response;
  } catch (error) {
    // Cancelled on purpose, or timed out: the caller knows which one it was.
    if (!init?.signal?.aborted) await diagnoseConnection();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

const CONNECTION_PROBLEM =
  /failed to fetch|network request failed|networkerror|load failed|could not reach|failed to connect|timed? ?out|too long|aborted|canceled|cancelled/i;
const SERVER_PROBLEM =
  /\((http )?5\d\d\)|http 5\d\d|status 5\d\d|server error(?!: 4)|not answering|unexpected (token|response|end of)|(incomplete|invalid) [\w ]*(response|list)|returned an? (incomplete|invalid)|not set\b|settings are missing|not (configured|initialized)|configuration is missing/i;
const TOO_MANY_TRIES = /\((http )?429\)|throttled|too many requests/i;
const SESSION_PROBLEM =
  /\bjwt\b|session (has )?expired|session missing|(access|refresh|refreshed|authentication|supabase) token|refreshed admin session|token (is )?(missing|expired|invalid|not valid)|credentials were not provided/i;
const TECHNICAL =
  /supabase|django|fetch|https?|connection ?pool|exception|json|postgre|pgrst|\brls\b|row.level|\brpc\b|\bapi\b|endpoint|backend|database|server|schema|constraint|violates|null value|undefined|expo|native|call to function|signed url|attachment path|\(\d{3}\)|status \d{3}|request failed/i;

/** Turns any error into words for the person using SAFE, without technical terms. */
export function friendlyError(error: unknown, fallback: string): string {
  const message =
    typeof error === 'string'
      ? error.trim()
      : error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message.trim()
        : '';

  if (!message) return fallback;
  if (CONNECTION_PROBLEM.test(message)) {
    return safeIsDown ? NOT_AVAILABLE_MESSAGE : NO_CONNECTION_MESSAGE;
  }
  if (TOO_MANY_TRIES.test(message)) return TOO_MANY_TRIES_MESSAGE;
  if (SERVER_PROBLEM.test(message)) return NOT_AVAILABLE_MESSAGE;
  if (SESSION_PROBLEM.test(message)) return SESSION_EXPIRED_MESSAGE;
  if (TECHNICAL.test(message)) {
    return Date.now() - lastServerErrorAt < RECENT_SERVER_ERROR_MS ? NOT_AVAILABLE_MESSAGE : fallback;
  }
  return message;
}
