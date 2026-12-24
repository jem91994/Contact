import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room, Refused, RULES } from '../server/room.js';

/** A room with a clock we control, and a log of every effect it sends. */
function table(names = ['Sam', 'Ana', 'Ben', 'Cal'], { random = () => 0 } = {}) {
  let time = 1_000_000;
  let timers = [];
  const effects = [];
  const room = new Room('KDFM', {
    now: () => time,
    random,
    later(ms, run) {
      const timer = { at: time + ms, run };
      timers.push(timer);
      return () => { timers = timers.filter((t) => t !== timer); };
    },
    notify: (list) => effects.push(...list),
  });
  const people = Object.fromEntries(names.map((name) => [name.toLowerCase(), room.join(name)]));
  const pass = (ms) => {
    const until = time + ms;
    for (;;) {
      const next = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers = timers.filter((t) => t !== next);
      time = next.at;
      next.run();
    }
    time = until;
  };
  return { room, ...people, pass, effects, timers: () => timers.length };
}

/** Same, with Sam as Wordmaster and the key word already set. */
function playing(word = 'elephant', names) {
  const t = table(names);
  const act = (who, type, data) => t.room.act(who, type, data);
  act(t.sam, 'volunteer');
  act(t.sam, 'start');
  act(t.sam, 'pickWord', { word, sure: true });
  t.clue = (who, text) => act(who, 'giveClue', { text }).id;
  t.contact = (who, id) => act(who, 'contact', { id });
  t.answer = (who, answer, more) => act(who, 'answer', { word: answer, ...more });
  t.block = (answer, more) => act(t.sam, 'block', { word: answer, ...more });
  t.item = (id) => t.room.viewFor(t.sam).round.feed.find((item) => item.id === id);
  t.status = (id) => t.item(id)?.status;
  t.length = () => RULES.readTime + t.room.seconds * 1000;
  t.finish = () => t.pass(t.length() + RULES.lagGrace + 1);
  /** A whole contact from clue to result. */
  t.link = (giver, theirs, other, guess, text = 'A clue') => {
    const id = t.clue(giver, text);
    t.contact(other, id);
    if (theirs) t.answer(giver, theirs);
    if (guess) t.answer(other, guess);
    t.finish();
    return id;
  };
  return t;
}

const no = (run, pattern) => assert.throws(run, (e) => e instanceof Refused && pattern.test(e.message));

test('needs three players, then a volunteer is Wordmaster', () => {
  const t = table(['Sam', 'Ana']);
  no(() => t.room.act(t.sam, 'start'), /1 more player/);
  const ben = t.room.join('Ben');
  no(() => t.room.act(ben, 'start'), /host/);
  t.room.act(t.ana, 'volunteer');
  no(() => t.room.act(ben, 'volunteer'), /Ana got there first/);
  t.room.act(t.sam, 'start');
  assert.equal(t.room.phase, 'picking');
  assert.equal(t.room.round.wordmasterId, t.ana.id);
});

test('three is enough, even if one of them has a locked phone', () => {
  const t = table(['Sam', 'Ana', 'Ben']);
  t.room.setOnline(t.ben, false);
  t.room.act(t.sam, 'start');
  assert.equal(t.room.phase, 'picking');
});

test('with no volunteer the Wordmaster is random among people who are here', () => {
  const t = table(undefined, { random: () => 0.99 });
  t.room.setOnline(t.cal, false);
  t.room.act(t.sam, 'start');
  assert.equal(t.room.round.wordmasterId, t.ben.id);
  assert.equal(t.effects.at(-1).type, 'spin');
});

test('guessers see the first letter and nothing about the length', () => {
  const t = playing('elephant');
  const view = t.room.viewFor(t.ana);
  assert.equal(view.round.prefix, 'E');
  assert.equal(view.round.word, null);
  assert.ok(!JSON.stringify(view).includes('ELEPHANT'));
  assert.equal(t.room.viewFor(t.sam).round.word, 'ELEPHANT');
});

test('a clue is just a message; no word is asked for or known', () => {
  const t = playing();
  const id = t.clue(t.ana, 'Our planet');
  assert.equal(t.status(id), 'open');
  assert.equal(t.item(id).word, null);
  no(() => t.clue(t.ana, '   '), /Write a clue/);
  no(() => t.clue(t.sam, 'Me too'), /Wordmaster/);
});

