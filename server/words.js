// Everything the game knows about words: spelling, typo correction, and when two
// typed words count as the same word. It never sees anyone's secret word, so a
// correction can't leak a hint.

import { readFileSync } from 'node:fs';

export const MAX_WORD = 24;

// ---------------------------------------------------------------- dictionary

// words.txt holds one word per line followed by a digit: 1 is the most common,
// 7 the rarest, 8 and 9 are names and places. 0 is a rude word: real, but the game
// never suggests it. "colour1=color" marks a variant spelling of the same word.
//
// rare-words.txt holds the rest of a tournament dictionary. Those are real words too,
// but so unusual that a slip of the thumb is likelier, so check() asks first when a
// common word is close.
const NAME_TIER = 8;
const words = [];
const tiers = [];
const index = new Map();
const variants = new Map();

function add(word, tier) {
  if (index.has(word)) return;
  index.set(word, words.length);
  words.push(word);
  tiers.push(tier);
}

for (const line of read('./words.txt')) {
  const [head, standard] = line.split('=');
  const word = head.slice(0, -1).toUpperCase();
  add(word, Number(head.slice(-1)));
  if (standard) variants.set(word, standard.toUpperCase());
}
for (const line of read('./extra-words.txt')) {
  if (line.startsWith('#')) continue;
  const [word, standard] = line.split('=').map(normalise);
  if (!word) continue;
  const isName = /^\p{Lu}/u.test(line.trim());
  add(word, isName ? 9 : 5);
  // Your own list has the last word on what's ordinary.
  if (!isName) tiers[index.get(word)] = Math.min(tiers[index.get(word)], NAME_TIER - 1);
  if (standard) variants.set(word, standard);
}
const rare = new Set(read('./rare-words.txt').map((word) => word.toUpperCase()));

function read(file) {
  return readFileSync(new URL(file, import.meta.url), 'utf8').split(/\r?\n/).filter(Boolean);
}

const sounds = words.map(soundOf);
const masks = Int32Array.from(words, letterMask);
const soundMasks = Int32Array.from(sounds, letterMask);
const byLetter = new Map();
words.forEach((word, i) => {
  if (!tiers[i]) return; // rude: never suggested
  if (!byLetter.has(word[0])) byLetter.set(word[0], []);
  byLetter.get(word[0]).push(i);
});

/** Letters only, upper case: "Crème brûlée" -> "CREMEBRULEE". */
export function normalise(raw) {
  return String(raw ?? '')
    .normalize('NFD')
    .toUpperCase()
    .replace(/[^A-Z]/g, '');
}

/** A word or name the game knows well enough not to ask about. */
export const isKnown = (word) => index.has(word);

/** An ordinary dictionary word: not a name, not a phrase, and not made up. */
export const isReal = (word) => (index.has(word) ? tiers[index.get(word)] < NAME_TIER : rare.has(word));

// ---------------------------------------------------------------- checking a typed word

/**
 * Looks at what someone typed before it is submitted.
 *   { word }                              fine as it is, so just use it
 *   { typed, best, others, keep, real }   probably a typo, so ask first
 *   { wrongStart: true }                  doesn't start with the revealed letters
 * `best` is null when nothing is close. `keep` says whether the typed word could
 * be used as it stands, and `real` whether it's in the dictionary.
 * With `realOnly`, names, phrases and made-up words won't do.
 */
export function check(raw, prefix = '', { realOnly = false } = {}) {
  const typed = normalise(raw);
  const fits = typed.startsWith(prefix);
  const real = isReal(typed);
  if (fits && (realOnly ? isKnown(typed) && real : isListed(raw))) return { word: typed };
  if (!fits && isKnown(typed)) return { wrongStart: true };

  const [best = null, ...others] = suggest(typed, prefix, { realOnly });
  if (!fits && !best) return { wrongStart: true };
  if (fits && !best && real) return { word: typed }; // unusual, but nothing it could be a typo of
  return { typed, best, others, keep: fits && (real || !realOnly), real };
}

/** Would this go through without a question? True for words, names, and phrases made of them. */
export const isListed = (raw) => isKnown(normalise(raw)) || isCompound(raw);

// "ice cream" and "t-shirt" are fine even though ICECREAM isn't in the list.
function isCompound(raw) {
  const parts = String(raw).trim().split(/[\s-]+/).map(normalise).filter(Boolean);
  return parts.length > 1 && parts.every((part) => part.length === 1 || isKnown(part));
}

