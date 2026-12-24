// The round itself: the stage on top, the chat of clues, and the dock you type in.

import { html, useEffect, useLayoutEffect, useRef, useState } from './vendor/preact-htm.js';
import { ask, hint, mySeat } from './net.js';
import { isMuted, play } from './sound.js';
import { MAX_SECONDS, record, upload, whyNoRecording } from './voice.js';
import { Clip, Earned, EndVote, Face, Icon, Nots, Standings, Tiles, Word, WordField, clock, names, plural, signed, useAction, useTable } from './parts.js';

export function Play({ show, typing, openMenu, sidebar }) {
  const { view, me, isWordmaster, toast } = useTable();
  const { round } = view;
  const { contact } = round;
  // The clue you just pressed Contact on. The answer box opens at once, inside the
  // tap, because that's the only moment a phone will bring up its keyboard.
  const [reaching, setReaching] = useState(null);
  useEffect(() => { if (contact) setReaching(null); }, [contact?.n]);

  const reach = (id) => {
    setReaching(id);
    ask('contact', { id }).catch((error) => {
      setReaching(null);
      toast(error.message);
    });
  };

  const people = view.players.filter((p) => !p.gone).sort((a, b) => Number(b.id === round.wordmaster) - Number(a.id === round.wordmaster));
  const picked = round.feed.find((item) => item.id === (contact?.clueId ?? reaching));
  const involved = picked && (!contact || contact.starter === me.id || picked.by === me.id);

  return html`
    <main class="play">
      <header class="topbar">
        <button class="faces" onClick=${openMenu} aria-label="Players and menu">
          ${people.slice(0, 5).map((p) => html`<${Face} key=${p.id} id=${p.id} size=${34} crown=${p.id === round.wordmaster} />`)}
          ${people.length > 5 && html`<span class="rest">+${people.length - 5}</span>`}
        </button>
        <${Tally} show=${show} />
        <button class="plain" onClick=${openMenu} aria-label="Menu"><${Icon} name="menu" /></button>
      </header>
      <${Stage} show=${show} />
      <${Feed} onContact=${reach} typing=${typing} />
      <div class="docks">
        ${view.phase === 'over'
          ? html`<${OverDock} />`
          : isWordmaster
            ? html`<${BlockDock} />`
            : html`
              ${picked && html`<${AnswerDock} key=${`answer ${picked.id}`} clue=${picked} contact=${contact} />`}
              <${ClueDock} key="clue" hidden=${involved} />`}
      </div>
      ${sidebar}
    </main>`;
}

/** Which round it is, and your points, with a flash whenever they change. */
function Tally({ show }) {
  const { view: { match }, me } = useTable();
  const total = match.scores.find((s) => s.id === me.id)?.total ?? 0;
  const before = useRef(total);
  const [gain, setGain] = useState(0);
  useEffect(() => {
    const change = total - before.current;
    before.current = total;
    if (!change) return undefined;
    // On a big moment, flash the same number the stage is showing.
    setGain(show?.points?.find((p) => p.id === me.id)?.points ?? change);
    const timer = setTimeout(() => setGain(0), 2200);
    return () => clearTimeout(timer);
  }, [total]);
  return html`
    <div class="tally">
      <span>Round ${match.round} of ${match.rounds}</span>
      ${gain ? html`<em key=${total}>${signed(gain)}</em>` : html`<b>${plural(total, 'point')}</b>`}
    </div>`;
}

// ---------------------------------------------------------------- the stage

function Stage({ show }) {
  const { view, isWordmaster } = useTable();
  const { round } = view;
  let scene;
  if (show) scene = html`<${Outcome} key=${show.key} show=${show} />`;
  else if (view.phase === 'over') scene = html`<${Result} result=${round.result} />`;
  else if (round.contact) scene = html`<${Duel} key=${round.contact.n} contact=${round.contact} />`;
  else scene = html`<${Letters} />`;
  return html`<section class=${`stage ${view.phase === 'over' && !show ? 'tall' : ''} ${isWordmaster ? 'mine' : ''}`} aria-live="polite">${scene}</section>`;
}