test('contact: everyone reads the clue for two seconds, then the countdown runs for five', () => {
  const t = playing();
  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  const { contact } = t.room.viewFor(t.cal).round;
  assert.deepEqual([contact.toGo, contact.left, contact.total, contact.starter], [2000, 7000, 5000, t.ben.id]);
  t.answer(t.ben, 'earth');
  t.answer(t.ana, 'earth');
  t.pass(6900);
  assert.equal(t.room.prefix, 'E', 'nothing happens early, even when both have answered');
  t.pass(1000);
  assert.equal(t.room.prefix, 'EL');
  assert.equal(t.status(id), 'matched');
  assert.equal(t.effects.at(-1).type, 'match');
});

test('a voice clue gets long enough to be heard once before the countdown', () => {
  const t = playing();
  t.room.clips.set('v', { id: 'v', by: t.ana.id, seconds: 6, bars: [] });
  const { id } = t.room.act(t.ana, 'giveClue', { voice: { id: 'v' } });
  t.contact(t.ben, id);
  assert.equal(t.room.viewFor(t.ben).round.contact.toGo, 6500);
});

test('what people type stays private until the countdown ends', () => {
  const t = playing();
  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  t.answer(t.ana, 'earth');
  t.answer(t.ben, 'everest');
  for (const p of [t.sam, t.cal]) assert.ok(!/EARTH|EVEREST/.test(JSON.stringify(t.room.viewFor(p))));
  assert.equal(t.room.viewFor(t.ana).round.contact.yours, 'EARTH');
  assert.ok(!JSON.stringify(t.room.viewFor(t.ana)).includes('EVEREST'));
  assert.deepEqual(t.room.viewFor(t.sam).round.contact.answered, [t.ana.id, t.ben.id], 'only who has answered');
});

test('you can change your answer until time runs out', () => {
  const t = playing();
  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  t.answer(t.ana, 'earth');
  t.answer(t.ben, 'everest');
  t.answer(t.ben, 'earth');
  t.finish();
  assert.equal(t.status(id), 'matched');
  no(() => t.answer(t.ben, 'eagle'), /over/);
});

test('answers have to start with the revealed letters', () => {
  const t = playing();
  t.link(t.ana, 'earth', t.ben, 'earth');
  t.contact(t.ben, t.clue(t.ana, 'Bends your arm'));
  no(() => t.answer(t.ben, 'arm'), /start with EL/);
});

test('a miss closes the clue and shows both words, but blocks neither', () => {
  const t = playing();
  const id = t.link(t.ana, 'earth', t.ben, 'everest');
  assert.equal(t.status(id), 'missed');
  assert.equal(t.room.prefix, 'E');
  assert.deepEqual([t.item(id).word, t.item(id).tries], ['EARTH', [{ by: t.ben.id, word: 'EVEREST', matched: false, out: false }]]);
  assert.deepEqual(t.room.round.used, []);
  no(() => t.contact(t.cal, id), /already settled/);
});

test('the Wordmaster, and only the Wordmaster, is offered the missed words to block', () => {
  const t = playing();
  const id = t.link(t.ana, 'earth', t.ben, 'everest');
  const said = () => t.room.viewFor(t.sam).round.said.map((s) => s.word);
  assert.deepEqual(said(), ['EARTH', 'EVEREST']);
  assert.deepEqual(t.room.viewFor(t.ana).round.said, []);
  t.block('EARTH', { sure: true });
  assert.deepEqual(said(), ['EVEREST']);
  assert.equal(t.item(id).out, true, 'and the chat shows which one is gone');
  assert.equal(t.item(id).tries[0].out, false);
  t.link(t.cal, 'eagle', t.ben, 'eagle');
  assert.deepEqual(said(), [], 'words that can no longer be played drop off');
});

test('if a missed word is the key word it can’t be blocked, and a new clue for it wins', () => {
  const t = playing();
  t.link(t.ana, 'elephant', t.ben, 'elk');
  assert.equal(t.room.phase, 'playing');
  assert.ok(!('keyWord' in t.effects.at(-1)));
  assert.deepEqual(t.room.viewFor(t.sam).round.said, [{ word: 'ELEPHANT', isKeyWord: true }, { word: 'ELK', isKeyWord: false }]);
  assert.ok(!JSON.stringify(t.room.viewFor(t.ana)).includes('isKeyWord'));
  t.block('ELK', { sure: true });
  no(() => t.block('ELEPHANT', { sure: true }), /key word/);
  t.link(t.cal, 'elephant', t.ana, 'elephant', 'The one Sam isn’t blocking');
  assert.equal(t.room.phase, 'over');
  assert.equal(t.room.round.result.nextId, t.cal.id);
});

