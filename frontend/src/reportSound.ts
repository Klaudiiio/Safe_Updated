// Sound for a new incident report. To change it, put another .mp3 or .wav in this site's
// public folder and write its name here. If it cannot be played, the siren below is used.
const SOUND_FILE = '/mixkit-classic-alarm-995.wav';
const MAX_FILE_S = 10;

// Emergency siren: high and low tones in turn, about 3 seconds.
const HIGH_HZ = 1400;
const LOW_HZ = 900;
const TONE_S = 0.25;
const TONE_COUNT = 12;
const VOLUME = 0.9;
// Reports arriving together share one siren.
const MIN_GAP_MS = 3000;
// A siren the browser held back for longer than this is no longer about a new report.
const MAX_WAIT_MS = 60 * 1000;

let context: AudioContext | null = null;
let lastPlayedAt = 0;
let waiting = false;
let soundFile: Promise<AudioBuffer | null> | null = null;
const announcedReports = new Set<string>();

function getContext(): AudioContext | null {
  try {
    context ??= new AudioContext();
    return context;
  } catch {
    return null;
  }
}

/** The site's own sound, or null when there is none or it cannot be played. */
function loadSoundFile(audio: AudioContext): Promise<AudioBuffer | null> {
  soundFile ??= fetch(SOUND_FILE)
    .then((response) => (response.ok ? response.arrayBuffer() : Promise.reject(new Error('No sound file'))))
    .then((data) => audio.decodeAudioData(data))
    .catch(() => null);
  return soundFile;
}

function playFile(audio: AudioContext, sound: AudioBuffer) {
  const player = audio.createBufferSource();
  player.buffer = sound;
  player.connect(audio.destination);
  player.start(0, 0, MAX_FILE_S);
}

function playSiren(audio: AudioContext) {
  const start = audio.currentTime + 0.02;
  const end = start + TONE_COUNT * TONE_S;

  const volume = audio.createGain();
  volume.gain.setValueAtTime(0, start);
  volume.gain.linearRampToValueAtTime(VOLUME, start + 0.01);
  volume.gain.setValueAtTime(VOLUME, end - 0.05);
  volume.gain.linearRampToValueAtTime(0, end);
  volume.connect(audio.destination);

  // A square wave is harsh and carries well, also on small laptop speakers.
  const siren = audio.createOscillator();
  siren.type = 'square';
  for (let index = 0; index < TONE_COUNT; index += 1) {
    siren.frequency.setValueAtTime(index % 2 === 0 ? HIGH_HZ : LOW_HZ, start + index * TONE_S);
  }
  siren.connect(volume);
  siren.start(start);
  siren.stop(end);
}

/** Browsers allow sound only after a click or key press on the page; call this on one. */
export function unlockReportSound() {
  const audio = getContext();
  if (audio?.state === 'suspended') void audio.resume().catch(() => {});
}

/** Reports whether the browser is still holding sound back, now and on every change. */
export function watchReportSound(onChange: (blocked: boolean) => void): () => void {
  const audio = getContext();
  if (!audio) return () => {};
  const report = () => onChange(audio.state !== 'running');
  audio.addEventListener('statechange', report);
  void audio.resume().catch(() => {});
  // Ready before the first report arrives.
  void loadSoundFile(audio);
  // Where sound is allowed it starts within a moment, so do not report "blocked" too early.
  const timer = window.setTimeout(report, 1000);
  return () => {
    window.clearTimeout(timer);
    audio.removeEventListener('statechange', report);
  };
}

/** Plays the sound once per report, however many times the report is announced. */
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
    .then(() => loadSoundFile(audio))
    .then((sound) => {
      if (Date.now() - requestedAt > MAX_WAIT_MS) return;
      lastPlayedAt = Date.now();
      if (sound) playFile(audio, sound);
      else playSiren(audio);
    })
    .catch(() => {})
    .finally(() => {
      waiting = false;
    });
}