function Letters({ fresh = -1 }) {
  const { view: { round }, isWordmaster } = useTable();
  return html`
    <div class="letters">
      ${isWordmaster
        ? html`<${Tiles} letters=${round.word} lit=${round.prefix.length} fresh=${fresh} label=${`Your key word is ${round.word}. Revealed so far: ${round.prefix}`} />
          <p>Your key word. The others can see <${Word}>${round.prefix}</${Word}></p>`
        : html`<${Tiles} letters=${round.prefix} more size=${84} fresh=${fresh} label=${`The key word starts with ${[...round.prefix].join(' ')}`} />`}
    </div>`;
}

/** First the clue, big enough for everyone to read. Then two people close in on each other. */
function Duel({ contact }) {
  const table = useTable();
  const { view: { round }, me, who, isWordmaster } = table;
  const clue = round.feed.find((item) => item.id === contact.clueId);
  const giver = who(clue.by);
  const { goAt, endsAt } = useRef(contact).current;
  const [left, setLeft] = useState(null); // seconds, or null while everyone reads

  useEffect(() => {
    let timer;
    const step = () => {
      const now = performance.now();
      if (now < goAt) {
        timer = setTimeout(step, goAt - now);
        return;
      }
      const ms = endsAt - now;
      const seconds = Math.max(0, Math.ceil(ms / 1000 - 0.02));
      setLeft(seconds);
      if (seconds > 0) {
        play('tick', seconds);
        timer = setTimeout(step, ms - (seconds - 1) * 1000);
      }
    };
    step();
    return () => clearTimeout(timer);
  }, []);

  const voice = (auto) => html`<${Clip} url=${voiceUrl(table, clue)} auto=${auto} ...${clue.voice} />`;
  const nots = contact.nots.slice(-3);
  // The same line whether or not there have been any, so it gives nothing away.
  const blindfold = giver.id === me.id && !contact.yours && html`<p class="hush">Blocks are hidden until you lock in</p>`;

  if (left === null) {
    const { length } = clue.text;
    return html`
      <div class="reading">
        <p class="pair"><${Face} id=${contact.starter} size=${30} /><${Face} id=${giver.id} size=${30} />
          <span>${names([contact.starter], table, { capital: true })} contacted ${giver.id === me.id ? 'your' : `${giver.name}’s`} clue</span></p>
        ${clue.voice ? voice(giver.id !== me.id && !isMuted()) : html`<p class=${`picked ${length > 110 ? 'long' : length > 48 ? 'medium' : ''}`}>${clue.text}</p>`}
        ${blindfold || (nots.length > 0 && html`<p class="nots"><${Nots} words=${nots} /></p>`)}
      </div>`;
  }

  const has = (id) => contact.answered.includes(id);
  const joined = contact.answered.filter((id) => id !== giver.id && id !== contact.starter).length;
  const tick = html`<i class="has"><${Icon} name="check" size=${16} /></i>`;
  return html`
    <div class=${`duel ${left ? '' : 'zero'}`} style=${`--total:${contact.total}ms;--elapsed:${Math.max(0, contact.total - (endsAt - performance.now()))}ms`}>
      <${Face} id=${giver.id} size=${76} class="side-a">${has(giver.id) && tick}</${Face}>
      <${Face} id=${contact.starter} size=${76} class="side-b">${has(contact.starter) && tick}${joined > 0 && html`<em>+${joined}</em>`}</${Face}>
      <strong class="count" key=${left}>${left || ''}</strong>
      <div class="caption">
        ${clue.voice ? voice(false) : html`<p class="quote">${clue.text}</p>`}
        ${blindfold || (nots.length > 0
          ? html`<p class="nots"><${Nots} words=${nots} /></p>`
          : isWordmaster && html`<p>Name the word below to block it</p>`)}
      </div>
    </div>`;
}