test('the clue-giver running out of time fails the contact, even if others agree with each other', () => {
  const t = playing();
  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  t.answer(t.ben, 'earth');
  t.answer(t.cal, 'earth');
  t.finish();
  assert.equal(t.status(id), 'missed');
  assert.equal(t.item(id).word, null);
  assert.deepEqual(t.room.viewFor(t.sam).round.said.map((s) => s.word), ['EARTH']);
});

test('the contacter running out of time fails it too, unless someone else had the word', () => {
  const t = playing();
  const late = t.link(t.ana, 'earth', t.ben, null);
  assert.equal(t.status(late), 'missed');
  assert.deepEqual(t.item(late).tries, [{ by: t.ben.id, word: null, matched: false, out: false }]);

  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  t.answer(t.ana, 'earth');
  t.answer(t.cal, 'earth');
  t.finish();
  assert.equal(t.status(id), 'matched');
  assert.deepEqual(t.effects.at(-1).matched, [t.cal.id]);
});

test('nobody typing anything is a miss with nothing to block', () => {
  const t = playing();
  const id = t.link(t.ana, null, t.ben, null);
  assert.equal(t.status(id), 'missed');
  assert.deepEqual(t.room.viewFor(t.sam).round.said, []);
});

test('one contact at a time, never on your own clue, never by the Wordmaster, never on someone who’s away', () => {
  const t = playing();
  const one = t.clue(t.ana, 'Our planet');
  const two = t.clue(t.cal, 'Tall mountain');
  no(() => t.contact(t.ana, one), /own clue/);
  no(() => t.contact(t.sam, one), /Wordmaster/);
  t.room.setOnline(t.cal, false);
  no(() => t.contact(t.ben, two), /Cal is away/);
  t.contact(t.ben, one);
  no(() => t.contact(t.ana, two), /One contact at a time/);
  no(() => t.answer(t.sam, 'earth'), /Wordmaster/);
});

test('the Wordmaster can block from the moment the clue is shown, as many times as they like', () => {
  const t = playing();
  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  t.block('everest');
  t.block('europe');
  assert.deepEqual(t.room.viewFor(t.ben).round.contact.nots, ['EVEREST', 'EUROPE']);
  t.answer(t.ana, 'earth');
  t.block('earth');
  assert.equal(t.status(id), 'blocked');
  assert.equal(t.room.round.count.blocks, 3);
  assert.equal(t.room.round.contact, null);
  assert.equal(t.timers(), 0);
  assert.deepEqual([t.effects.at(-1).type, t.effects.at(-1).word], ['block', 'EARTH']);
  assert.deepEqual(t.room.round.feed.filter((i) => i.kind === 'not').map((i) => i.word), ['EVEREST', 'EUROPE', 'EARTH'], 'everyone sees every “Not …”');
});

test('it still counts if the word was named before the clue-giver typed it', () => {
  const t = playing();
  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  t.block('earth');
  assert.equal(t.status(id), 'open');
  t.answer(t.ana, 'earth');
  assert.equal(t.status(id), 'blocked');
});

test('the clue-giver can’t see what’s being blocked until they lock in their word', () => {
  const t = playing();
  t.block('eagle');
  t.contact(t.ben, t.clue(t.ana, 'Our planet'));
  t.block('everest');
  t.block('europe');
  const effects = [{ type: 'not', word: 'EUROPE' }];
  assert.ok(!/EVEREST|EUROPE/.test(JSON.stringify([t.room.viewFor(t.ana), t.room.effectsFor(t.ana, effects)])));
  assert.ok(JSON.stringify(t.room.viewFor(t.ana)).includes('EAGLE'), 'blocks from before the contact are no secret');
  for (const p of [t.sam, t.ben, t.cal]) {
    assert.deepEqual(t.room.viewFor(p).round.contact.nots, ['EVEREST', 'EUROPE']);
    assert.deepEqual(t.room.effectsFor(p, effects), effects);
  }
  t.answer(t.ana, 'earth');
  assert.deepEqual(t.room.viewFor(t.ana).round.contact.nots, ['EVEREST', 'EUROPE']);
});

