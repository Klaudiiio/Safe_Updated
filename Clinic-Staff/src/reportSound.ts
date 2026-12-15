// Short two-part chime for a new incident report (about 1.3 seconds).
const NOTES_HZ = [880, 1175, 1568];
const NOTE_GAP_S = 0.13;
const REPEAT_AFTER_S = 0.6;
const NOTE_LENGTH_S = 0.28;
// Reports arriving together share one chime.
const MIN_GAP_MS = 1500;
// A chime the browser held back for longer than this is no longer about a new report.
const MAX_WAIT_MS = 60 * 1000;

let context: AudioContext | null = null;
let lastPlayedAt = 0;
let waiting = false;
const announcedReports = new Set<string>();

function getContext(): AudioContext | null {
  try {
    context ??= new AudioContext();
    return context;
  } catch {
    return null;
  }
}

function playChime(audio: AudioContext) {
  const volume = audio.createGain();
  volume.gain.value = 0.6;
  volume.connect(audio.destination);

  for (const start of [0, REPEAT_AFTER_S]) {
    NOTES_HZ.forEach((frequency, index) => {
      const at = audio.currentTime + 0.02 + start + index * NOTE_GAP_S;
      const tone = audio.createOscillator();
      const fade = audio.createGain();
      tone.type = 'triangle';
      tone.frequency.value = frequency;
      fade.gain.setValueAtTime(0.0001, at);
      fade.gain.exponentialRampToValueAtTime(1, at + 0.015);
      fade.gain.exponentialRampToValueAtTime(0.0001, at + NOTE_LENGTH_S);
      tone.connect(fade).connect(volume);
      tone.start(at);
      tone.stop(at + NOTE_LENGTH_S + 0.02);
    });
  }
}

/** Browsers allow sound only after a click or key press on the page; call this on one. */
export function unlockReportSound() {
  const audio = getContext();
  if (audio?.state === 'suspended') void audio.resume().catch(() => {});
}

/** Plays the chime once per report, however many times the report is announced. */
export function playReportSound(incidentId: string | number) {
  const key = String(incidentId);
  if (announcedReports.has(key)) return;
  announcedReports.add(key);

  const audio = getContext();
  const requestedAt = Date.now();
  if (!audio || waiting || requestedAt - lastPlayedAt < MIN_GAP_MS) return;

  waiting = true;
  // Without a click yet, resume() waits for unlockReportSound().
  audio
    .resume()
    .then(() => {
      if (Date.now() - requestedAt > MAX_WAIT_MS) return;
      lastPlayedAt = Date.now();
      playChime(audio);
    })
    .catch(() => {})
    .finally(() => {
      waiting = false;
    });
}