/** What happened: circles meet, bounce apart, or run into the slab. */
function Outcome({ show }) {
  const table = useTable();
  const { view: { round }, who, me } = table;

  if (show.type === 'miss') {
    const late = [!show.word && show.by, ...show.tries.map((t) => !t.word && t.by)].filter(Boolean);
    const everyone = late.length === show.tries.length + 1;
    const title = everyone ? 'Nobody typed a word in time' : late.length ? `${names(late, table, { capital: true })} ran out of time` : 'No match';
    const word = (w) => (w ? html`<${Word} fit>${w}</${Word}>` : html`<span class="late">No word</span>`);
    return html`
      <div class=${`outcome miss ${show.points.length ? 'scored' : ''}`}>
        <strong>${title}${show.points.length > 0 && html`<${Earned} points=${show.points} />`}</strong>
        <div class="apart side-a"><${Face} id=${show.by} size=${58} />${word(show.word)}</div>
        <div class="apart side-b">
          ${show.tries.map((t) => html`<span class="try" key=${t.by}><${Face} id=${t.by} size=${show.tries.length > 1 ? 34 : 58} />${word(t.word)}</span>`)}
        </div>
      </div>`;
  }

  if (show.type === 'block') {
    return html`
      <div class="outcome block">
        <${Letters} />
        <${Face} id=${show.by} size=${76} class="side-a" /><${Face} id=${show.starter} size=${76} class="side-b" />
        <span class="slab"></span>
        <div class="said" style=${`--len:${show.word.length}`}><${Word}>${show.word}</${Word}><p>${names([round.wordmaster], table, { capital: true })} blocked ${show.by === me.id ? 'your' : `${who(show.by).name}’s`} clue</p><${Earned} points=${show.points} /></div>
      </div>`;
  }

  const [first] = show.matched;
  return html`
    <div class=${`outcome ${show.type}`}>
      <${Face} id=${show.by} size=${76} class="side-a"><i class="lens"></i></${Face}>
      <${Face} id=${first} size=${76} class="side-b" />
      <span class="flood"></span>
      ${show.type === 'match' && html`
        <div class="said" style=${`--len:${show.word.length}`}><${Word}>${show.word}</${Word}><p>${names([show.by, ...show.matched], table, { capital: true })} made contact</p><${Earned} points=${show.points} /></div>
        <${Letters} fresh=${show.prefix.length - 1} />`}
    </div>`;
}

function Result({ result }) {
  const table = useTable();
  const { who, me } = table;
  const won = result.how === 'cracked' || result.how === 'complete';
  const pair = names([result.clueBy, ...result.contactBy].filter(Boolean), table, { capital: true });
  const headline = {
    cracked: `${pair} cracked it`,
    complete: `${pair} revealed every letter`,
    gaveUp: result.nextId === me.id ? 'They gave up. You win this one' : `You gave up. ${who(result.nextId)?.name} wins this one`,
    ended: 'Round ended early',
    left: 'The Wordmaster left',
  }[result.how];
  return html`
    <div class=${`result ${won ? 'won' : ''}`}>
      <${Tiles} letters=${result.word} deal label=${`The key word was ${result.word}`} />
      <h2>${headline}</h2>
      ${result.points.length > 0 && html`<${Earned} points=${result.points} />`}
      <p>${plural(result.clues, 'clue')}, ${plural(result.contacts, 'contact')} and ${plural(result.blocks, 'block')} in ${clock(result.seconds)}</p>
    </div>`;
}

// ---------------------------------------------------------------- the chat