test('nor can they lock in a decoy to peek, then change it', () => {
  const t = playing();
  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  t.block('earth');
  t.answer(t.ana, 'eagle');
  no(() => t.answer(t.ana, 'everest'), /already locked in/);
  t.finish();
  assert.equal(t.item(id).word, 'EAGLE');
});

test('running out of time shows them everything again', () => {
  const t = playing();
  t.contact(t.ben, t.clue(t.ana, 'Our planet'));
  t.block('earth');
  t.finish();
  assert.ok(t.room.viewFor(t.ana).round.feed.some((i) => i.kind === 'not' && i.word === 'EARTH'));
  assert.equal(totals(t).Sam, 1, 'and only what the clue-giver typed decides the 10 points');
});

test('a contacter whose word gets blocked can try another', () => {
  const t = playing();
  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  t.answer(t.ben, 'europe');
  t.block('europe');
  const { yours, bounced } = t.room.viewFor(t.ben).round.contact;
  assert.deepEqual([yours, bounced], [null, 'EUROPE']);
  no(() => t.answer(t.ben, 'europe'), /already out/);
  t.answer(t.ben, 'earth');
  t.answer(t.ana, 'earth');
  t.finish();
  assert.equal(t.status(id), 'matched');
});

test('blocking works at any time and puts the word out for the round, in any form', () => {
  const t = playing();
  t.block('eagle');
  no(() => t.block('eagles'), /already out/);
  t.contact(t.ben, t.clue(t.ana, 'Bald bird'));
  no(() => t.answer(t.ben, 'eagles'), /already out/);
});

test('the key word can’t be blocked, in any spelling, and nobody else hears about it', () => {
  const t = playing();
  const before = t.effects.length;
  for (const attempt of ['elephant', 'Elephants', 'elephnt']) no(() => t.block(attempt), /key word/);
  no(() => t.block('elephnt', { buzzer: true }), /key word/);
  assert.equal(t.effects.length, before);
  assert.equal(t.room.round.feed.length, 0);
});

test('contact on the key word wins, and the clue-giver is the next Wordmaster', () => {
  const t = playing();
  t.link(t.ana, 'elephant', t.ben, 'elephant');
  assert.equal(t.room.phase, 'over');
  const { result } = t.room.round;
  assert.deepEqual([result.how, result.word, result.clueBy, result.nextId], ['cracked', 'ELEPHANT', t.ana.id, t.ana.id]);
  assert.deepEqual(result.contactBy, [t.ben.id]);
  no(() => t.room.act(t.cal, 'next'), /host/);
  t.room.act(t.ana, 'next');
  assert.equal(t.room.phase, 'picking');
  assert.equal(t.room.round.wordmasterId, t.ana.id);
  assert.equal(t.room.round.how, 'won');
});

test('players aren’t told when every letter is out; the word itself still has to be cracked', () => {
  const t = playing('cat');
  t.link(t.ana, 'camel', t.ben, 'camel');
  t.link(t.ana, 'caterpillar', t.ben, 'caterpillar');
  assert.equal(t.room.prefix, 'CAT');
  assert.equal(t.room.phase, 'playing');
  assert.equal(t.room.viewFor(t.ana).round.word, null);
  t.link(t.cal, 'cat', t.ben, 'cat');
  assert.equal(t.room.round.result.how, 'cracked');
  assert.equal(t.room.round.result.nextId, t.cal.id);
});

test('contact on another word when no letters are left ends the round', () => {
  const t = playing('cat');
  for (const word of ['camel', 'caterpillar', 'catalogue']) t.link(t.ana, word, t.ben, word);
  assert.equal(t.room.phase, 'over');
  assert.equal(t.room.round.result.how, 'complete');
  assert.equal(t.room.round.result.nextId, t.ana.id);
});

test('a new letter clears waiting clues, and their authors can send them again', () => {
  const t = playing();
  const elbow = t.clue(t.cal, 'Arm joint');
  t.link(t.ana, 'earth', t.ben, 'earth');
  assert.equal(t.status(elbow), 'cleared');
  no(() => t.contact(t.ben, elbow), /already settled/);
  no(() => t.room.act(t.ana, 'sendAgain', { id: elbow }), /your clue/);
  const { id } = t.room.act(t.cal, 'sendAgain', { id: elbow });
  assert.equal(t.status(elbow), undefined);
  assert.deepEqual([t.status(id), t.item(id).text], ['open', 'Arm joint']);
});

