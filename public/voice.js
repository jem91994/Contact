// Recording and playing voice clues.
//
// Phones disagree about audio formats, and some browsers' own recorders hand back an
// empty file. So the sound is copied straight from the microphone and saved as plain
// WAV, which everything plays. The browser's recorder runs alongside as a spare.

export const MAX_SECONDS = 15;
const RATE = 24000; // samples a second, or thereabouts: plenty for a voice
const BARS = 32;

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Null when recording should work, or a sentence saying why it won't. */
export function whyNoRecording() {
  if (!window.isSecureContext) return 'Voice clues need a secure address (https). They work on the computer running the game, and on phones once it’s hosted.';
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) return 'This browser can’t record. Type your clue instead.';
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
  const microphone = context.createMediaStreamSource(stream);
  const meter = context.createAnalyser();
  meter.fftSize = 512;
  microphone.connect(meter);
  const wave = new Float32Array(meter.fftSize);
  const tape = copySound(context, microphone);
  const spare = startSpare(stream);
  // Phones take a moment to wake the microphone. Don't say it's recording until it is.
  await Promise.race([tape.started, wait(1000)]);

  const started = performance.now();
  let frame = requestAnimationFrame(function watch() {
    meter.getFloatTimeDomainData(wave);
    const seconds = (performance.now() - started) / 1000;
    onLevel(Math.min(1, loudness(wave, 0, wave.length) * 5), seconds);
    if (seconds >= MAX_SECONDS) onLimit();
    else frame = requestAnimationFrame(watch);
  });

  async function stop() {
    cancelAnimationFrame(frame);
    const sound = tape.stop();
    const file = await spare.stop();
    stream.getTracks().forEach((track) => track.stop());
    return { sound, file };
  }

  return {
    async cancel() {
      await stop();
      context.close();
    },
    async finish() {
      const seconds = (performance.now() - started) / 1000;
      await wait(150); // the last word is still on its way in
      const { sound, file } = await stop();
      try {
        if (seconds < 0.4) throw new Error('That was too short. Tap the microphone, talk, then tap stop.');
        const clip = await toClip(context, sound, file, seconds);
        return { ...clip, url: URL.createObjectURL(clip.blob) };
      } finally {
        context.close();
      }
    },
  };
}

/** Keeps a copy of everything the microphone hears. */
function copySound(context, microphone) {
  const pieces = [];
  let begin;
  const started = new Promise((resolve) => { begin = resolve; });
  // An old-fashioned way to do it, but it works in every browser with nothing extra to load.
  const copier = context.createScriptProcessor?.(4096, 1, 1);
  if (copier) {
    copier.onaudioprocess = ({ inputBuffer }) => {
      pieces.push(inputBuffer.getChannelData(0).slice());
      begin();
    };
    microphone.connect(copier);
    copier.connect(context.destination); // it only runs if it leads somewhere. It plays nothing.
  }
  return {
    started,
    stop() {
      copier?.disconnect();
      const whole = new Float32Array(pieces.reduce((total, piece) => total + piece.length, 0));
      let at = 0;
      for (const piece of pieces) {
        whole.set(piece, at);
        at += piece.length;
      }
      return whole;
    },
  };
}

/** The browser's own recorder, in case the copy comes out empty. Its stop() gives a file, or null. */
function startSpare(stream) {
  try {
    // Safari is happiest with mp4, everyone else with webm.
    const formats = /apple/i.test(navigator.vendor) ? ['audio/mp4', 'audio/webm;codecs=opus'] : ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];
    const type = formats.find((t) => MediaRecorder.isTypeSupported(t));
    const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const parts = [];
    recorder.ondataavailable = ({ data }) => data.size && parts.push(data);
    recorder.start(500); // in pieces, so a hiccup at the end can't lose the lot
    return {
      stop: () => new Promise((resolve) => {
        const done = () => resolve(parts.length ? new Blob(parts, { type: recorder.mimeType }) : null);
        recorder.onstop = done;
        if (recorder.state === 'inactive') done();
        else recorder.stop();
        setTimeout(done, 1500); // some never say they've stopped
      }),
    };
  } catch {
    return { stop: async () => null };
  }
}

/** Turns whichever recording worked into { blob, type, seconds, bars }. */
async function toClip(context, sound, file, seconds) {
  // Did it work? It should be about the right length, and not dead silent.
  const worked = (samples) => samples.length / context.sampleRate > seconds / 2 && samples.some((s) => Math.abs(s) > 0.002);
  let samples = sound;
  if (!worked(samples) && file) {
    try {
      samples = (await context.decodeAudioData(await file.arrayBuffer())).getChannelData(0);
    } catch {
      // Can't be converted here: send it as it was recorded.
      return { blob: file, type: file.type.split(';')[0], seconds, bars: Array(BARS).fill(40) };
    }
  }
  if (!worked(samples)) throw new Error('Your microphone didn’t pick anything up. Try again, or type your clue.');

  const { rate, voice } = thinOut(samples, context.sampleRate);
  const step = Math.floor(voice.length / BARS) || 1;
  const levels = Array.from({ length: BARS }, (_, i) => loudness(voice, i * step, Math.min(voice.length, (i + 1) * step)));
  const loudest = Math.max(...levels, 0.01);
  return {
    blob: new Blob([wavFile(voice, rate)], { type: 'audio/wav' }),
    type: 'audio/wav',
    seconds: voice.length / rate,
    bars: levels.map((level) => Math.round(Math.sqrt(level / loudest) * 100)),
  };
}

/** Averages neighbouring samples until there are only as many as a voice needs. */
function thinOut(samples, rate) {
  const every = Math.max(1, Math.round(rate / RATE));
  const voice = new Float32Array(Math.floor(samples.length / every));
  for (let i = 0; i < voice.length; i++) {
    for (let j = 0; j < every; j++) voice[i] += samples[i * every + j] / every;
  }
  return { rate: Math.round(rate / every), voice };
}

function loudness(samples, from, to) {
  let total = 0;
  for (let i = from; i < to; i++) total += samples[i] * samples[i];
  return Math.sqrt(total / Math.max(1, to - from));
}

function wavFile(samples, rate = RATE) {
  const data = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at, string) => [...string].forEach((c, i) => data.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  data.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVEfmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true); // plain PCM
  data.setUint16(22, 1, true); // one channel
  data.setUint32(24, rate, true);
  data.setUint32(28, rate * 2, true);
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
      body: await clip.blob.arrayBuffer(), // the bytes themselves: iPhones can send a Blob as nothing at all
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