function Feed({ onContact, typing }) {
  const table = useTable();
  const { view, me } = table;
  const { round } = view;
  const box = useRef(null);
  const atEnd = useRef(true);
  const shape = useRef('');
  const [unseen, setUnseen] = useState(0);
  const last = round.feed.at(-1);

  // Stay on the newest clue while things move around, unless someone has scrolled up to read.
  const settle = () => {
    const el = box.current;
    if (atEnd.current) {
      // Standings too tall to fit start from first place, not last.
      const card = el.querySelector('.card');
      el.scrollTop = card && card.offsetHeight > el.clientHeight - 24 ? card.offsetTop - 12 : el.scrollHeight;
    }
    shape.current = `${el.scrollHeight} ${el.clientHeight}`;
  };
  useLayoutEffect(settle);
  useLayoutEffect(() => {
    if (!last) return;
    if (last.by === me.id) atEnd.current = true;
    if (atEnd.current) settle();
    else if (last.kind === 'clue') setUnseen((n) => n + 1);
  }, [last?.id]);
  useEffect(() => {
    const watcher = new ResizeObserver(settle);
    watcher.observe(box.current);
    return () => watcher.disconnect();
  }, []);

  const onScroll = () => {
    const { scrollHeight, scrollTop, clientHeight } = box.current;
    if (shape.current !== `${scrollHeight} ${clientHeight}`) return settle(); // the layout moved, not the reader
    atEnd.current = scrollHeight - scrollTop - clientHeight < 60;
    if (atEnd.current) setUnseen(0);
    return undefined;
  };

  return html`
    <section class="feed">
      <div class="scroll" ref=${box} onScroll=${onScroll} role="log" aria-label="Clues">
        ${round.feed.length === 0 && view.phase === 'playing' && html`<${Opening} />`}
        ${grouped(round.feed).map((item) => {
          if (item.kind === 'letter') return html`<div class="letterline" key=${item.id}><span>Now it starts with</span><${Tiles} letters=${item.prefix} size=${26} /></div>`;
          if (item.kind === 'not') return html`<div class=${`notline ${item.by === me.id ? 'mine' : ''}`} key=${item.id}>${item.by !== me.id && html`<${Face} id=${item.by} size=${30} crown />`}<p class=${item.words.length > 6 ? 'many' : ''}><${Nots} words=${item.words} /></p></div>`;
          return html`<${Clue} key=${item.id} clue=${item} onContact=${onContact} />`;
        })}
        ${view.phase === 'over' && html`
          <section class="card">
            <h3>${view.match.round < view.match.rounds ? `After round ${view.match.round} of ${view.match.rounds}` : 'After the last round'}</h3>
            <${Standings} scores=${view.match.scores} />
          </section>`}
        ${typing.length > 0 && html`<div class="typing">${typing.map((id) => html`<${Face} key=${id} id=${id} size=${26} />`)}<span>${names(typing, table, { capital: true })} ${typing.length === 1 ? 'is' : 'are'} writing a clue</span></div>`}
      </div>
      ${unseen > 0 && html`<button class="jump" onClick=${() => { box.current.scrollTo({ top: box.current.scrollHeight, behavior: 'smooth' }); }}>New clues below</button>`}
    </section>`;
}

/** Blocks in a row become one message: "Not SNAKE, not SNORE". */
function grouped(feed) {
  const list = [];
  for (const item of feed) {
    const last = list.at(-1);
    if (item.kind === 'not' && last?.kind === 'not') last.words.push(item.word);
    else list.push(item.kind === 'not' ? { ...item, words: [item.word] } : item);
  }
  return list;
}

function Opening() {
  const { view: { round }, who, isWordmaster } = useTable();
  return html`
    <div class="opening">
      ${isWordmaster
        ? html`<p>Clues will show up here.</p><p>Think you know what someone means? Type it below to block it. Everyone will see your “Not …”</p>`
        : html`<p>Think of any word that starts with <${Word}>${round.prefix}</${Word}></p><p>Describe it so a friend gets it before ${who(round.wordmaster).name} does.</p>`}
    </div>`;
}