test('typos are queried first, and nothing counts until confirmed', () => {
  const t = playing();
  t.contact(t.ben, t.clue(t.ana, 'Never forgets'));
  assert.equal(t.answer(t.ben, 'elefant').confirm.best, 'ELEPHANT');
  assert.equal(t.room.round.contact.answers.size, 0);
  assert.deepEqual(t.answer(t.ben, 'ELEPHANT', { sure: true }), { word: 'ELEPHANT' });
  assert.equal(t.block('evrest').confirm.best, 'EVEREST');
  assert.equal(t.room.round.used.length, 0);
});

test('at the buzzer, whatever is in the box counts, with its best correction', () => {
  const t = playing();
  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  t.answer(t.ana, 'earth');
  t.pass(t.length() + 100);
  assert.deepEqual(t.answer(t.ben, 'eatrh', { buzzer: true }), { word: 'EARTH' });
  t.pass(RULES.lagGrace);
  assert.equal(t.status(id), 'matched');
});

test('but a few stray letters don’t, and it never replaces an answer already given', () => {
  const t = playing();
  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  t.answer(t.ana, 'earth');
  t.pass(t.length() + 100);
  assert.deepEqual(t.answer(t.ben, 'eaz', { buzzer: true }), {});
  t.answer(t.ana, 'everest', { buzzer: true });
  t.pass(RULES.lagGrace);
  assert.deepEqual([t.item(id).word, t.item(id).tries[0].word], ['EARTH', null]);
});

test('the Wordmaster’s unsent block counts at the buzzer too', () => {
  const t = playing();
  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  t.answer(t.ana, 'earth');
  t.answer(t.ben, 'earth');
  t.pass(t.length() + 100);
  t.block('eatrh', { buzzer: true });
  assert.equal(t.status(id), 'blocked');
});

test('suggestions never offer the Wordmaster their own key word', () => {
  const t = playing('elegant');
  const { confirm } = t.block('elefant');
  assert.equal(confirm.best, 'ELEPHANT');
  assert.ok(!confirm.others.includes('ELEGANT'));
});

test('three waiting clues each, and you can take one back until someone contacts it', () => {
  const t = playing();
  const id = t.clue(t.ana, 'Our planet');
  t.clue(t.ana, 'Tall mountain');
  t.clue(t.ana, 'Joint');
  no(() => t.clue(t.ana, 'Listen'), /Take one back/);
  no(() => t.room.act(t.ben, 'takeBack', { id }), /your clue/);
  t.contact(t.ben, id);
  no(() => t.room.act(t.ana, 'takeBack', { id }), /making contact/);
  t.finish();
  const other = t.room.round.feed.find((i) => i.text === 'Joint').id;
  t.room.act(t.ana, 'takeBack', { id: other });
  assert.equal(t.status(other), undefined);
});

test('most guessers giving up ends the round and the Wordmaster stays on', () => {
  const t = playing();
  t.room.act(t.ana, 'giveUp');
  assert.equal(t.room.phase, 'playing');
  t.room.act(t.ana, 'giveUp', { on: false });
  t.room.act(t.ben, 'giveUp');
  t.room.act(t.cal, 'giveUp');
  assert.equal(t.room.phase, 'over');
  assert.equal(t.room.round.result.nextId, t.sam.id);
});

test('the Wordmaster leaving ends the round; a clue-giver leaving cancels their contact', () => {
  const t = playing();
  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  t.room.act(t.ana, 'leave');
  assert.equal(t.room.round.contact, null);
  assert.equal(t.timers(), 0);
  assert.equal(t.status(id), undefined);
  t.room.act(t.sam, 'leave');
  assert.equal(t.room.phase, 'over');
  assert.equal(t.room.round.result.how, 'left');
  assert.equal(t.room.host().id, t.ben.id);
});

test('a contacter leaving reopens the clue, unless someone else has answered', () => {
  const t = playing();
  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  t.answer(t.ana, 'earth');
  t.answer(t.cal, 'earth');
  t.room.act(t.ben, 'leave');
  assert.equal(t.room.round.contact.starterId, t.cal.id);
  t.room.act(t.cal, 'leave');
  assert.equal(t.room.round.contact, null);
  assert.equal(t.status(id), 'open');
});

