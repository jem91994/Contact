// Everything before the first clue: arriving, gathering, and choosing the key word.

import { html, useEffect, useRef, useState } from './vendor/preact-htm.js';
import { renderSVG } from './vendor/uqr.js';
import { account, beGuest, leaderboardLink, loginLink } from './account.js';
import { ask, remembered, sitDown } from './net.js';
import { play } from './sound.js';
import { EndVote, Face, Icon, Standings, Tiles, Word, WordField, names, plural, useAction, useTable } from './parts.js';
import { Rules } from './rules.js';

// ---------------------------------------------------------------- arriving

export function Home({ invited, site, onSeated, toast }) {
  const [member, setMember] = useState(account());
  const [name, setName] = useState(remembered.name() || member?.name || '');
  const [code, setCode] = useState('');
  const [host, setHost] = useState(null); // who's in the game this link points to
  const [run, busy] = useAction(toast);
  const nameInput = useRef(null);

  useEffect(() => {
    if (invited) ask('look', { code: invited }).then(setHost, () => {});
  }, [invited]);

  const enter = (action, details) => run(async () => {
    if (!name.trim()) {
      nameInput.current.focus();
      throw new Error('Type your name first.');
    }
    remembered.saveName(name.trim());
    onSeated(await sitDown(action, { ...details, name, pass: member?.pass }));
  });

  const joining = invited && host?.found;
  return html`
    <main class="home">
      <div class="hero" aria-hidden="true">
        <span class="orb left"><i class="lens"></i></span>
        <span class="orb right"></span>
      </div>
      <h1>Contact</h1>
      <p class="pitch">One of you has a secret word. The rest of you have to think alike to get it.</p>
      ${invited && host && !host.found && html`<p class="notice">Game ${invited} has ended. You can start a new one.</p>`}
      ${joining && html`<p class="notice">${host.names.length ? `${list(host.names)} ${host.names.length === 1 ? 'is' : 'are'} waiting in game ${invited}.` : `You’re invited to game ${invited}.`}</p>`}

      <form class="enter" onSubmit=${(e) => { e.preventDefault(); if (joining) enter('join', { code: invited }); else if (code.length === 4) enter('join', { code }); else enter('create', {}); }}>
        <label>Your name
          <input ref=${nameInput} value=${name} maxlength="16" autocomplete="nickname" enterkeyhint="go" onInput=${(e) => setName(e.target.value)} />
        </label>
        ${joining
          ? html`<button class="big" disabled=${busy}>Join the game</button>`
          : html`
            <button type="button" class="big" disabled=${busy} onClick=${() => enter('create', {})}>Start a game</button>
            <div class="join">
              <label>Got a code?
                <input class="typed" value=${code} maxlength="4" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck=${false} placeholder="ABCD"
                  onInput=${(e) => { const next = e.target.value.toUpperCase().replace(/[^A-Z]/g, ''); setCode(next); e.target.value = next; }} />
              </label>
              <button class="big quiet" disabled=${busy || code.length !== 4}>Join</button>
            </div>`}
      </form>
      ${member
        ? html`<p class="account">Your scores save to ${member.name} on BoredSquad. <button class="link" onClick=${() => { beGuest(); setMember(null); }}>Play as a guest</button></p>`
        : site && html`<p class="account"><a class="link" href=${loginLink(site, invited)}>Log in to BoredSquad</a> to save your scores</p>`}
      <details class="rules-fold"><summary>How to play</summary><${Rules} /></details>
    </main>`;
}

const list = (people) => (people.length < 3 ? people.join(' and ') : `${people.slice(0, -1).join(', ')}, and ${people.at(-1)}`);

// ---------------------------------------------------------------- gathering