// How much a less common word is held back when several are equally close.
const RARITY = [0, 0, 0.05, 0.15, 0.3, 0.45, 0.65, 0.85, 0.6, 0.8];

/** The closest dictionary words to a typo, best first. */
export function suggest(typed, prefix = '', { limit = 3, realOnly = false } = {}) {
  const n = typed.length;
  if (n < 2) return [];
  let reach = n <= 3 ? 1 : n <= 4 ? 1.2 : n <= 6 ? 1.8 : n <= 8 ? 2.3 : 2.8;
  // LEEPHANT can become ELEPHANT, but don't bend an unrelated word until it fits.
  if (!typed.startsWith(prefix)) reach = Math.min(reach, 1);
  const lettersOff = 2 * Math.ceil(reach);
  const mask = letterMask(typed);
  const sound = soundOf(typed);
  const soundMask = letterMask(sound);

  const found = [];
  for (const letter of prefix ? prefix[0] : likelyFirstLetters(typed)) {
    for (const i of byLetter.get(letter) ?? []) {
      const word = words[i];
      if (Math.abs(word.length - n) > 3 || (realOnly && tiers[i] >= NAME_TIER)) continue;
      // Cheap test first: too many different letters means it can't be close.
      const looksClose = bitCount(masks[i] ^ mask) <= lettersOff;
      const soundsClose = bitCount(soundMasks[i] ^ soundMask) <= lettersOff - 2;
      if (!looksClose && !soundsClose) continue;
      if (prefix && !word.startsWith(prefix)) continue;
      let gap = looksClose ? distance(typed, word, reach) : Infinity;
      if (gap > 0.4 && soundsClose) gap = Math.min(gap, 0.4 + distance(sound, sounds[i], reach - 0.4));
      if (gap > reach) continue;
      if (word[0] !== typed[0]) gap += 0.3;
      if (word.endsWith('S') && !typed.endsWith('S')) gap += 0.2;
      found.push({ word, score: gap + RARITY[tiers[i]] });
    }
  }
  found.sort((a, b) => a.score - b.score || a.word.length - b.word.length);

  const picks = [];
  for (const { word, score } of found) {
    if (picks.length === limit || score > found[0].score + 0.9) break;
    if (!picks.some((other) => sameWord(other, word))) picks.push(word);
  }
  return picks;
}

// The first letter is usually right, apart from swaps (EHLP) and silent or
// sound-alike openings (NIFE, FOTO, SIKOLOGY).
const OPENINGS = { N: 'KGP', R: 'W', F: 'P', S: 'PC', K: 'C', C: 'KS', J: 'G', G: 'J', Z: 'X', W: 'U', O: 'H', H: 'W', A: 'EI', E: 'AI', I: 'EA', U: 'O' };

function likelyFirstLetters(typed) {
  return new Set([typed[0], typed[1], ...(OPENINGS[typed[0]] ?? '')]);
}

// ---------------------------------------------------------------- same word?

// Real words that only look like the plural of another word.
const NOT_PLURAL = new Set(['NEWS', 'GOODS', 'MEANS', 'CUSTOMS', 'MARS', 'ALAS', 'HERS', 'OURS', 'THEIRS']);

/**
 * Do two typed words count as the same one? Plurals and US/UK spellings do.
 * If the dictionary knows neither (a friend's name, say), a letter or two of
 * leeway is allowed, since nobody was offered a correction.
 */
export function sameWord(a, b) {
  if (a === b) return true;
  const x = base(a);
  const y = base(b);
  if (x === y) return true;
  if (isKnown(a) || isKnown(b) || rare.has(a) || rare.has(b)) return false;
  const shortest = Math.min(x.length, y.length);
  const leeway = shortest >= 8 ? 2 : shortest >= 5 ? 1 : 0;
  return leeway > 0 && distance(x, y, leeway) <= leeway;
}

function base(word) {
  const one = singular(variants.get(word) ?? word);
  return variants.get(one) ?? one;
}

function singular(word) {
  if (word.length < 4 || !word.endsWith('S') || /(SS|US|IS)$/.test(word) || NOT_PLURAL.has(word)) return word;
  if (word.endsWith('IES') && isReal(word.slice(0, -3) + 'Y')) return word.slice(0, -3) + 'Y';
  if (/(S|X|Z|CH|SH|O)ES$/.test(word) && isReal(word.slice(0, -2))) return word.slice(0, -2);
  if (word.endsWith('VES')) {
    if (isReal(word.slice(0, -3) + 'F')) return word.slice(0, -3) + 'F';
    if (isReal(word.slice(0, -3) + 'FE')) return word.slice(0, -3) + 'FE';
  }
  if (isReal(word.slice(0, -1)) || !isKnown(word)) return word.slice(0, -1);
  return word;
}

