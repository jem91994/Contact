// Serves the page and keeps every player's screen in step.
//
//   Browser -> server   { n: 7, do: 'contact', with: { id: 3, word: 'earth' } }
//   Server -> browser   { re: 7, ok: {...} }  or  { re: 7, no: 'why not' }
//                       (nothing, if it was sent without an n)
//                       { view: {...}, effects: [...] }  whenever anything changes
//
// Games live in memory, so restarting the server ends them.

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { randomBytes } from 'node:crypto';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { WebSocketServer } from 'ws';
import { findSite, sendResults } from './results.js';
import { Refused, Room } from './room.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const CODE_LETTERS = 'BCDGHJLMNPQRSTVWXZ'; // no vowels, so codes never spell anything
const MAX_ROOMS = 2000;

const rooms = new Map(); // code -> { room, sockets: Map(playerId -> socket) }

// ---------------------------------------------------------------- rooms

function openRoom() {
  if (rooms.size >= MAX_ROOMS) throw new Refused('The server is full right now. Try again in a while.');
  let code;
  do {
    code = Array.from(randomBytes(4), (b) => CODE_LETTERS[b % CODE_LETTERS.length]).join('');
  } while (rooms.has(code));
  const table = { room: null, sockets: new Map() };
  table.room = new Room(code, { notify: (effects) => announce(table, effects) });
  rooms.set(code, table);
  return table;
}

function findRoom(code) {
  return rooms.get(String(code ?? '').trim().toUpperCase()) ?? null;
}

function announce(table, effects) {
  broadcast(table, effects);
  const { room } = table;
  // A match can end by a vote, after the last round, or because someone left mid-vote.
  if (room.phase !== 'final' || table.saved === room.match) return;
  table.saved = room.match;
  if (!room.match.played) return;
  sendResults(room.matchView().scores.map(({ id, total }) => ({ points: total, pass: room.players.get(id).pass ?? null })));
}

function broadcast({ room, sockets }, effects) {
  for (const [id, socket] of sockets) {
    const player = room.players.get(id);
    if (player.gone) {
      sockets.delete(id);
      Object.assign(socket, { table: null, player: null });
      send(socket, { bye: 'removed' });
    } else {
      send(socket, { view: room.viewFor(player), effects: room.effectsFor(player, effects) });
    }
  }
}

setInterval(() => {
  for (const [code, { room }] of rooms) {
    if (!room.sweep()) continue;
    room.close();
    rooms.delete(code);
  }
}, 30_000).unref();

// ---------------------------------------------------------------- live connections

const http = createServer(handle);
const live = new WebSocketServer({ server: http, path: '/live', maxPayload: 16 * 1024 });

live.on('connection', async (socket, request) => {
  Object.assign(socket, { table: null, player: null, alive: true, allowance: 30, refilled: Date.now() });
  socket.on('pong', () => { socket.alive = true; });
  socket.on('error', () => {});
  socket.on('close', () => unseat(socket));
  socket.on('message', (raw) => {
    socket.alive = true;
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message?.ping) return send(socket, { pong: 1 });
    if (typeof message?.do !== 'string') return;
    const answer = (body) => { if (message.n) send(socket, { re: message.n, ...body }); };
    try {
      if (!allowed(socket)) throw new Refused('Slow down a little.');
      answer({ ok: run(socket, message.do, message.with ?? {}) ?? {} });
    } catch (error) {
      if (!(error instanceof Refused)) console.error(error);
      answer({ no: error instanceof Refused ? error.message : 'Something went wrong. Try that again.' });
    }
  });
  send(socket, { hello: { share: shareAddress(request), site: await findSite() } });
});

// Spots phones that dropped off the network without saying goodbye.
setInterval(() => {
  for (const socket of live.clients) {
    if (!socket.alive) {
      socket.terminate();
      continue;
    }
    socket.alive = false;
    socket.ping();
  }
}, 15_000).unref();

const DOORWAY = {
  create(socket, { name, pass }) {
    const table = openRoom();
    try {
      return seat(socket, table, table.room.join(name), pass);
    } catch (error) {
      rooms.delete(table.room.code);
      throw error;
    }
  },

  look(_socket, { code }) {
    const table = findRoom(code);
    return { found: Boolean(table), names: table?.room.present().map((p) => p.name) ?? [] };
  },

  join(socket, { code, name, pass }) {
    const table = findRoom(code);
    if (!table) throw new Refused('No game with that code. Check it and try again.');
    return seat(socket, table, table.room.join(name), pass);
  },

  /** Coming back after a refresh, a locked phone, or a dropped connection. */
  resume(socket, { code, token, polite }) {
    const table = findRoom(code);
    const player = table?.room.byToken(token);
    if (!player) return { back: false };
    if (polite && player.online) return { back: false };
    return { back: true, ...seat(socket, table, player) };
  },
};