function Clue({ clue, onContact }) {
  const table = useTable();
  const { view, me, who, isWordmaster } = table;
  const { round } = view;
  const mine = clue.by === me.id;
  const giver = who(clue.by);
  const open = clue.status === 'open' && view.phase === 'playing';
  const hot = round.contact?.clueId === clue.id;
  const [run] = useAction();

  return html`
    <article class=${`clue ${mine ? 'mine' : ''} ${open ? 'open' : 'closed'} ${hot ? 'hot' : ''}`}>
      ${!mine && html`<${Face} id=${clue.by} size=${open ? 38 : 28} />`}
      <div class="bubble">
        ${!mine && open && html`<span class="who">${giver?.name}</span>`}
        ${clue.voice ? html`<${Clip} url=${voiceUrl(table, clue)} ...${clue.voice} />` : html`<p>${clue.text}</p>`}
        ${open && mine && !hot && html`<button class="link" onClick=${() => run(() => ask('takeBack', { id: clue.id }))}>Take back</button>`}
        ${!open && html`<${Verdict} clue=${clue} />`}
        ${clue.status === 'cleared' && mine && view.phase === 'playing' && html`<button class="small" onClick=${() => run(() => ask('sendAgain', { id: clue.id }))}>It still fits, send it again</button>`}
        ${open && !mine && !isWordmaster && !hot && html`
          <button class="pill" disabled=${Boolean(round.contact) || !giver?.online} onClick=${() => onContact(clue.id)}><${Icon} name="touch" size=${20} />${giver?.online ? 'Contact' : `${giver?.name} is away`}</button>`}
      </div>
    </article>`;
}

function Verdict({ clue }) {
  const table = useTable();
  const { status, word, tries } = clue;
  const you = (id, start) => names([id], table, { capital: start });
  // A missed word that never gets struck out is worth a second look.
  const tag = (w, out) => html`<${Word} class=${`tag ${out ? 'out' : ''}`}>${w}</${Word}>`;
  const said = (list) => list.map((t, i) => html`${i > 0 && ', '}${you(t.by, i === 0)} said ${tag(t.word, t.out)}`);

  if (status === 'matched' || status === 'cracked') {
    const wrong = tries.filter((t) => t.word && !t.matched);
    return html`<div class="verdict contact"><${Word}>${word}</${Word}><span>Contact with ${names(tries.filter((t) => t.matched).map((t) => t.by), table)}${wrong.length > 0 && html`. ${said(wrong)}`}</span></div>`;
  }
  if (status === 'blocked') return html`<div class="verdict blocked"><${Word}>${word}</${Word}><span>Blocked</span></div>`;
  if (status === 'missed') {
    const late = [!word && clue.by, ...tries.map((t) => !t.word && t.by)].filter(Boolean);
    const words = [word && { by: clue.by, word, out: clue.out }, ...tries.filter((t) => t.word)].filter(Boolean);
    return html`<div class="verdict missed"><span>${late.length ? `${names(late, table, { capital: true })} ran out of time.` : 'No match.'} ${said(words)}</span></div>`;
  }
  return html`<div class="verdict"><span>${status === 'cleared' ? 'Cleared by the new letter' : 'Nobody made contact'}</span></div>`;
}

const voiceUrl = ({ view }, clue) => `/voice/${view.code}/${clue.voice.id}`;

// ---------------------------------------------------------------- docks

/** Where guessers type their word for the clue being contacted. */
function AnswerDock({ clue, contact }) {
  const table = useTable();
  const { view: { round }, me } = table;
  const [changing, setChanging] = useState(false);
  const isGiver = clue.by === me.id;
  const isStarter = !contact || contact.starter === me.id;
  const said = contact?.yours;
  useEffect(() => setChanging(false), [said]);

  const title = isGiver
    ? `${names([contact.starter], table, { capital: true })} contacted your clue. Lock in your word!`
    : isStarter ? 'What’s the word?' : 'Know it too? Type it.';
  return html`
    <div class="dock answerdock">
      ${said && !changing
        ? html`<div class="answered"><p>You ${isGiver ? 'locked in' : 'said'} <${Word}>${said}</${Word}></p>${!isGiver && html`<button class="link" onClick=${() => setChanging(true)}>Change it</button>`}</div>`
        : html`
          <p class="title">${contact?.bounced ? html`<${Word}>${contact.bounced}</${Word}> was just blocked. Try another word.` : title}</p>
          <${WordField} look="contact" focus=${isGiver || isStarter || changing} label="Your word for this clue" placeholder=${`${round.prefix}…`}
            button=${isGiver ? 'Lock in' : 'Say it'} contact=${contact} submit=${(word, how) => ask('answer', { word, ...how })} />`}
    </div>`;
}

