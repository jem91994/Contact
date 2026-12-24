// Every sound is made on the spot, so there are no audio files to load.
// Contact is two notes sliding into one; a miss is one note splitting in two.

import { remembered } from './net.js';

let audio = null;
let muted = remembered.muted();

export const isMuted = () => muted;

export function setMuted(next) {
  muted = next;
  remembered.saveMuted(next);
}

// Browsers only allow sound after a tap or key press.
for (const event of ['pointerdown', 'keydown']) addEventListener(event, wake, { passive: true });

function wake() {
  audio ??= window.AudioContext ? new AudioContext() : null;
  if (audio && audio.state !== 'running') audio.resume(); // phones pause it after a lock or a call
}

function note({ from, to = from, at = 0, length = 0.2, volume = 0.16, shape = 'triangle' }) {
  const start = audio.currentTime + at;
  const tone = audio.createOscillator();
  const level = audio.createGain();
  tone.type = shape;
  tone.frequency.setValueAtTime(from, start);
  if (to !== from) tone.frequency.exponentialRampToValueAtTime(to, start + length * 0.7);
  level.gain.setValueAtTime(0.0001, start);
  level.gain.exponentialRampToValueAtTime(volume, start + 0.012);
  level.gain.exponentialRampToValueAtTime(0.0001, start + length);
  tone.connect(level).connect(audio.destination);
  tone.start(start);
  tone.stop(start + length + 0.02);
}

const sounds = {
  clue: () => note({ from: 520, to: 660, length: 0.09, volume: 0.07 }),
  contact: () => {
    note({ from: 330, length: 0.14 });
    note({ from: 495, at: 0.1, length: 0.18 });
  },
  not: () => note({ from: 220, to: 150, length: 0.13, volume: 0.2 }),
  tick: (left) => note({ from: 440 + (5 - Math.min(5, left)) * 45, length: 0.09, volume: 0.2 }),
  match: () => {
    note({ from: 392, to: 587, length: 0.5 });
    note({ from: 880, to: 587, length: 0.5 });
    note({ from: 1175, at: 1.6, length: 0.35, volume: 0.1 });
  },
  miss: () => {
    note({ from: 440, to: 311, length: 0.45 });
    note({ from: 440, to: 554, length: 0.45, volume: 0.08 });
  },
  block: () => {
    note({ from: 150, to: 45, length: 0.38, volume: 0.5, shape: 'sine' });
    note({ from: 95, to: 60, length: 0.16, volume: 0.2, shape: 'square' });
  },
  cracked: () => {
    note({ from: 392, to: 587, length: 0.5 });
    note({ from: 880, to: 587, length: 0.5 });
    [587, 740, 880, 1175].forEach((from, i) => note({ from, at: 0.55 + i * 0.11, length: 0.5, volume: 0.13 }));
  },
  final: () => {
    [392, 494, 587, 784].forEach((from, i) => note({ from, at: i * 0.16, length: 0.3, volume: 0.16 }));
    [784, 988, 1175].forEach((from) => note({ from, at: 0.72, length: 1.1, volume: 0.1 }));
  },
  spin: () => note({ from: 700, length: 0.04, volume: 0.06, shape: 'square' }),
};

export function play(name, detail) {
  if (muted || audio?.state !== 'running') return;
  sounds[name]?.(detail);
}

export function buzz(pattern) {
  if (!muted) navigator.vibrate?.(pattern);
}