function run(socket, action, details) {
  if (Object.hasOwn(DOORWAY, action)) {
    if (socket.table && action !== 'look') unseat(socket);
    return DOORWAY[action](socket, details);
  }
  if (!socket.table) throw new Refused('You’re not in a game. Refresh the page to rejoin.');
  const { table, player } = socket;
  if (action === 'typing') {
    for (const [id, other] of table.sockets) if (id !== player.id) send(other, { typing: player.id });
    return {};
  }
  return table.room.act(player, action, details);
}

/** A new player may bring a pass from BoredSquad, which goes back with their score. */
function seat(socket, table, player, pass) {
  if (typeof pass === 'string' && pass.length < 1000) player.pass = pass;
  const old = table.sockets.get(player.id);
  if (old && old !== socket) {
    Object.assign(old, { table: null, player: null });
    send(old, { bye: 'elsewhere' });
  }
  table.sockets.set(player.id, socket);
  Object.assign(socket, { table, player });
  const { room } = table;
  room.setOnline(player, true);
  send(socket, { view: room.viewFor(player), effects: [] });
  return { code: room.code, token: player.token };
}

function unseat(socket) {
  const { table, player } = socket;
  if (!table) return;
  Object.assign(socket, { table: null, player: null });
  if (table.sockets.get(player.id) !== socket) return;
  table.sockets.delete(player.id);
  table.room.setOnline(player, false);
}

function send(socket, message) {
  if (socket.readyState === 1) socket.send(JSON.stringify(message));
}

function allowed(socket) {
  const now = Date.now();
  socket.allowance = Math.min(30, socket.allowance + ((now - socket.refilled) / 1000) * 10);
  socket.refilled = now;
  if (socket.allowance < 1) return false;
  socket.allowance--;
  return true;
}

// ---------------------------------------------------------------- web requests

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

const SAFETY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': [
    "default-src 'self'",
    "connect-src 'self' ws: wss:",
    "img-src 'self' data:",
    "media-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "frame-ancestors 'self'",
    "base-uri 'none'",
  ].join('; '),
};

async function handle(request, response) {
  const { pathname } = new URL(request.url, 'http://localhost');
  try {
    if (pathname === '/healthz') return reply(response, 200, 'ok');
    if (pathname.startsWith('/voice/')) return await voice(request, response, pathname.split('/').slice(2));
    if (request.method !== 'GET' && request.method !== 'HEAD') return reply(response, 405, 'Not allowed');
    if (pathname === '/' || /^\/[a-z]{4}$/i.test(pathname) && pathname !== '/test') return await file(request, response, '/index.html');
    if (pathname === '/test') return await file(request, response, '/solo.html');
    return await file(request, response, decodeURIComponent(pathname));
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'EISDIR' && !(error instanceof URIError)) console.error(error);
    if (!response.headersSent) reply(response, 404, 'Not found');
  }
}

function reply(response, status, body, headers = {}) {
  const type = typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json';
  response.writeHead(status, { 'Content-Type': type, ...SAFETY, ...headers });
  response.end(typeof body === 'string' ? body : JSON.stringify(body));
}

const zipped = new Map();

async function file(request, response, pathname) {
  const path = normalize(join(PUBLIC, pathname));
  if (!path.startsWith(PUBLIC + sep)) return reply(response, 404, 'Not found');
  const { size, mtimeMs } = await stat(path);
  const etag = `"${size.toString(36)}-${Math.floor(mtimeMs).toString(36)}"`;
  const type = TYPES[extname(path)] ?? 'application/octet-stream';
  const headers = {
    'Content-Type': type,
    ETag: etag,
    // Fonts never change. Everything else is checked each time, so an update shows at once.
    'Cache-Control': extname(path) === '.woff2' ? 'public, max-age=31536000, immutable' : 'no-cache',
    ...SAFETY,
  };
  if (request.headers['if-none-match'] === etag) {
    response.writeHead(304, headers);
    return response.end();
  }
  let body = await readFile(path);
  if (/text|javascript|svg|json/.test(type) && /\bgzip\b/.test(request.headers['accept-encoding'] ?? '')) {
    if (zipped.get(path)?.etag !== etag) zipped.set(path, { etag, body: gzipSync(body) });
    body = zipped.get(path).body;
    headers['Content-Encoding'] = 'gzip';
    headers.Vary = 'Accept-Encoding';
  }
  headers['Content-Length'] = body.length;
  response.writeHead(200, headers);
  response.end(request.method === 'HEAD' ? undefined : body);
}

// ---------------------------------------------------------------- voice clues

const AUDIO = ['audio/wav', 'audio/webm', 'audio/mp4', 'audio/ogg'];
const MAX_CLIP = 1024 * 1024;
const MAX_CLIPS_PER_ROUND = 80;

