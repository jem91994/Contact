// The page's outer shell: keeps the latest picture of the game from the server,
// and decides which screen, sound and animation go with it.

import { html, render, useEffect, useErrorBoundary, useMemo, useRef, useState } from './vendor/preact-htm.js';
import { ask, codeInAddress, listen, sitDown, standUp, start } from './net.js';
import { buzz, isMuted, play, setMuted } from './sound.js';
import { Face, Icon, Table, Word, plural, useAction, useTable } from './parts.js';
import { Final, Home, Lobby, Picking, share } from './screens.js';
import { Play } from './play.js';
import { Rules } from './rules.js';

// How long each big moment holds the stage, in milliseconds.
const DRAMA = { match: 3600, miss: 3900, block: 2800, cracked: 1500 };
const IMPACT = 380; // the chat catches up just after the circles meet

// /test opens phones with ?as=Ana so they walk straight in.
const AS = new URLSearchParams(location.search).get('as');

function App() {
  const [ready, setReady] = useState(false);
  const [online, setOnline] = useState(false);
  const [view, setView] = useState(null);
  const [show, setShow] = useState(null);
  const [spin, setSpin] = useState(null);
  const [typing, setTyping] = useState([]);
  const [message, setMessage] = useState(null);
  const [menu, setMenu] = useState(false);
  const [site, setSite] = useState(null); // BoredSquad's address, if it's there
  const shareBase = useRef(null);
  const wide = useWide();
  const [broken] = useErrorBoundary((error) => console.error(error));

  const toast = useMemo(() => {
    let timer;
    return (text) => {
      clearTimeout(timer);
      setMessage(text);
      timer = setTimeout(() => setMessage(null), 3600);
    };
  }, []);

  useEffect(() => {
    let latest = null;
    let held = 0;
    let clearing = 0;
    let shows = 0;
    const typists = new Map();

    const showTyping = () => setTyping([...typists.keys()]);
    const stopTyping = (id) => {
      clearTimeout(typists.get(id));
      if (typists.delete(id)) showTyping();
    };

    function receive({ view: next, effects }) {
      const contact = next.round?.contact;
      if (contact) {
        // The server says how long is left; turn that into times on this device's clock.
        contact.goAt = performance.now() + contact.toGo;
        contact.endsAt = performance.now() + contact.left;
      }
      latest = next;
      const first = effects[0];
      const drama = effects.find((e) => DRAMA[e.type]);
      if (drama) {
        clearTimeout(clearing);
        clearTimeout(held);
        setShow({ ...drama, key: ++shows });
        setTimeout(() => play(drama.type), 130);
        buzz(drama.type === 'block' ? 80 : drama.type === 'miss' ? 30 : [40, 60, 90]);
        clearing = setTimeout(() => setShow(null), DRAMA[drama.type]);
        held = setTimeout(() => { held = 0; setView(latest); }, IMPACT);
      } else if (!held) {
        setView(next);
      }
      if (first?.type === 'contact') {
        clearTimeout(clearing);
        setShow(null);
        play('contact');
        buzz([60, 40, 60]);
        // Two people have to act right now, so don't leave them in the menu.
        const giver = next.round.feed.find((item) => item.id === first.id)?.by;
        if (next.you === giver || next.you === next.round.wordmaster) setMenu(false);
      }
      if (first?.type === 'not') play('not');
      if (effects.some((e) => e.type === 'final')) play('final');
      if (first?.type === 'clue') {
        stopTyping(first.by);
        if (first.by !== next.you) play('clue');
      }
      if (first?.type === 'spin') setSpin({ ...first, landed: false });
      else if (next.phase !== 'picking') setSpin(null);
      const path = `/${next.code}`;
      if (location.pathname !== path) history.replaceState(null, '', path + location.search);
      setReady(true);
    }

    const forget = () => {
      clearTimeout(held);
      clearTimeout(clearing);
      held = 0;
      setView(null);
      setShow(null);
      setMenu(false);
    };

    const stop = listen((kind, note) => {
      if (kind === 'down') return setOnline(false);
      if (kind === 'up') return setOnline(true);
      if (kind === 'gone') {
        forget();
        setOnline(true);
        const home = () => setReady(true);
        const code = codeInAddress();
        if (AS) sitDown(code ? 'join' : 'create', { code, name: AS }).catch(home);
        else home();
        return undefined;
      }
      if (note.hello) {
        shareBase.current = note.hello.share;
        setSite(note.hello.site);
      }
      if (note.view) receive(note);
      if (note.typing) {
        clearTimeout(typists.get(note.typing));
        typists.set(note.typing, setTimeout(() => stopTyping(note.typing), 4000));
        showTyping();
      }
      if (note.bye) {
        forget();
        history.replaceState(null, '', '/' + location.search);
        if (note.bye === 'elsewhere') toast('You opened this game in another tab');
      }
      return undefined;
    });
    start();
    return stop;
  }, []);

  const table = useMemo(() => {
    if (!view) return null;
    const people = new Map(view.players.map((p) => [p.id, p]));
    return {
      view,
      me: people.get(view.you),
      who: (id) => people.get(id),
      isHost: view.host === view.you,
      isWordmaster: view.round?.wordmaster === view.you,
      toast,
    };
  }, [view]);

  // A round starting or ending is worth seeing, so get the menu out of the way.
  useEffect(() => setMenu(false), [view?.phase]);

  // /test shows several players side by side and needs to know which game to join.
  useEffect(() => {
    if (view && parent !== window) parent.postMessage({ contact: view.code }, location.origin);
  }, [view?.code]);

  if (broken) {
    return html`
      <div class="app"><main class="picking">
        <h2>Something went wrong on this screen</h2>
        <p>Your place in the game is safe.</p>
        <button class="big" onClick=${() => location.reload()}>Rejoin the game</button>
      </main></div>`;
  }
  if (!ready) return html`<div class="app"><p class="loading">${online ? 'Loading…' : 'Connecting…'}</p></div>`;

  const address = view && `${shareBase.current ?? location.origin}/${view.code}`;
  const openMenu = () => setMenu(true);
  const inRound = view && (view.phase === 'playing' || view.phase === 'over');
  // Don't let a red screen give away who the spinner is about to land on.
  const role = table?.isWordmaster && view.phase !== 'over' && view.phase !== 'final' && (!spin || spin.landed) ? 'master' : 'guesser';

  return html`
    <div class=${`app ${role} ${inRound && wide ? 'wide' : ''}`}>
      <${Table.Provider} value=${table}>
        ${!view && html`<${Home} key=${codeInAddress()} invited=${codeInAddress()} site=${site} onSeated=${() => {}} toast=${toast} />`}
        ${view?.phase === 'lobby' && html`<${Lobby} address=${address} openMenu=${openMenu} />`}
        ${view?.phase === 'picking' && html`<${Picking} key=${view.round.number + view.round.wordmaster} spin=${spin} setSpin=${setSpin} openMenu=${openMenu} />`}
        ${view?.phase === 'final' && html`<${Final} site=${site} openMenu=${openMenu} />`}
        ${inRound && html`
          <${Play} key=${view.round.number} show=${show} typing=${typing} openMenu=${openMenu}
            sidebar=${wide && html`<aside class="sidebar"><${Details} address=${address} /></aside>`} />`}
        ${view && html`<${Menu} open=${menu && !(wide && inRound)} close=${() => setMenu(false)} address=${address} />`}
      </${Table.Provider}>
      ${!online && html`<p class="offline" role="status">Reconnecting…</p>`}
      ${message && html`<p class="toast" role="status" key=${message}>${message}</p>`}
    </div>`;
}

