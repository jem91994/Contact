import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const PORT = 4870;
const URL_ = `http://127.0.0.1:${PORT}`;
let server;

before(async () => {
  server = spawn(process.execPath, ['server/index.js'], { cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, PORT: String(PORT) } });
  server.stderr.pipe(process.stderr);
  await once(server.stdout, 'data');
});
after(() => server.kill());

/** A player at the other end of a real socket, keeping everything it was ever sent. */
async function connect() {
  const socket = new WebSocket(`ws://127.0.0.1:${PORT}/live`);
  const heard = [];
  const waiting = new Map();
  let n = 0;
  const me = {
    socket, heard, view: null, bye: null,
    ask: (action, details) => new Promise((resolve, reject) => {
      waiting.set(++n, { resolve, reject });
      socket.send(JSON.stringify({ n, do: action, with: details }));
    }),
    until: async (test_) => {
      for (let i = 0; i < 600; i++) {
        if (test_(me)) return;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error('Waited too long');
    },
  };
  socket.on('message', (raw) => {
    heard.push(String(raw));
    const message = JSON.parse(raw);
    if (message.view) me.view = message.view;
    if (message.bye) me.bye = message.bye;
    if (message.re) {
      const { resolve, reject } = waiting.get(message.re);
      if ('no' in message) reject(new Error(message.no));
      else resolve(message.ok);
    }
  });
  await once(socket, 'open');
  return me;
}

async function table() {
  const [sam, ana, ben] = await Promise.all([connect(), connect(), connect()]);
  const { code, token } = await sam.ask('create', { name: 'Sam' });
  Object.assign(sam, { code, token });
  Object.assign(ana, await ana.ask('join', { code, name: 'Ana' }));
  Object.assign(ben, await ben.ask('join', { code: code.toLowerCase(), name: 'Ben' }));
  await sam.ask('volunteer');
  await sam.ask('start');
  await sam.ask('pickWord', { word: 'elephant' });
  return { sam, ana, ben, code };
}

/** Ana gives a clue, Ben contacts it, and both type a word. */
async function link({ ana, ben }, text, theirs, guess) {
  const { id } = await ana.ask('giveClue', { text });
  await ben.ask('contact', { id });
  await ana.ask('answer', { word: theirs });
  await ben.ask('answer', { word: guess });
  return id;
}

test('a whole round over the network, and no secret is ever sent to the wrong person', { timeout: 40_000 }, async () => {
  const { sam, ana, ben } = await table();
  await link({ ana, ben }, 'Our planet', 'earth', 'everest');
  assert.ok(!sam.heard.join().includes('EARTH') && !ben.heard.join().includes('EARTH'), 'answers are private while the clock runs');
  assert.ok(!ana.heard.join().includes('EVEREST'));
  await sam.until((p) => p.view.round.said.length === 2);
  assert.ok(!ana.heard.concat(ben.heard).join().includes('isKeyWord'), 'only the Wordmaster gets the words to block');

  await link({ ana, ben }, 'Our planet, again', 'earth', 'earth');
  await ben.until((p) => p.view.round.prefix === 'EL');
  assert.ok(!ana.heard.concat(ben.heard).join().includes('ELEPHANT'), 'the key word stays with the Wordmaster');

  await assert.rejects(sam.ask('block', { word: 'elephant' }), /key word/);

  // Blocks during a contact stay off the clue-giver's screen until they've locked in.
  const { id } = await ana.ask('giveClue', { text: 'Joint' });
  await ben.ask('contact', { id });
  await sam.ask('block', { word: 'elevator' });
  await ben.until((p) => p.heard.join().includes('ELEVATOR'));
  assert.ok(!ana.heard.join().includes('ELEVATOR'));
  await ana.ask('answer', { word: 'elbow' });
  await ana.until((p) => p.view.round.contact.nots.includes('ELEVATOR'));
  await sam.ask('block', { word: 'elbow' });

  await link({ ana, ben }, 'Never forgets', 'elephant', 'elephant');
  assert.ok(!sam.heard.join().includes('Never forgets","voice":null,"status":"open","word":"'), 'an open clue never carries a word');
  await ana.until((p) => p.view.phase === 'over');
  assert.equal(ana.view.round.result.word, 'ELEPHANT');
  assert.equal(ana.view.round.result.nextId, ana.view.you);
  for (const p of [sam, ana, ben]) p.socket.close();
});

test('time runs out over the network: half-typed words count, and stay private', { timeout: 30_000 }, async () => {
  const { sam, ana, ben } = await table();
  const { id } = await ana.ask('giveClue', { text: 'Our planet' });
  await ben.ask('contact', { id });
  await ana.until((p) => p.view.round.contact);
  const { n } = ana.view.round.contact;
  const heard = ana.heard.length;
  // Sent the way the page does it: without a number, so nothing comes back.
  for (const word of ['e', 'ear', 'earth']) ana.socket.send(JSON.stringify({ do: 'draft', with: { n, word } }));
  ben.socket.send(JSON.stringify({ do: 'draft', with: { n, word: 'eatrh' } }));
  await ben.until((p) => p.view.round.prefix === 'EL');
  const during = [...sam.heard, ...ben.heard].filter((m) => m.includes('"toGo"')).join();
  assert.ok(!/earth/i.test(during), 'nobody saw it while the clock ran');
  assert.ok(ana.heard.slice(heard).every((m) => !m.startsWith('{"ok"')), 'no replies to drafts');
  for (const p of [sam, ana, ben]) p.socket.close();
});

test('a dropped player keeps their seat, and only their own token opens it', async () => {
  const { sam, ana, ben, code } = await table();
  ana.socket.terminate();
  await ben.until((p) => p.view.players.find((q) => q.name === 'Ana').online === false);
  const back = await connect();
  assert.deepEqual(await back.ask('resume', { code, token: 'guess' }), { back: false });
  assert.equal((await back.ask('resume', { code, token: ana.token })).back, true);
  assert.equal(back.view.you, ana.view.you);
  assert.equal(back.view.phase, 'playing');
  // The same seat opened again elsewhere closes the first one.
  const elsewhere = await connect();
  await elsewhere.ask('resume', { code, token: ana.token });
  await back.until((p) => p.bye === 'elsewhere');
  assert.equal((await (await connect()).ask('resume', { code, token: ana.token, polite: true })).back, false);
  for (const p of [sam, ben, elsewhere]) p.socket.close();
});

test('removing someone tells them, and frees their seat', async () => {
  const { sam, ana, ben } = await table();
  await assert.rejects(ana.ask('kick', { id: ben.view.you }), /host/);
  await sam.ask('kick', { id: ben.view.you });
  await ben.until((p) => p.bye === 'removed');
  await assert.rejects(ben.ask('giveClue', { text: 'hi' }), /not in a game/);
  for (const p of [sam, ana, ben]) p.socket.close();
});

test('voice clues upload, play back, and support the partial requests iPhones make', async () => {
  const { sam, ana, ben, code } = await table();
  const sound = Buffer.from('RIFF-pretend-this-is-a-recording');
  const post = (token, type = 'audio/wav', body = sound) => fetch(`${URL_}/voice/${code}`, {
    method: 'POST', body, headers: { 'Content-Type': type, 'X-Seat': token, 'X-Clip': JSON.stringify({ seconds: 2.34, bars: [10, 200, -5, 'x'] }) },
  });
  assert.equal((await post('nobody')).status, 403);
  assert.equal((await post(sam.token)).status, 409, 'the Wordmaster doesn’t give clues');
  assert.equal((await post(ana.token, 'text/html')).status, 415);
  const tooLong = await post(ana.token, 'audio/wav', Buffer.alloc(1100 * 1024));
  assert.deepEqual([tooLong.status, (await tooLong.json()).error], [413, 'That recording is too long.']);
  const empty = await post(ana.token, 'audio/mp4', Buffer.alloc(0));
  assert.equal(empty.status, 400);
  assert.match((await empty.json()).error, /no sound in it/, 'nothing at all isn’t “too long”');
  assert.equal((await post(ana.token, 'audio/wav', Buffer.alloc(44 + 15 * 24000 * 2))).status, 200, 'the longest a phone can send fits');

  const { id } = await (await post(ana.token)).json();
  await assert.rejects(ben.ask('giveClue', { voice: { id } }), /didn’t upload/, 'nobody can send someone else’s recording');
  await ana.ask('giveClue', { voice: { id } });
  await ben.until((p) => p.view.round.feed.length === 1);
  const clue = ben.view.round.feed.at(-1);
  assert.deepEqual(clue.voice, { id, seconds: 2.3, bars: [10, 100, 0, 0] });

  const whole = await fetch(`${URL_}/voice/${code}/${id}`);
  assert.equal(whole.headers.get('content-type'), 'audio/wav');
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), sound);
  const part = await fetch(`${URL_}/voice/${code}/${id}`, { headers: { Range: 'bytes=0-3' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 0-3/${sound.length}`);
  assert.equal(await part.text(), 'RIFF');
  for (const p of [sam, ana, ben]) p.socket.close();
});

test('serves the page, and nothing outside the public folder', async () => {
  for (const path of ['/', '/BCDG', '/test', '/app.js', '/healthz']) assert.equal((await fetch(URL_ + path)).status, 200, path);
  for (const path of ['/nothing-here', '/..%2fserver%2froom.js', '/%2e%2e/package.json', '/%E0%A4%A', '/fonts']) assert.equal((await fetch(URL_ + path)).status, 404, path);
  const first = await fetch(`${URL_}/style.css`);
  assert.equal((await fetch(`${URL_}/style.css`, { headers: { 'If-None-Match': first.headers.get('etag') } })).status, 304);
});

test('shrugs off nonsense', async () => {
  const player = await connect();
  for (const junk of ['', '{', 'null', '[]', '{"do":5}', '{"do":"constructor"}', '{"do":"__proto__"}']) player.socket.send(junk);
  await assert.rejects(player.ask('giveClue', { text: 'hi' }), /not in a game/);
  await assert.rejects(player.ask('join', { code: 'ZZZZ', name: 'Ana' }), /No game with that code/);
  await assert.rejects(player.ask('create', { name: '' }), /name first/);
  const { code } = await player.ask('create', { name: { toString: 'no' } }).catch(() => ({}));
  assert.ok(code === undefined || typeof code === 'string');
  await assert.rejects(Promise.all(Array.from({ length: 60 }, () => player.ask('look', { code: 'ZZZZ' }))), /Slow down/);
  player.socket.close();
});
