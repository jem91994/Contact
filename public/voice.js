// Recording and playing voice clues.
//
// Phones disagree about audio formats: what Chrome records, an older iPhone may
// not play. So each recording is turned into plain WAV, which everything plays.

export const MAX_SECONDS = 15;
const RATE = 22050;
const BARS = 32;

/** Null when recording should work, or a sentence saying why it won't. */
export function whyNoRecording() {
  if (!window.isSecureContext) return 'Voice clues need a secure address (https). They work on the computer running the game, and on phones once it’s hosted.';
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return 'This browser can’t record. Type your clue instead.';
  return null;
}

/** Starts the microphone. Returns { finish, cancel }. onLevel gets 0 to 1, many times a second. */
export async function record({ onLevel, onLimit }) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (error) {
    throw new Error(error.name === 'NotFoundError' ? 'No microphone found. Type your clue instead.' : 'The microphone is blocked. Allow it in your browser’s settings for this page.');
  }

  const context = new AudioContext();
  context.resume(); // iPhones start it paused
  const meter = context.createAnalyser();
  meter.fftSize = 512;
  context.createMediaStreamSource(stream).connect(meter);
  const wave = new Float32Array(meter.fftSize);
  // Safari is happiest with mp4, everyone else with webm.
  const formats = /apple/i.test(navigator.vendor) ? ['audio/mp4', 'audio/webm;codecs=opus'] : ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];
  const type = formats.find((t) => MediaRecorder.isTypeSupported(t));
  const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  const parts = [];
  recorder.ondataavailable = ({ data }) => data.size && parts.push(data);

  const started = performance.now();
  let frame = requestAnimationFrame(function watch() {
    meter.getFloatTimeDomainData(wave);
    const seconds = (performance.now() - started) / 1000;
    onLevel(Math.min(1, loudness(wave, 0, wave.length) * 5), seconds);
    if (seconds >= MAX_SECONDS) onLimit();
    else frame = requestAnimationFrame(watch);
  });
  recorder.start();

  const stop = () => new Promise((resolve) => {
    cancelAnimationFrame(frame);
    recorder.onstop = () => {
      stream.getTracks().forEach((track) => track.stop());
      resolve(new Blob(parts, { type: recorder.mimeType }));
    };
    if (recorder.state === 'inactive') recorder.onstop();
    else recorder.stop();
  });

  return {
    async cancel() {
      await stop();
      context.close();
    },
    async finish() {
      const blob = await stop();
      const seconds = (performance.now() - started) / 1000;
      try {
        const clip = await toWav(context, blob, seconds);
        if (clip.seconds < 0.4) throw new Error('That was too short. Tap the microphone, talk, then tap stop.');
        return { ...clip, url: URL.createObjectURL(clip.blob) };
      } finally {
        context.close();
      }
    },
  };
}

async function toWav(context, blob, seconds) {
  let sound;
  try {
    sound = await context.decodeAudioData(await blob.arrayBuffer());
  } catch {
    // Can't be converted here: send it as it was recorded.
    return { blob, type: blob.type.split(';')[0], seconds, bars: Array(BARS).fill(40) };
  }
  const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(sound.duration * RATE)), RATE);
  const source = offline.createBufferSource();
  source.buffer = sound;
  source.connect(offline.destination);
  source.start();
  const samples = (await offline.startRendering()).getChannelData(0);

  const step = Math.floor(samples.length / BARS) || 1;
  const levels = Array.from({ length: BARS }, (_, i) => loudness(samples, i * step, Math.min(samples.length, (i + 1) * step)));
  const loudest = Math.max(...levels, 0.01);
  return {
    blob: new Blob([wavFile(samples)], { type: 'audio/wav' }),
    type: 'audio/wav',
    seconds: samples.length / RATE,
    bars: levels.map((level) => Math.round(Math.sqrt(level / loudest) * 100)),
  };
}

function loudness(samples, from, to) {
  let total = 0;
  for (let i = from; i < to; i++) total += samples[i] * samples[i];
  return Math.sqrt(total / Math.max(1, to - from));
}

function wavFile(samples) {
  const data = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at, string) => [...string].forEach((c, i) => data.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  data.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVEfmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true); // plain PCM
  data.setUint16(22, 1, true); // one channel
  data.setUint32(24, RATE, true);
  data.setUint32(28, RATE * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  text(36, 'data');
  data.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => data.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  return data.buffer;
}

export async function upload(clip, { code, token }) {
  let response;
  try {
    response = await fetch(`/voice/${code}`, {
      method: 'POST',
      headers: { 'Content-Type': clip.type, 'X-Seat': token, 'X-Clip': JSON.stringify({ seconds: clip.seconds, bars: clip.bars }) },
      body: clip.blob,
    });
  } catch {
    throw new Error('The recording didn’t send. Check your connection and try again.');
  }
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(answer.error ?? 'The recording didn’t send. Try again.');
  return answer.id;
}

// ---------------------------------------------------------------- playing, one at a time

const speaker = new Audio();
let playing = null; // { url, update }

// iPhones only let a page start sound by itself through a player that a tap has
// already started once, so the first tap anywhere plays a moment of silence.
addEventListener('click', () => {
  if (playing) return;
  speaker.src = URL.createObjectURL(new Blob([wavFile(new Float32Array(200))], { type: 'audio/wav' }));
  speaker.play().catch(() => {});
}, { once: true });

export function togglePlay(url, update) {
  if (playing?.url === url) stopPlaying();
  else playClip(url, update);
}

export function playClip(url, update) {
  stopPlaying();
  playing = { url, update };
  speaker.src = url;
  speaker.play().catch(() => stopPlaying());
  requestAnimationFrame(function follow() {
    if (playing?.url !== url) return;
    update(speaker.duration ? speaker.currentTime / speaker.duration : 0.001);
    requestAnimationFrame(follow);
  });
}

export function stopPlaying() {
  speaker.pause();
  playing?.update(0);
  playing = null;
}

speaker.onended = stopPlaying;
