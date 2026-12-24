// The small pieces every screen is made of.
// Circles are people, squares are letters, and a slab is a block.

import { createContext, html, useContext, useEffect, useLayoutEffect, useRef, useState } from './vendor/preact-htm.js';
import { ask, hint } from './net.js';
import { playClip, togglePlay } from './voice.js';

/** What every piece can reach: { view, me, who(id), isHost, isWordmaster, toast(message) }. */
export const Table = createContext(null);
export const useTable = () => useContext(Table);

// ---------------------------------------------------------------- icons

const shapes = {
  crown: html`<path d="M3 18.5 2 7.2l5.6 3.6L12 3.5l4.4 7.3L22 7.2l-1 11.3z" />`,
  mic: html`<rect x="8.5" y="2.5" width="7" height="12" rx="3.5" /><path d="M5 11.5a7 7 0 0 0 14 0M12 18.5v3" class="line" />`,
  stop: html`<rect x="6" y="6" width="12" height="12" />`,
  play: html`<path d="M7 4.5v15l12.5-7.5z" />`,
  send: html`<path d="M12 20V5M5.5 11 12 4.5l6.5 6.5" class="line" />`,
  lock: html`<rect x="5" y="10.5" width="14" height="10" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" class="line" />`,
  menu: html`<path d="M4 7h16M4 12h16M4 17h16" class="line" />`,
  close: html`<path d="m6 6 12 12M18 6 6 18" class="line" />`,
  check: html`<path d="m5 12.5 4.5 4.5L19 7.5" class="line" />`,
  share: html`<path d="M12 15V4M7.5 8 12 3.5 16.5 8M5 13v7h14v-7" class="line" />`,
  touch: html`<circle cx="8" cy="12" r="6" /><circle cx="16" cy="12" r="6" opacity=".55" />`,
};

export function Icon({ name, size = 24 }) {
  return html`<svg class="icon" width=${size} height=${size} viewBox="0 0 24 24" aria-hidden="true">${shapes[name]}</svg>`;
}

// ---------------------------------------------------------------- people

const COLOURS = ['#ff9ec7', '#4fe0a5', '#ff9650', '#8ad4ff', '#c9a8ff', '#f0d3a8', '#1fc7c1', '#a8d84e', '#ff74b8', '#a9b6d3', '#ffffff', '#d99a6c'];

/** One letter if that's enough to tell people apart, otherwise two. */
function initials(player, players) {
  const first = (name) => [...name][0].toUpperCase();
  const alone = !players.some((p) => p.id !== player.id && !p.gone && first(p.name) === first(player.name));
  const parts = player.name.split(' ');
  if (alone) return first(player.name);
  return first(player.name) + (parts[1] ? first(parts[1]) : [...player.name].slice(1, 2).join('').toLowerCase());
}

export function Face({ id, size = 36, crown = false, class: extra = '', style = '', children }) {
  const { view, who } = useTable();
  const player = who(id);
  if (!player) return null;
  return html`
    <span class=${`face ${player.online ? '' : 'away'} ${extra}`} style=${`--size:${size}px;--colour:${COLOURS[player.colour]};${style}`} title=${player.name}>
      ${children}
      <b>${initials(player, view.players)}</b>
      ${crown && html`<i class="crown"><${Icon} name="crown" size=${size * 0.56} /></i>`}
    </span>`;
}

