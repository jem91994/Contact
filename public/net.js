// The live connection to the server. It reconnects by itself and takes the same
// seat again, so a locked phone or a patchy signal doesn't cost anyone their place.

const params = new URLSearchParams(location.search);
// Each tab is its own player. /test adds ?seat=… so several can share one tab.
const SEAT = `contact:seat${params.get('seat') ?? ''}`;
const LAST = 'contact:last-seat';

const store = {
  get(area, key) {
    try { return JSON.parse(area().getItem(key)); } catch { return null; }
  },
  set(area, key, value) {
    try {
      if (value === null) area().removeItem(key);
      else area().setItem(key, JSON.stringify(value));
    } catch { /* private browsing: play on without it */ }
  },
};
const thisTab = () => sessionStorage;
const thisBrowser = () => localStorage;

export const remembered = {
  name: () => store.get(thisBrowser, 'contact:name') ?? '',
  saveName: (name) => store.set(thisBrowser, 'contact:name', name),
  muted: () => store.get(thisBrowser, 'contact:muted') ?? false,
  saveMuted: (muted) => store.set(thisBrowser, 'contact:muted', muted),
};

const listeners = new Set();
const waiting = new Map();
let socket = null;
let seat = store.get(thisTab, SEAT);
let count = 0;
let tries = 0;
let retry = 0;
let heard = 0;

/** Calls back with 'up', 'down', 'gone', or a message from the server. */
export function listen(callback) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

const tell = (...message) => listeners.forEach((callback) => callback(...message));

export const mySeat = () => seat;

function keepSeat(next) {
  seat = next;
  store.set(thisTab, SEAT, next);
  if (!params.has('seat')) store.set(thisBrowser, LAST, next);
}

/** Sends an action. Resolves with the answer, or throws with the reason it was refused. */
export function ask(action, details = {}) {
  return new Promise((resolve, reject) => {
    if (socket?.readyState !== WebSocket.OPEN) {
      reject(new Error('You’re offline for a moment. Try again when you’re back.'));
      return;
    }
    const n = ++count;
    waiting.set(n, { resolve, reject });
    socket.send(JSON.stringify({ n, do: action, with: details }));
  });
}

/** Sends something that doesn't need an answer. */
export function hint(action, details) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ do: action, with: details }));
}

export async function sitDown(action, details) {
  const taken = await ask(action, details);
  keepSeat({ code: taken.code, token: taken.token });
  return taken;
}

export function standUp() {
  keepSeat(null);
}

export function start() {
  clearTimeout(retry);
  const mine = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/live`);
  socket = mine;

  mine.onopen = async () => {
    tries = 0;
    heard = Date.now();
    try {
      if (await takeSeatAgain()) tell('up');
      else tell('gone');
    } catch { /* dropped again: onclose will retry */ }
  };

  mine.onmessage = ({ data }) => {
    heard = Date.now();
    const message = JSON.parse(data);
    if ('re' in message) {
      const answer = waiting.get(message.re);
      waiting.delete(message.re);
      if ('no' in message) answer?.reject(new Error(message.no));
      else answer?.resolve(message.ok);
      return;
    }
    if (message.bye) {
      // Opened in another tab: that tab has the seat now. Otherwise it's gone for good.
      if (message.bye === 'elsewhere') store.set(thisTab, SEAT, (seat = null));
      else keepSeat(null);
    }
    tell('message', message);
  };

  mine.onclose = () => {
    if (socket !== mine) return;
    for (const { reject } of waiting.values()) reject(new Error('The connection dropped. Try that again.'));
    waiting.clear();
    tell('down');
    retry = setTimeout(start, [300, 800, 1500, 3000][tries++] ?? 5000);
  };
}

async function takeSeatAgain() {
  if (seat) {
    const { back } = await ask('resume', seat);
    if (!back) keepSeat(null);
    return back;
  }
  // A new tab for a game this browser was already in: take the old seat if it's empty.
  const last = params.has('seat') ? null : store.get(thisBrowser, LAST);
  if (last && last.code === codeInAddress()) {
    const { back } = await ask('resume', { ...last, polite: true });
    if (back) keepSeat(last);
    return back;
  }
  return false;
}

export function codeInAddress() {
  return /^\/([a-z]{4})$/i.exec(location.pathname)?.[1].toUpperCase() ?? null;
}

function checkIn() {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send('{"ping":1}');
    const asked = Date.now();
    const mine = socket;
    setTimeout(() => { if (heard < asked && socket === mine) mine.close(); }, 6000);
  } else if (socket?.readyState !== WebSocket.CONNECTING) {
    start();
  }
}

// Keeps free hosting awake while people play, and notices when the line goes dead.
setInterval(checkIn, 20_000);
addEventListener('online', checkIn);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && checkIn());