// ---------------------------------------------------------------- how far apart two spellings are

const VOWELS = 'AEIOUY';
const SOUND_PAIRS = ['CK', 'CS', 'SZ', 'GJ', 'FV', 'KQ', 'DT', 'MN', 'BP', 'CG'];
const KEY_ROWS = ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];

const swapCost = buildSwapCosts();

function buildSwapCosts() {
  const cost = Array.from({ length: 26 }, () => new Float32Array(26).fill(1));
  const set = (a, b, value) => {
    const x = a.charCodeAt(0) - 65;
    const y = b.charCodeAt(0) - 65;
    cost[x][y] = Math.min(cost[x][y], value);
    cost[y][x] = cost[x][y];
  };
  KEY_ROWS.forEach((row, r) => [...row].forEach((key, c) => {
    if (row[c + 1]) set(key, row[c + 1], 0.75);
    const below = KEY_ROWS[r + 1];
    if (below?.[c]) set(key, below[c], 0.8);
    if (below?.[c - 1]) set(key, below[c - 1], 0.8);
  }));
  for (const a of VOWELS) for (const b of VOWELS) if (a !== b) set(a, b, 0.6);
  for (const [a, b] of SOUND_PAIRS) set(a, b, 0.65);
  for (let i = 0; i < 26; i++) cost[i][i] = 0;
  return cost;
}

let previous2 = new Float32Array(64);
let previous = new Float32Array(64);
let current = new Float32Array(64);

/** Weighted edit distance from a typo to a word. Gives up once it passes `limit`. */
function distance(typed, word, limit = Infinity) {
  if (typed === word) return 0;
  const n = typed.length;
  const m = word.length;
  if (n > 60 || m > 60) return Infinity;
  previous[0] = 0;
  for (let j = 1; j <= m; j++) previous[j] = previous[j - 1] + missingCost(word, j - 1);

  for (let i = 1; i <= n; i++) {
    const a = typed.charCodeAt(i - 1) - 65;
    current[0] = i;
    let least = current[0];
    for (let j = 1; j <= m; j++) {
      const b = word.charCodeAt(j - 1) - 65;
      let best = previous[j - 1] + swapCost[a][b];
      const doubled = i > 1 && typed[i - 1] === typed[i - 2];
      best = Math.min(best, previous[j] + (doubled ? 0.5 : 0.95), current[j - 1] + missingCost(word, j - 1));
      if (i > 1 && j > 1 && a === word.charCodeAt(j - 2) - 65 && typed.charCodeAt(i - 2) - 65 === b && a !== b) {
        best = Math.min(best, previous2[j - 2] + 0.6);
      }
      current[j] = best;
      if (best < least) least = best;
    }
    if (least > limit) return Infinity;
    [previous2, previous, current] = [previous, current, previous2];
  }
  return previous[m];
}

// Leaving out one of a pair of double letters is the most forgivable slip.
function missingCost(word, j) {
  if (j > 0 && word[j] === word[j - 1]) return 0.4;
  if (j < word.length - 1 && word[j] === word[j + 1]) return 0.4;
  return 0.9;
}

// A rough spelling-by-ear, so ELEFANT lands on ELEPHANT rather than ELEGANT.
function soundOf(word) {
  return word
    .replace(/^(KN|GN|PN)/, 'N')
    .replace(/^WR/, 'R')
    .replace(/^PS/, 'S')
    .replace(/^X/, 'Z')
    .replace(/PH/g, 'F')
    .replace(/[TSC](IO|IA|EO)N/g, 'XN')
    .replace(/S?CK/g, 'K')
    .replace(/TCH/g, 'CH')
    .replace(/QU/g, 'KW')
    .replace(/SC(?=[EIY])/g, 'S')
    .replace(/C(?=[EIY])/g, 'S')
    .replace(/C(?!H)/g, 'K')
    .replace(/DG(?=[EIY])/g, 'J')
    .replace(/IGH/g, 'I')
    .replace(/EAU/g, 'O')
    .replace(/Z/g, 'S')
    .replace(/(.)\1+/g, '$1');
}

function letterMask(word) {
  let mask = 0;
  for (let i = 0; i < word.length; i++) mask |= 1 << (word.charCodeAt(i) - 65);
  return mask;
}

function bitCount(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}