// POST /voice/CODE stores a recording. GET /voice/CODE/ID plays it back.
async function voice(request, response, [code, id]) {
  const table = findRoom(code);
  if (!table) return reply(response, 404, 'Not found');
  const { room } = table;

  if (request.method === 'POST') {
    const player = room.byToken(request.headers['x-seat']);
    const type = String(request.headers['content-type']).split(';')[0];
    if (!player) return reply(response, 403, { error: 'You’re not in this game.' });
    if (room.phase !== 'playing' || room.round.wordmasterId === player.id) return reply(response, 409, { error: 'You can’t record a clue right now.' });
    if (!AUDIO.includes(type)) return reply(response, 415, { error: 'That recording is in a format we can’t play.' });
    if (room.clips.size >= MAX_CLIPS_PER_ROUND) return reply(response, 429, { error: 'That’s a lot of recordings. Type this one.' });
    const body = await readBody(request, MAX_CLIP);
    if (!body?.length) {
      // Phones have been known to send nothing at all, which is a different problem from sending too much.
      console.warn(`Refused a recording: ${body ? 'it was empty' : 'over 1 MB'} (${type}, ${request.headers['user-agent']})`);
      return body
        ? reply(response, 400, { error: 'That recording arrived with no sound in it. Try again, or type your clue.' })
        : reply(response, 413, { error: 'That recording is too long.' });
    }
    const details = clipDetails(request.headers['x-clip']);
    const clip = { id: randomBytes(9).toString('base64url'), by: player.id, type, body, ...details };
    room.clips.set(clip.id, clip);
    return reply(response, 200, { id: clip.id });
  }

  const clip = room.clips.get(id);
  if (!clip) return reply(response, 404, 'Not found');
  const { body, type } = clip;
  const headers = { ...SAFETY, 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600' };
  // iPhones only play audio from servers that can send part of a file.
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '');
  if (range && (range[1] || range[2])) {
    const from = range[1] ? Number(range[1]) : Math.max(0, body.length - Number(range[2]));
    const to = range[1] && range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
    if (from > to || from >= body.length) return reply(response, 416, 'Out of range', { 'Content-Range': `bytes */${body.length}` });
    response.writeHead(206, { ...headers, 'Content-Range': `bytes ${from}-${to}/${body.length}`, 'Content-Length': to - from + 1 });
    return response.end(body.subarray(from, to + 1));
  }
  response.writeHead(200, { ...headers, 'Content-Length': body.length });
  return response.end(body);
}

function clipDetails(header) {
  let details = {};
  try {
    details = JSON.parse(header);
  } catch { /* a clip without details still plays */ }
  const seconds = Math.min(60, Math.max(0, Number(details?.seconds) || 0));
  const bars = Array.isArray(details?.bars) ? details.bars.slice(0, 40).map((b) => Math.min(100, Math.max(0, Math.round(Number(b) || 0)))) : [];
  return { seconds: Math.round(seconds * 10) / 10, bars };
}

/** Resolves to the whole upload, or null if it's too big. */
async function readBody(request, limit) {
  const parts = [];
  let size = 0;
  // Reads to the end even when it's too big: hanging up early would lose our answer.
  for await (const part of request) {
    size += part.length;
    if (size <= limit) parts.push(part);
    else if (size > limit * 8) request.destroy();
  }
  return size > limit ? null : Buffer.concat(parts);
}

// ---------------------------------------------------------------- starting up

function homeAddresses() {
  // Home Wi-Fi is nearly always 192.168.… or 10.…; the rest tend to be VPNs and virtual machines.
  const likely = (address) => ['192.168.', '10.'].findIndex((start) => address.startsWith(start)) >>> 0;
  return Object.values(networkInterfaces())
    .flat()
    .filter((net) => net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.'))
    .map((net) => net.address)
    .sort((a, b) => likely(a) - likely(b));
}

/** "localhost" means nothing to a phone, so invites use this computer's Wi-Fi address instead. */
function shareAddress(request) {
  const [host] = String(request.headers.host).split(':');
  const [address] = homeAddresses();
  const isLocal = host === 'localhost' || host === '127.0.0.1';
  return isLocal && address ? `http://${address}:${http.address().port}` : null;
}

const fixedPort = Number(process.env.PORT) || null;
let port = fixedPort ?? 3000;

http.on('error', (error) => {
  if (error.code !== 'EADDRINUSE') throw error;
  if (fixedPort || port >= 3020) {
    console.error(`Port ${port} is already in use. Close whatever is using it, or set PORT to another number.`);
    process.exit(1);
  }
  http.listen(++port);
});

http.on('listening', () => {
  const [address] = homeAddresses();
  console.log(`
Contact is running.

  On this computer    http://localhost:${port}
  On a phone          ${address ? `http://${address}:${port}  (same Wi-Fi)` : 'connect this computer to Wi-Fi first'}
  All by yourself     http://localhost:${port}/test  (three players on one screen)

Press Ctrl+C to stop.
`);
});

http.listen(port);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    for (const socket of live.clients) socket.close(1001);
    http.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  });
}