// ---------------------------------------------------------------- menu

function Menu({ open, close, address }) {
  const dialog = useRef(null);
  useEffect(() => {
    if (open && !dialog.current.open) dialog.current.showModal();
    if (!open && dialog.current.open) dialog.current.close();
  }, [open]);
  return html`
    <dialog ref=${dialog} class="menu" onClose=${close} onClick=${(e) => e.target === dialog.current && close()}>
      ${open && html`<div class="sheet"><button class="plain corner" onClick=${close} aria-label="Close"><${Icon} name="close" /></button><${Details} address=${address} close=${close} /></div>`}
    </dialog>`;
}

/** Players, used words, rules and settings. A pop-up on phones, a sidebar on big screens. */
function Details({ address, close = () => {} }) {
  const { view, me, isHost, isWordmaster, toast } = useTable();
  const [run] = useAction();
  const [quiet, setQuiet] = useState(isMuted());
  const [leaving, setLeaving] = useState(false);
  const [removing, setRemoving] = useState(null);
  const { round, phase } = view;
  const people = view.players.filter((p) => !p.gone);
  const points = new Map(view.match?.scores.map((s) => [s.id, s.total]));
  people.sort((a, b) => (points.get(b.id) ?? 0) - (points.get(a.id) ?? 0));
  const voted = round?.giveUp?.votes.includes(me.id);

  return html`
    <section>
      <h2>Game ${view.code}</h2>
      <button class="small" onClick=${() => share(address, toast)}><${Icon} name="share" size=${20} />Send the link</button>
    </section>

    <section>
      <h3>Players</h3>
      <ul class="people">
        ${people.map((p) => html`
          <li key=${p.id}>
            <${Face} id=${p.id} size=${34} crown=${phase !== 'final' && round?.wordmaster === p.id} />
            <span>${p.name}${p.id === me.id ? ' (you)' : ''}<small>${[!p.online && 'Away', points.has(p.id) && plural(points.get(p.id), 'point')].filter(Boolean).join(', ')}</small></span>
            ${isHost && p.id !== me.id && (removing === p.id
              ? html`<button class="link" onClick=${() => run(() => ask('kick', { id: p.id }))}>Yes, remove</button>`
              : html`<button class="link" onClick=${() => setRemoving(p.id)}>Remove</button>`)}
          </li>`)}
      </ul>
    </section>

    ${phase === 'playing' && html`
      <section>
        <h3>Out of play this round</h3>
        ${round.used.length ? html`<p class="used">${round.used.map(({ word, how }) => html`<${Word} key=${word} class=${how}>${word}</${Word}>`)}</p>` : html`<p>Blocked and matched words are listed here.</p>`}
      </section>`}

    <details class="rules-fold"><summary>How to play</summary><${Rules} /></details>

    <section class="controls">
      <button class="link" onClick=${() => { setMuted(!quiet); setQuiet(!quiet); }}>${quiet ? 'Turn sound on' : 'Turn sound off'}</button>
      ${phase === 'playing' && !isWordmaster && html`
        <button class="link" onClick=${() => run(() => ask('giveUp', { on: !voted }))}>
          ${voted ? 'Keep playing after all' : 'Give up and see the word'}
          ${round.giveUp.votes.length > 0 && html`<small>${round.giveUp.votes.length} of ${round.giveUp.needed} votes</small>`}
        </button>`}
      ${phase === 'playing' && (isHost || isWordmaster) && html`<button class="link" onClick=${() => run(async () => { await ask('endRound'); close(); })}>End this round</button>`}
      ${leaving
        ? html`<button class="link danger" onClick=${() => run(async () => { standUp(); await ask('leave'); })}>Yes, leave the game</button>`
        : html`<button class="link" onClick=${() => setLeaving(true)}>Leave the game</button>`}
    </section>`;
}

// ---------------------------------------------------------------- fitting the screen

function useWide() {
  const query = useMemo(() => matchMedia('(min-width: 960px) and (min-height: 480px)'), []);
  const [wide, setWide] = useState(query.matches);
  useEffect(() => {
    const update = () => setWide(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return wide;
}

// Phone keyboards cover the page instead of resizing it, so follow the part that's visible.
const visible = window.visualViewport;
function fit() {
  document.documentElement.style.setProperty('--height', `${visible.height}px`);
  document.documentElement.style.setProperty('--shift', `${visible.offsetTop}px`);
}
if (visible) {
  visible.addEventListener('resize', fit);
  visible.addEventListener('scroll', fit);
  fit();
}

render(html`<${App} />`, document.getElementById('root'));