function BlockDock() {
  const { view: { round } } = useTable();
  const { contact, said, prefix } = round;
  const [fill, setFill] = useState(null);
  return html`
    <div class=${`dock blockdock ${contact ? 'urgent' : ''}`}>
      ${said.length > 0 && html`
        <div class="offers">
          <span>They said</span>
          ${said.map(({ word, isKeyWord, checked }) => html`
            <button key=${word} class="choice" disabled=${isKeyWord} onClick=${() => setFill({ word, checked })}>${isKeyWord && html`<${Icon} name="lock" size=${16} />`}<${Word}>${word}</${Word}></button>`)}
        </div>`}
      <${WordField} look="block" lead="Not" fill=${fill} focus=${matchMedia('(pointer: fine)').matches} label="Not: a word to block" placeholder=${`${prefix}…`}
        button="Block" contact=${contact} submit=${(word, how) => ask('block', { word, ...how })} />
    </div>`;
}

const emptyDraft = { text: '', clip: null };

/** Stays mounted while hidden, so a half-written clue survives a contact. */
function ClueDock({ hidden }) {
  const { view: { round } } = useTable();
  const [draft, setDraft] = useState(emptyDraft);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const change = (part) => {
    setProblem('');
    setDraft((d) => ({ ...d, ...part }));
  };

  const typed = useRef(0);
  const sayTyping = () => {
    if (Date.now() - typed.current < 2000) return;
    typed.current = Date.now();
    hint('typing');
  };

  async function send(event) {
    event?.preventDefault();
    if (busy || (!draft.text.trim() && !draft.clip)) return;
    setBusy(true);
    setProblem('');
    const sending = draft;
    // Clear the box at once, so the next clue can be typed while this one is on its way.
    if (!sending.clip) setDraft(emptyDraft);
    try {
      const voice = sending.clip ? { id: await upload(sending.clip, mySeat()) } : null;
      await ask('giveClue', { text: sending.text, voice });
      if (sending.clip) {
        URL.revokeObjectURL(sending.clip.url);
        setDraft(emptyDraft);
      }
    } catch (error) {
      setProblem(error.message);
      setDraft((now) => (now.text || now.clip ? now : sending));
    }
    setBusy(false);
  }

  return html`
    <form class="dock cluedock" hidden=${hidden} onSubmit=${send}>
      ${problem && html`<p class="problem" role="alert">${problem}</p>`}
      <${ClueInput} draft=${draft} change=${change} busy=${busy} prefix=${round.prefix} onType=${sayTyping} onSend=${send} />
    </form>`;
}