test('the host role passes on while the host is away and comes back with them', () => {
  const t = table();
  t.room.setOnline(t.sam, false);
  assert.equal(t.room.host().id, t.ana.id);
  t.room.setOnline(t.sam, true);
  assert.equal(t.room.host().id, t.sam.id);
});

test('the crown can be passed on at random instead of picking a word', () => {
  const t = table(undefined, { random: () => 0 });
  t.room.act(t.sam, 'volunteer');
  t.room.act(t.sam, 'start');
  t.room.act(t.sam, 'next', { random: true });
  assert.equal(t.room.round.wordmasterId, t.ana.id);
  assert.equal(t.room.round.number, 1);
});

test('names are tidied and kept distinct', () => {
  const t = table(['Sam']);
  assert.equal(t.room.join('  sam ').name, 'sam 2');
  assert.equal(t.room.join('A very long name indeed').name.length <= RULES.nameLength, true);
  no(() => t.room.join(' \n '), /name first/);
});

test('people who never come back are cleared out, and so is an empty room', () => {
  const t = table();
  t.room.setOnline(t.cal, false);
  t.pass(11 * 60_000);
  assert.equal(t.room.sweep(), false);
  assert.equal(t.cal.gone, true);
  for (const p of [t.sam, t.ana, t.ben]) t.room.setOnline(p, false);
  t.pass(31 * 60_000);
  assert.equal(t.room.sweep(), true);
});

// ---------------------------------------------------------------- matches and points

/** Everyone's running total, by name. */
const totals = (t) => Object.fromEntries(t.room.viewFor(t.sam).match.scores.map(({ id, total }) => [t.room.players.get(id).name, total]));

/** Plays the next round, with whoever is up as Wordmaster and the first two others cracking it. */
function playRound(t, word) {
  const { room } = t;
  if (room.phase === 'over') room.act(room.host(), 'next', { random: !room.round.result.nextId });
  const master = room.players.get(room.round.wordmasterId);
  room.act(master, 'pickWord', { word, sure: true });
  const [giver, other] = room.present().filter((p) => p !== master);
  t.link(giver, word, other, word);
  return { master, giver, other };
}

test('points: 25 for a clue that gets through, 15 for everyone who matched it', () => {
  const t = playing();
  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  t.answer(t.ana, 'earth');
  t.answer(t.ben, 'everest');
  t.answer(t.cal, 'earth');
  t.finish();
  assert.deepEqual(totals(t), { Ana: 25, Cal: 15, Sam: 0, Ben: 0 });
  assert.deepEqual(t.effects.at(-1).points, [{ id: t.ana.id, points: 25 }, { id: t.cal.id, points: 15 }]);
});

test('points: 50 for the key word clue and 40 for answering it, instead of the usual', () => {
  const t = playing();
  t.link(t.ana, 'elephant', t.ben, 'elephant');
  assert.deepEqual(totals(t), { Ana: 50, Ben: 40, Sam: 0, Cal: 0 });
});

test('points: a missed contact earns nobody anything', () => {
  const t = playing();
  t.link(t.ana, 'earth', t.ben, 'everest');
  t.link(t.ana, null, t.ben, 'eagle');
  assert.deepEqual(Object.values(totals(t)), [0, 0, 0, 0]);
});

test('points: 10 for naming the clue’s word during a contact, whichever of you got there first', () => {
  const t = playing();
  t.contact(t.ben, t.clue(t.ana, 'Our planet'));
  t.answer(t.ana, 'earth');
  t.block('earth');
  assert.equal(totals(t).Sam, 10);
  t.contact(t.ben, t.clue(t.ana, 'Bald bird'));
  t.block('eagle');
  assert.equal(totals(t).Sam, 11, 'just another blocked word, as far as anyone knows');
  t.answer(t.ana, 'eagle');
  assert.equal(totals(t).Sam, 20, 'and 10 in all once it turns out to be the one');
  assert.deepEqual(t.effects.at(-1).points, [{ id: t.sam.id, points: 10 }]);
});