/** "Ana", "Ana and Ben", "Ana, Ben, and Cal". Your own name becomes "you". */
export function names(ids, { who, me }, { capital = false } = {}) {
  const list = [...ids].sort((a, b) => Number(b === me.id) - Number(a === me.id)).map((id) => (id === me.id ? 'you' : who(id)?.name ?? 'someone'));
  const text = list.length < 3 ? list.join(' and ') : `${list.slice(0, -1).join(', ')}, and ${list.at(-1)}`;
  return capital ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

// ---------------------------------------------------------------- points

export const plural = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;
export const number = (n) => String(n).replace('-', '−');
export const signed = (n) => (n > 0 ? `+${n}` : number(n));

/** "Ana +25, Ben +15" */
export const Earned = ({ points }) => {
  const table = useTable();
  return html`<p class="earned">${points.map(({ id, points: n }) => html`<span key=${id}>${names([id], table, { capital: true })} <b>${signed(n)}</b></span>`)}</p>`;
};

/** Everyone in order, with what they gained this round or what they did all match. */
export function Standings({ scores, detail = false }) {
  const { who, me } = useTable();
  const did = ({ clues, answers, blocks }) => [clues && plural(clues, 'clue'), answers && plural(answers, 'answer'), blocks && plural(blocks, 'block')].filter(Boolean).join(', ') || 'No points this time';
  return html`
    <ol class="standings">
      ${scores.map((score) => html`
        <li key=${score.id} class=${score.id === me.id ? 'you' : ''}>
          <i>${score.rank}</i>
          <${Face} id=${score.id} size=${34} />
          <span>${who(score.id).name}${detail && html`<small>${did(score)}</small>`}</span>
          ${!detail && score.gained !== 0 && html`<em>${signed(score.gained)}</em>`}
          <b>${number(score.total)}</b>
        </li>`)}
    </ol>`;
}

/** Lets most of the players stop the match before the next round. */
export function EndVote() {
  const { view: { match }, me } = useTable();
  const [run, busy] = useAction();
  const voted = match.endVotes.includes(me.id);
  const votes = match.endVotes.length;
  if (!match.played) return null;
  return html`
    <button type="button" class="link vote" disabled=${busy} onClick=${() => run(() => ask('voteToEnd', { on: !voted }))}>
      ${voted ? 'Keep playing after all' : 'Vote to end the match'}
      ${votes > 0 && html`<small>${votes} of ${match.endVotesNeeded}</small>`}
    </button>`;
}

// ---------------------------------------------------------------- letters

/**
 * A row of letter tiles.
 *   lit     how many are revealed; the rest are shown as outlines (Wordmaster only)
 *   more    adds tiles that fade out, because nobody knows how long the word is
 *   fresh   position of a tile that should flip over
 *   deal    flips every tile in, one after another
 */
export function Tiles({ letters, lit = letters.length, more = false, fresh = -1, deal = false, size = 64, label }) {
  const shown = [...letters];
  const count = shown.length + (more ? 2 : 0);
  return html`
    <div class="tiles" style=${`--count:${count};--tile:${size}px`} role="img" aria-label=${label ?? shown.join(' ')}>
      ${shown.map((letter, i) => html`
        <span key=${i} class=${`tile ${i < lit ? '' : 'dark'} ${i === fresh || deal ? 'flip' : ''}`} style=${deal ? `--wait:${i * 70}ms` : ''}>${letter}</span>`)}
      ${more && html`<span class="tile unknown" key="u1">?</span><span class="tile unknown fading" key="u2"></span>`}
    </div>`;
}

/** "Not SNAKE, not SNORE" */
export const Nots = ({ words }) => html`${words.map((word, i) => html`<span key=${word}>${i ? ', not ' : 'Not '}<${Word}>${word}</${Word}></span>`)}`;

/** `fit` shrinks a long word until it stays on one line. */
export const Word = ({ children, class: extra = '', fit = false }) => html`<b class=${`word ${extra}`} style=${fit ? `--len:${String(children).length}` : ''}>${children}</b>`;

// ---------------------------------------------------------------- typing a word

// On /test several phones share one page. Don't snatch the cursor from the one in use.
const sharesPage = new URLSearchParams(location.search).has('seat');

const wordInput = { type: 'text', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'characters', spellcheck: false, maxlength: 32 };

/**
 * An input for one word. A typo comes back corrected, and nothing is sent until
 * the player presses the button (or Enter) again to say yes.
 *
 *   submit(word, { sure })  resolves to { confirm } when there's a question
 *   lead       a word in front of the blank, as in "Not ____"
 *   fill       { word, checked } puts that word in the box, ready to send
 *   contact    the countdown it's for, if there is one: when time runs out, whatever
 *              is in the box counts, just as it was typed
 */
export function WordField({ label, placeholder, button, look = 'ink', submit, focus = false, fill, lead, contact, footer }) {
  const [text, setText] = useState('');
  const [question, setQuestion] = useState(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef(null);
  const box = useRef('');
  box.current = text;
  const rapid = look === 'block'; // blocks come thick and fast, so one never holds up the next
  useDraft(question ? question.typed : text, contact, clear);

  useLayoutEffect(() => {
    if (focus && (!sharesPage || document.hasFocus())) input.current.focus({ preventScroll: true });
  }, [focus]);

  useEffect(() => {
    if (!fill) return;
    setText(fill.word);
    setQuestion(null);
    setProblem('');
    // On a phone, leave the keyboard down: the next tap is the button.
    if (matchMedia('(pointer: fine)').matches) input.current.focus({ preventScroll: true });
  }, [fill]);

  function clear() {
    setText('');
    setQuestion(null);
    setProblem('');
  }

  async function go(word, sure) {
    if (busy) return;
    const typed = text;
    if (rapid) clear();
    else setBusy(true);
    setProblem('');
    try {
      const answer = await submit(word, { sure });
      if (!answer?.confirm) {
        if (!rapid) clear();
      } else if (rapid && box.current) {
        setProblem(`${answer.confirm.typed} looks misspelled, so it wasn’t blocked.`); // they're already typing the next one
      } else {
        setQuestion(answer.confirm);
        setText(answer.confirm.best ?? answer.confirm.typed);
      }
    } catch (error) {
      setQuestion(null);
      setProblem(error.message);
      if (rapid && !box.current) setText(typed);
    }
    setBusy(false);
    if (document.activeElement !== input.current && matchMedia('(pointer: fine)').matches) input.current?.focus({ preventScroll: true });
  }

  const submitForm = (event) => {
    event.preventDefault();
    if (!text.trim()) input.current.focus();
    else if (question) go(question.best ?? question.typed, true);
    else go(text, Boolean(fill?.checked) && text === fill.word);
  };

  return html`
    <form class=${`wordfield ${look}`} onSubmit=${submitForm}>
      ${question && html`<${DidYouMean} question=${question} blocking=${look === 'block'} choose=${(word) => go(word, true)} />`}
      ${problem && html`<p class="problem" role="alert">${problem}</p>`}
      <div class="row">
        <label class=${`blank ${lead ? 'led' : ''}`}>
          ${lead && html`<span aria-hidden="true">${lead}</span>`}
          <input ...${wordInput} ref=${input} class="typed" aria-label=${label} placeholder=${placeholder} value=${text} enterkeyhint="go"
            onInput=${(e) => { setText(e.target.value); setQuestion(null); setProblem(''); }} />
        </label>
        <button class=${`action ${look}`} disabled=${busy}>${typeof button === 'function' ? button(text.trim().toUpperCase()) : button}</button>
      </div>
      ${footer}
    </form>`;
}

const DRAFT_GAP = 120; // ms between updates, so fast typing doesn't flood the server

/**
 * Keeps the server up to date with a half-typed word while a countdown runs, and
 * tells it when time is up here. That way the word still counts, all of it, however
 * slow the connection is.
 */
function useDraft(text, contact, clear) {
  const n = contact?.n;
  const latest = useRef(text);
  latest.current = text;
  const sent = useRef({ n: 0, text: '', at: 0, last: false });
  const send = (last = false) => {
    if (sent.current.n === n && sent.current.last) return;
    sent.current = { n, text: latest.current, at: performance.now(), last };
    hint('draft', { n, word: latest.current, last });
  };

  useEffect(() => {
    if (!n || text === (sent.current.n === n ? sent.current.text : '')) return undefined;
    const timer = setTimeout(() => send(), sent.current.at + DRAFT_GAP - performance.now());
    return () => clearTimeout(timer);
  }, [text, n]);
  useEffect(() => {
    if (!n) return undefined;
    const timer = setTimeout(() => send(true), contact.endsAt - performance.now());
    return () => clearTimeout(timer);
  }, [contact?.endsAt]);

  // Once a countdown has run out, what was in the box has been used.
  const before = useRef(null);
  useEffect(() => {
    if (before.current && before.current.n !== n && performance.now() >= before.current.endsAt) clear();
    before.current = contact && { n, endsAt: contact.endsAt };
  }, [n, contact?.endsAt]);
}

/** What the game shows when a word looks misspelled. */
export function DidYouMean({ question, choose, blocking = false }) {
  const { typed, best, others, keep, real } = question;
  const pick = (word) => (event) => { event.preventDefault(); choose(word); };
  const pointless = blocking && !real;
  return html`
    <div class="didyoumean" role="alert">
      <p>${best ? html`You typed ${typed}. Did you mean this?` : html`${typed} isn’t in the dictionary${pointless ? ', so blocking it scores nothing' : ''}.`}</p>
      <div class="choices">
        ${best && html`<button type="button" class="choice first" onPointerDown=${(e) => e.preventDefault()} onClick=${pick(best)}><${Word}>${best}</${Word}></button>`}
        ${others.map((word) => html`<button type="button" key=${word} class="choice" onPointerDown=${(e) => e.preventDefault()} onClick=${pick(word)}><${Word}>${word}</${Word}></button>`)}
        ${keep && html`<button type="button" class="choice keep" onPointerDown=${(e) => e.preventDefault()} onClick=${pick(typed)}>${best ? `No, keep ${typed}${pointless ? ' for no points' : ''}` : blocking ? 'Block it anyway' : 'Use it anyway'}</button>`}
      </div>
    </div>`;
}

// ---------------------------------------------------------------- voice clips

export function Clip({ url, seconds, bars, auto = false }) {
  const [progress, setProgress] = useState(0);
  const update = useRef(setProgress).current;
  useEffect(() => { if (auto) playClip(url, update); }, []);
  return html`
    <button type="button" class=${`clip ${progress ? 'on' : ''}`} onClick=${() => togglePlay(url, update)} aria-label=${progress ? 'Stop' : `Play voice clue, ${plural(Math.max(1, Math.round(seconds)), 'second')}`}>
      <span class="knob"><${Icon} name=${progress ? 'stop' : 'play'} size=${20} /></span>
      <span class="bars">${bars.map((bar, i) => html`<i key=${i} class=${progress > i / bars.length ? 'done' : ''} style=${`--h:${Math.max(8, bar)}%`}></i>`)}</span>
      <span class="time">${clock(seconds)}</span>
    </button>`;
}

export const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** Runs a server action from a button, and shows the reason if it's refused. */
export function useAction(tell) {
  const table = useTable();
  const toast = tell ?? table.toast;
  const [busy, setBusy] = useState(false);
  const run = async (action) => {
    if (busy) return undefined;
    setBusy(true);
    try {
      return await action();
    } catch (error) {
      toast(error.message);
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return [run, busy];
}