function ClueInput({ draft, change, busy, prefix, onType, onSend }) {
  const { toast } = useTable();
  const box = useRef(null);
  const [tape, setTape] = useState(null); // { level, seconds } while recording
  const recorder = useRef(null);
  const attempt = useRef(0); // goes up when a recording starts or is called off
  useLayoutEffect(() => {
    if (!box.current) return;
    box.current.style.height = 'auto';
    box.current.style.height = `${Math.min(box.current.scrollHeight, 112)}px`;
  }, [draft.text, tape, draft.clip]);
  useEffect(() => () => {
    attempt.current++;
    recorder.current?.cancel();
  }, []);

  async function startTape() {
    const problem = whyNoRecording();
    if (problem) {
      toast(problem);
      return;
    }
    const mine = ++attempt.current;
    setTape({ waiting: true });
    try {
      const started = await record({ onLevel: (level, seconds) => mine === attempt.current && setTape({ level, seconds }), onLimit: stopTape });
      // Called off while the browser was still asking about the microphone.
      if (mine !== attempt.current) started.cancel();
      else recorder.current = started;
    } catch (error) {
      if (mine !== attempt.current) return;
      setTape(null);
      toast(error.message);
    }
  }

  async function stopTape() {
    const running = recorder.current;
    if (!running) return;
    recorder.current = null;
    attempt.current++;
    try {
      change({ clip: await running.finish(), text: '' });
    } catch (error) {
      toast(error.message);
    }
    setTape(null);
  }

  function dropTape() {
    attempt.current++;
    recorder.current?.cancel();
    recorder.current = null;
    setTape(null);
  }

  if (tape) {
    return html`
      <div class="row recording">
        <button type="button" class="tool" onClick=${dropTape} aria-label="Cancel recording"><${Icon} name="close" /></button>
        <div class="tape">${tape.waiting ? 'Waiting for the microphone…' : html`<i style=${`--level:${tape.level}`}></i><span>${clock(tape.seconds)}</span><b style=${`--done:${tape.seconds / MAX_SECONDS}`}></b>`}</div>
        <button type="button" class="tool live" disabled=${tape.waiting} onClick=${stopTape} aria-label="Stop recording"><${Icon} name="stop" /></button>
      </div>`;
  }

  if (draft.clip) {
    const discard = () => {
      URL.revokeObjectURL(draft.clip.url);
      change({ clip: null });
    };
    return html`
      <div class="row">
        <button type="button" class="tool" onClick=${discard} aria-label="Delete recording"><${Icon} name="close" /></button>
        <${Clip} url=${draft.clip.url} seconds=${draft.clip.seconds} bars=${draft.clip.bars} />
        <button class="tool go" disabled=${busy} aria-label="Send clue"><${Icon} name="send" /></button>
      </div>`;
  }

  return html`
    <div class="row">
      <button type="button" class="tool" onClick=${startTape} aria-label="Record a voice clue"><${Icon} name="mic" /></button>
      <textarea ref=${box} rows="1" maxlength="200" aria-label="Your clue" enterkeyhint="send" placeholder=${`A clue for ${prefix}…`} value=${draft.text}
        onInput=${(e) => { change({ text: e.target.value }); onType(); }}
        onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSend(); } }}></textarea>
      <button class="tool go" disabled=${busy || !draft.text.trim()} aria-label="Send clue"><${Icon} name="send" /></button>
    </div>`;
}

function OverDock() {
  const { view, me, who, isHost } = useTable();
  const [run, busy] = useAction();
  const next = who(view.round.result.nextId);
  const up = next && !next.gone ? next : null;
  const start = (random) => run(() => ask('next', { random }));
  if (view.match.round >= view.match.rounds) {
    return html`<div class="dock overdock"><p class="waiting">That was the last round. Rankings next…</p><span class="fuse"></span></div>`;
  }
  return html`
    <div class="dock overdock">
      ${up && html`<div class="upnext"><${Face} id=${up.id} size=${52} crown /><p>${up.id === me.id ? 'You’re the next Wordmaster' : `${up.name} is the next Wordmaster`}</p></div>`}
      ${up?.id === me.id
        ? html`<button class="big" disabled=${busy} onClick=${() => start(false)}>Choose my word</button>`
        : isHost
          ? html`<button class="big" disabled=${busy} onClick=${() => start(!up)}>${up ? 'Start the next round' : 'Pick the next Wordmaster at random'}</button>`
          : html`<p class="waiting">${up ? `Waiting for ${up.name}` : `Waiting for ${who(view.host)?.name ?? 'the host'}`}</p>`}
      <div class="options">
        ${up && (isHost || up.id === me.id) && html`<button class="link" disabled=${busy} onClick=${() => start(true)}>Pick at random</button>`}
        <${EndVote} />
      </div>
    </div>`;
}