test('points: 1 for every other blocked word, clue or no clue, contact or no contact', () => {
  const t = playing();
  t.block('ear');
  t.block('egg');
  assert.equal(totals(t).Sam, 2);
  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  t.block('europe');
  t.block('everest');
  assert.equal(totals(t).Sam, 4);
  t.answer(t.ana, 'earth');
  t.block('earth');
  assert.equal(totals(t).Sam, 14);
});

test('points: other blocks stop paying at 25 a round, but the words still go', () => {
  const t = playing();
  const words = 'EAR EGG ELF ELK ELM EMU END ERA EVE EYE EACH EARL EARN EASE EAST EASY ECHO EDGE EDIT ELSE EMIT ENVY EPIC EVEN EVER EVIL EXAM EXIT'.split(' ');
  for (const word of words) t.block(word);
  assert.equal(words.length, 28);
  assert.equal(totals(t).Sam, 25);
  assert.equal(t.room.round.used.length, 28);
  t.contact(t.ben, t.clue(t.ana, 'Our planet'));
  t.answer(t.ana, 'earth');
  t.block('earth');
  assert.equal(totals(t).Sam, 35, 'a clue’s word isn’t capped');
  t.link(t.ana, 'elephant', t.ben, 'elephant');
  const next = t.room.round.result.nextId;
  assert.equal(next, t.ana.id);
  t.room.act(t.ana, 'next', { random: true });
  t.room.act(t.sam, 'pickWord', { word: 'mountain' });
  t.block('moon');
  assert.equal(totals(t).Sam, 36, 'the count starts again each round');
});

test('points: pressing Contact and typing nothing costs 5', () => {
  const t = playing();
  t.link(t.ana, 'earth', t.ben, null);
  assert.deepEqual(totals(t), { Sam: 0, Ana: 0, Cal: 0, Ben: -5 });
  assert.deepEqual(t.effects.at(-1).points, [{ id: t.ben.id, points: -5 }]);
  assert.equal(t.room.viewFor(t.ben).match.scores.at(-1).rank, 4);
  // even when someone else rescues the clue
  t.contact(t.ben, t.clue(t.ana, 'Our planet'));
  t.answer(t.ana, 'earth');
  t.answer(t.cal, 'earth');
  t.finish();
  assert.deepEqual(totals(t), { Ana: 25, Cal: 15, Sam: 0, Ben: -10 });
});

test('points: but not if you tried, were cut short, or lost your signal', () => {
  const t = playing();
  const start = (text) => t.contact(t.ben, t.clue(t.ana, text));
  start('One'); //                      a typo still waiting to be confirmed
  t.answer(t.ben, 'evrest');
  t.finish();
  start('Two'); //                      a few letters when time ran out
  t.pass(t.length() + 50);
  t.answer(t.ben, 'eaz', { buzzer: true });
  t.pass(RULES.lagGrace);
  start('Three'); //                    their word was blocked and they had no other
  t.answer(t.ben, 'europe');
  t.block('europe');
  t.finish();
  start('Four'); //                     the Wordmaster ended it early
  t.answer(t.ana, 'earth');
  t.block('earth');
  start('Five'); //                     no signal
  t.room.setOnline(t.ben, false);
  t.finish();
  assert.equal(totals(t).Ben, 0);
});

test('a match is one round per player, points carry over, then come the rankings', () => {
  const t = playing('elephant', ['Sam', 'Ana', 'Ben']);
  assert.deepEqual([t.room.viewFor(t.sam).match.round, t.room.viewFor(t.sam).match.rounds], [1, 3]);
  t.link(t.ana, 'elephant', t.ben, 'elephant'); // Ana 50, Ben 40
  playRound(t, 'mountain'); // Ana is Wordmaster: Sam 50, Ben 40
  assert.deepEqual(totals(t), { Ben: 80, Sam: 50, Ana: 50 });
  assert.equal(t.room.phase, 'over');
  playRound(t, 'lantern'); // Sam is Wordmaster: Ana 50, Ben 40
  assert.equal(t.room.viewFor(t.sam).match.round, 3);
  no(() => t.room.act(t.sam, 'next'), /last round/);
  assert.equal(t.room.phase, 'over', 'time to see how the last round went');
  t.pass(RULES.finalePause + 1);
  assert.equal(t.room.phase, 'final');
  const { scores, endedBy, played } = t.room.viewFor(t.ben).match;
  assert.deepEqual(scores.map((s) => [t.room.players.get(s.id).name, s.total, s.rank]), [['Ben', 120, 1], ['Ana', 100, 2], ['Sam', 50, 3]]);
  assert.deepEqual([endedBy, played], ['rounds', 3]);
});