export function Lobby({ address, openMenu }) {
  const { view, me, who, isHost, toast } = useTable();
  const [run, busy] = useAction();
  const people = view.players.filter((p) => !p.gone);
  const missing = Math.max(0, 3 - people.length);
  const volunteer = view.volunteer && who(view.volunteer);
  const mine = view.volunteer === me.id;

  return html`
    <main class="lobby">
      <header class="lobbybar">
        <span>Game code</span>
        <button class="plain" onClick=${openMenu} aria-label="Menu"><${Icon} name="menu" /></button>
      </header>

      <section class="invite">
        <div>
          <${Tiles} letters=${view.code} size=${58} label=${`Game code ${[...view.code].join(' ')}`} />
          <p>Friends can scan this, open the link, or type the code.</p>
          <button class="small" onClick=${() => share(address, toast)}><${Icon} name="share" size=${20} />Send the link</button>
        </div>
        <div class="qr" aria-hidden="true" dangerouslySetInnerHTML=${{ __html: renderSVG(address, { border: 1, pixelSize: 10 }) }}></div>
      </section>

      <section class="crowd" aria-label="Players">
        ${people.map((p) => html`
          <div class="person" key=${p.id}>
            <${Face} id=${p.id} size=${74} crown=${view.volunteer === p.id} />
            <span>${p.name}${p.id === me.id ? ' (you)' : p.online ? '' : ' (away)'}</span>
          </div>`)}
        ${Array.from({ length: missing }, (_, i) => html`<div class="person empty" key=${`e${i}`}><span class="face" style="--size:74px"></span><span>${i === 0 ? 'Waiting…' : ' '}</span></div>`)}
      </section>

      <section class="crownpick">
        <${Icon} name="crown" size=${30} />
        <p>${mine ? 'You’re the first Wordmaster.' : volunteer ? `${volunteer.name} will be the first Wordmaster.` : 'Nobody has offered to be Wordmaster, so one will be picked at random.'}</p>
        ${(mine || !volunteer) && html`<button class="small" onClick=${() => run(() => ask('volunteer', { on: !mine }))}>${mine ? 'Never mind' : 'I’ll do it'}</button>`}
      </section>

      <footer class="dock">
        ${missing === 0 && html`<p class="length">${people.length} players, so the match is ${people.length} rounds</p>`}
        ${isHost
          ? html`
            <div class="countdowns" role="group" aria-label="Countdown length in seconds">
              <span>Countdown seconds</span>
              ${[5, 8, 10, 15].map((s) => html`<button key=${s} aria-pressed=${view.seconds === s} onClick=${() => run(() => ask('setCountdown', { seconds: s }))}>${s}</button>`)}
            </div>
            <button class="big" disabled=${busy || missing > 0} onClick=${() => run(() => ask('start'))}>
              ${missing ? `You need ${missing} more ${missing === 1 ? 'player' : 'players'}` : 'Start'}
            </button>`
          : html`<p class="waiting">${missing ? `Waiting for ${missing} more ${missing === 1 ? 'player' : 'players'}` : `Waiting for ${who(view.host)?.name ?? 'the host'} to start`}</p>`}
      </footer>
    </main>`;
}

export async function share(address, toast) {
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share({ title: 'Contact', text: 'Play Contact with me', url: address });
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(address);
  } catch {
    // Plain http pages can't use the clipboard directly.
    const box = Object.assign(document.createElement('textarea'), { value: address });
    document.body.append(box);
    box.select();
    document.execCommand('copy');
    box.remove();
  }
  toast('Link copied');
}

// ---------------------------------------------------------------- choosing the key word

export function Picking({ spin, setSpin, openMenu }) {
  const { view, me, who, isHost, isWordmaster } = useTable();
  const [run] = useAction();
  const spinning = useSpin(spin, setSpin);
  const master = who(view.round.wordmaster);

  if (spinning) {
    return html`
      <main class="picking">
        <div class="wheel">
          ${spin.among.map((id) => html`<${Face} key=${id} id=${id} size=${78} class=${id === spinning.id ? 'lit' : 'dim'} crown=${spinning.done && id === spin.chosen} />`)}
        </div>
        <h2>${spinning.done ? (spin.chosen === me.id ? 'You’re the Wordmaster' : `${who(spin.chosen)?.name} is the Wordmaster`) : 'Picking a Wordmaster…'}</h2>
      </main>`;
  }

  if (isWordmaster) return html`<${ChooseWord} openMenu=${openMenu} />`;

  return html`
    <main class="picking">
      <button class="plain corner" onClick=${openMenu} aria-label="Menu"><${Icon} name="menu" /></button>
      <${Face} id=${master.id} size=${120} crown class="thinking" />
      <h2>${master.name} is choosing a word</h2>
      <p>You’ll see its first letter. You won’t know how long it is.</p>
      <p class="length">Round ${view.match.round} of ${view.match.rounds}</p>
      ${isHost && html`<button class="small" onClick=${() => run(() => ask('next', { random: true }))}>Pick someone else</button>`}
      <${EndVote} />
    </main>`;
}