test('ties share a place', () => {
  const t = playing();
  t.link(t.ana, 'earth', t.ben, 'earth');
  t.link(t.ben, 'elbow', t.ana, 'elbow');
  assert.deepEqual(t.room.viewFor(t.sam).match.scores.map((s) => s.rank), [1, 1, 3, 3]);
});

test('most people voting to stop ends the match between rounds', () => {
  const t = playing();
  no(() => t.room.act(t.ana, 'voteToEnd'), /between rounds/);
  t.link(t.ana, 'elephant', t.ben, 'elephant');
  t.room.act(t.sam, 'voteToEnd');
  t.room.act(t.ben, 'voteToEnd');
  assert.deepEqual([t.room.viewFor(t.cal).match.endVotes.length, t.room.viewFor(t.cal).match.endVotesNeeded], [2, 3]);
  assert.equal(t.room.phase, 'over', 'two of four isn’t most');
  t.room.act(t.ben, 'voteToEnd', { on: false });
  t.room.act(t.ana, 'next'); // moving on doesn't cut the vote short
  t.room.act(t.ben, 'voteToEnd');
  t.room.act(t.cal, 'voteToEnd');
  assert.equal(t.room.phase, 'final');
  const { endedBy, played, scores } = t.room.viewFor(t.sam).match;
  assert.deepEqual([endedBy, played, scores[0].total], ['vote', 1, 50]);
});

test('votes to stop are forgotten once the next round is under way', () => {
  const t = playing();
  t.link(t.ana, 'elephant', t.ben, 'elephant');
  t.room.act(t.sam, 'voteToEnd');
  t.room.act(t.ana, 'next');
  t.room.act(t.ana, 'pickWord', { word: 'mountain' });
  assert.deepEqual(t.room.viewFor(t.sam).match.endVotes, []);
});

test('someone joining adds a round, even after what would have been the last', () => {
  const t = playing('elephant', ['Sam', 'Ana', 'Ben']);
  t.link(t.ana, 'elephant', t.ben, 'elephant');
  playRound(t, 'mountain');
  playRound(t, 'lantern');
  const dee = t.room.join('Dee');
  t.pass(RULES.finalePause + 1);
  assert.equal(t.room.phase, 'over');
  assert.equal(t.room.viewFor(dee).match.rounds, 4);
  playRound(t, 'umbrella');
  t.pass(RULES.finalePause + 1);
  assert.equal(t.room.phase, 'final');
});

test('someone leaving takes a round away, and drops out of the rankings', () => {
  const t = playing();
  t.link(t.ana, 'elephant', t.ben, 'elephant');
  playRound(t, 'mountain');
  playRound(t, 'lantern');
  t.room.act(t.cal, 'leave');
  t.pass(RULES.finalePause + 1);
  assert.equal(t.room.phase, 'final');
  assert.ok(!t.room.viewFor(t.sam).match.scores.some((s) => s.id === t.cal.id));
});

test('if the Wordmaster leaves while choosing, someone else takes the round and scores survive', () => {
  const t = playing();
  t.link(t.ana, 'elephant', t.ben, 'elephant');
  t.room.act(t.ana, 'next');
  t.room.act(t.ana, 'leave');
  assert.equal(t.room.phase, 'picking');
  assert.notEqual(t.room.round.wordmasterId, t.ana.id);
  assert.equal(t.room.viewFor(t.ben).match.round, 2);
  assert.equal(totals(t).Ben, 40);
});

test('playing again starts from zero', () => {
  const t = playing('elephant', ['Sam', 'Ana', 'Ben']);
  t.link(t.ana, 'elephant', t.ben, 'elephant');
  t.room.act(t.sam, 'voteToEnd');
  t.room.act(t.ben, 'voteToEnd');
  no(() => t.room.act(t.ana, 'playAgain'), /host/);
  t.room.act(t.sam, 'playAgain');
  assert.equal(t.room.phase, 'lobby');
  t.room.act(t.sam, 'start');
  assert.deepEqual(Object.values(totals(t)), [0, 0, 0]);
  assert.equal(t.room.viewFor(t.sam).match.round, 1);
});