function ChooseWord({ openMenu }) {
  const [idea, setIdea] = useState(null);
  const [run] = useAction();
  return html`
    <main class="picking choose">
      <button class="plain corner" onClick=${openMenu} aria-label="Menu"><${Icon} name="menu" /></button>
      <h2>Choose your key word</h2>
      <p>Any dictionary word, but not a name. The others will see its first letter and nothing else.</p>
      <${WordField} look="ink" focus label="Key word" placeholder="One word" fill=${idea}
        button=${(typed) => (typed ? html`Lock in <${Word}>${typed}</${Word}>` : 'Lock it in')}
        submit=${(word, { sure }) => ask('pickWord', { word, sure })}
        footer=${html`
          <div class="side">
            <button type="button" class="link" onClick=${() => run(async () => setIdea(await ask('idea')))}>Give me an idea</button>
            <button type="button" class="link" onClick=${() => run(() => ask('next', { random: true }))}>Let someone else do it</button>
          </div>`} />
      <${EndVote} />
    </main>`;
}

// ---------------------------------------------------------------- the final rankings

export function Final({ site, openMenu }) {
  const table = useTable();
  const { view, who, isHost } = table;
  const { scores, played, endedBy } = view.match;
  const [run, busy] = useAction();
  const winners = scores.filter((s) => s.rank === 1);
  const title = !(scores[0]?.total > 0)
    ? 'Nobody scored this time'
    : winners.length > 1
      ? `${names(winners.map((s) => s.id), table, { capital: true })} tie for first`
      : winners[0].id === view.you ? 'You win the match' : `${who(winners[0].id).name} wins the match`;
  const [first, second, third] = scores;

  return html`
    <main class="final">
      <button class="plain corner" onClick=${openMenu} aria-label="Menu"><${Icon} name="menu" /></button>
      <div class="podium" aria-hidden="true">
        ${[second, first, third].map((s, i) => s && html`
          <div class=${`step place-${s.rank}`} key=${s.id} style=${`--wait:${[0.45, 0.9, 0][i]}s`}>
            <${Face} id=${s.id} size=${s.rank === 1 ? 92 : 68} />
            <div class="block-up"><b>${s.rank}</b></div>
          </div>`)}
      </div>
      <h2>${title}</h2>
      <p>${endedBy === 'vote' ? `You voted to stop after ${plural(played, 'round')}` : `After ${plural(played, 'round')}`}</p>
      <section class="card"><${Standings} scores=${scores} detail /></section>
      ${site && html`<p class="account"><a class="link" href=${leaderboardLink(site)} target="_blank">See the leaderboard</a></p>`}
      <footer class="dock">
        ${isHost
          ? html`<button class="big" disabled=${busy} onClick=${() => run(() => ask('playAgain'))}>Play again</button>`
          : html`<p class="waiting">Waiting for ${who(view.host)?.name ?? 'the host'} to start another match</p>`}
      </footer>
    </main>`;
}

/** Steps through the faces, slowing down, and lands on the chosen one. */
function useSpin(spin, setSpin) {
  const [step, setStep] = useState(null);
  useEffect(() => {
    if (!spin) return undefined;
    const { among, chosen } = spin;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const total = calm ? 0 : among.indexOf(chosen) + among.length * Math.max(2, Math.ceil(12 / among.length));
    let timer;
    const turn = (n) => {
      if (n < total) {
        setStep({ id: among[n % among.length], done: false });
        play('spin');
        timer = setTimeout(() => turn(n + 1), 60 + 260 * (n / total) ** 3);
        return;
      }
      setStep({ id: chosen, done: true });
      setSpin((s) => s && { ...s, landed: true });
      play('contact');
      timer = setTimeout(() => setSpin(null), 1600);
    };
    turn(0);
    return () => clearTimeout(timer);
  }, [spin?.chosen, Boolean(spin)]);
  return spin ? step ?? { id: null, done: false } : null;
}
