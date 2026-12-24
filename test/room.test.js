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
  t.typing = (who, text) => act(who, 'draft', { n: t.room.round.contact.n, word: text });
  t.block = (answer, more) => act(t.sam, 'block', { word: answer, ...more });
  t.item = (id) => t.room.viewFor(t.sam).round.feed.find((item) => item.id === id);
  t.status = (id) => t.item(id)?.status;
  t.length = () => RULES.readTime + t.room.seconds * 1000;
  t.finish = () => t.pass(t.length() + RULES.lagLimit + 1);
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
  assert.deepEqual(t.room.viewFor(t.sam).round.said, [{ word: 'ELEPHANT', isKeyWord: true, checked: true }, { word: 'ELK', isKeyWord: false, checked: true }]);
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
  no(() => t.block('elephnt', { sure: true }), /key word/);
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

// ---------------------------------------------------------------- when time runs out

/** Ana's clue, contacted by Ben, with nothing typed yet. */
function counting(t, text = 'Our planet') {
  const id = t.clue(t.ana, text);
  t.contact(t.ben, id);
  return id;
}

test('time runs out: whatever each of them is still typing is sent', () => {
  const t = playing();
  const id = counting(t);
  t.typing(t.ana, 'eart');
  t.typing(t.ana, 'earth');
  t.typing(t.ben, 'Earth');
  t.finish();
  assert.equal(t.status(id), 'matched');
  assert.equal(t.item(id).word, 'EARTH');
});

test('time runs out: it’s sent exactly as typed, even with a “did you mean” on screen', () => {
  const t = playing('koala');
  const id = counting(t, 'Friend from school');
  assert.ok(t.answer(t.ana, 'Koalina').confirm.best);
  assert.ok(t.answer(t.ben, 'Karolinka').confirm);
  t.finish();
  assert.equal(t.status(id), 'missed');
  assert.deepEqual([t.item(id).word, t.item(id).tries[0].word], ['KOALINA', 'KAROLINKA'], 'not the suggestions');
  const again = counting(t, 'Friend from school, again');
  t.answer(t.ana, 'Kowalczyk');
  t.answer(t.ben, 'Kowalczyk');
  t.finish();
  assert.equal(t.status(again), 'matched', 'a name nobody has heard of still matches itself');
  assert.equal(t.item(again).word, 'KOWALCZYK');
});

test('time runs out: a typo still counts as the word it was meant to be', () => {
  const t = playing();
  const one = counting(t);
  t.answer(t.ana, 'earth');
  t.typing(t.ben, 'eatrh');
  t.finish();
  assert.equal(t.status(one), 'matched');
  t.link(t.ana, 'elbow', t.ben, 'elbow'); // now ELE...
  const two = counting(t, 'Goes up and down');
  t.typing(t.ana, 'elevatr');
  t.typing(t.ben, 'elevater');
  t.finish();
  assert.equal(t.status(two), 'matched', 'even when both of them slipped');
  assert.equal(t.item(two).word, 'ELEVATOR');
  assert.ok(t.room.round.used.some((u) => u.word === 'ELEVATOR'), 'and the word they meant is the one that’s used up');
});

test('time runs out: but two different words don’t match just because both are misspelled', () => {
  const t = playing();
  const id = counting(t, 'Never forgets');
  t.typing(t.ana, 'elefant'); //  ELEPHANT, or maybe ELEGANT
  t.typing(t.ben, 'elegent'); //  ELEGANT
  t.finish();
  assert.equal(t.status(id), 'missed');
  t.block('elegant');
  const again = counting(t, 'Never forgets, again');
  t.typing(t.ana, 'elefant');
  t.answer(t.ben, 'elk');
  t.finish();
  assert.equal(t.status(again), 'missed', 'nor does blocking ELEGANT stop someone who meant ELEPHANT');
});

test('time runs out: a typo of the key word cracks it', () => {
  const t = playing();
  counting(t, 'Never forgets');
  t.typing(t.ana, 'elefant');
  t.typing(t.ben, 'elephant');
  t.finish();
  assert.equal(t.room.phase, 'over');
  assert.equal(t.room.round.result.how, 'cracked');
  assert.deepEqual(totals(t), { Ana: 50, Ben: 40, Sam: 0, Cal: 0 });
});

test('time runs out: a miss shows what was typed, and typos can’t be used to hide the key word', () => {
  const t = playing();
  const id = counting(t, 'Never forgets');
  t.typing(t.ana, 'elefant');
  t.typing(t.ben, 'evrest');
  t.finish();
  assert.deepEqual([t.item(id).word, t.item(id).tries[0].word], ['ELEFANT', 'EVREST']);
  assert.deepEqual(t.room.viewFor(t.sam).round.said, [
    { word: 'ELEFANT', isKeyWord: true, checked: false }, // locked: “Not ELEFANT” would point away from ELEPHANT
    { word: 'EVREST', isKeyWord: false, checked: false }, // tapping it asks “did you mean EVEREST?”
  ]);
  no(() => t.block('ELEFANT', { sure: true }), /key word/);
});

test('time runs out: a stray letter or two is shown, but isn’t matched to anything', () => {
  const t = playing();
  const id = counting(t);
  t.answer(t.ana, 'eat');
  t.typing(t.ben, 'ea');
  t.finish();
  assert.equal(t.status(id), 'missed');
  assert.equal(t.item(id).tries[0].word, 'EA');
  assert.deepEqual(t.room.viewFor(t.sam).round.said.map((s) => s.word), ['EAT'], 'and isn’t offered to the Wordmaster');
});

test('time runs out: even a slip in the letters already showing', () => {
  const t = playing();
  t.link(t.ana, 'earth', t.ben, 'earth');
  t.link(t.ana, 'elbow', t.ben, 'elbow'); // now ELE
  const one = counting(t, 'Goes up and down');
  t.answer(t.ana, 'elevator');
  t.typing(t.ben, 'eelvator');
  t.finish();
  assert.equal(t.status(one), 'matched');
  assert.equal(t.room.prefix, 'ELEP');
  const two = counting(t, 'Never forgets');
  t.typing(t.ana, 'eelphant');
  t.typing(t.ben, 'eelphant');
  t.finish();
  assert.equal(t.item(two).word, 'ELEPHANT', 'the word they meant, not the slip they share');
});

test('time runs out: letters that don’t fit are left out', () => {
  const t = playing();
  t.link(t.ana, 'earth', t.ben, 'earth'); // now EL
  const id = counting(t, 'Bends your arm');
  t.answer(t.ana, 'elbow');
  t.typing(t.ben, 'arm');
  t.typing(t.cal, 'EL');
  t.finish();
  assert.deepEqual(t.item(id).tries, [{ by: t.ben.id, word: null, matched: false, out: false }]);
  assert.equal(totals(t).Ben, 15, 'but Ben did type something, so it costs nothing');
});

test('time runs out: an answer already sent is only replaced by a whole new word', () => {
  const t = playing();
  const one = counting(t);
  t.answer(t.ana, 'earth');
  t.typing(t.ana, 'everest'); // too late: the clue-giver is locked in
  t.answer(t.ben, 'earth');
  t.typing(t.ben, 'eag');
  t.finish();
  assert.equal(t.status(one), 'matched');
  t.link(t.ana, 'elbow', t.ben, 'elbow');
  const two = counting(t, 'Goes up and down');
  t.answer(t.ana, 'elevator');
  t.answer(t.ben, 'elegant');
  t.typing(t.ben, 'elevator');
  t.finish();
  assert.equal(t.status(two), 'matched');
});

test('time runs out: the Wordmaster’s half-typed block goes in too', () => {
  const t = playing();
  const one = counting(t);
  t.answer(t.ana, 'earth');
  t.answer(t.ben, 'earth');
  t.typing(t.sam, 'eatrh');
  t.finish();
  assert.equal(t.status(one), 'blocked');
  assert.equal(totals(t).Sam, 10);
  assert.deepEqual(t.room.round.feed.at(-1).word, 'EARTH', 'as the word it named');

  const two = counting(t, 'Tall mountain');
  t.typing(t.ana, 'everest');
  t.typing(t.ben, 'everest');
  t.typing(t.sam, 'eagle');
  t.finish();
  assert.equal(t.status(two), 'matched', 'the wrong word doesn’t stop it');
  assert.equal(totals(t).Sam, 11);
  assert.ok(t.room.round.used.some((u) => u.word === 'EAGLE' && u.how === 'block'));
});

test('time runs out: the clue-giver’s unsent word still loses to a block that named it', () => {
  const t = playing();
  const id = counting(t);
  t.block('earth');
  t.typing(t.ana, 'earth');
  t.answer(t.ben, 'earthquake');
  t.finish();
  assert.equal(t.status(id), 'blocked');
  assert.equal(totals(t).Sam, 10);
});

test('time runs out: the key word is never blocked by accident', () => {
  const t = playing();
  const id = counting(t, 'Never forgets');
  t.typing(t.sam, 'elephnt');
  t.answer(t.ana, 'elephant');
  t.answer(t.ben, 'elk');
  t.finish();
  assert.equal(t.status(id), 'missed');
  assert.equal(t.room.round.used.length, 0);
});

test('time runs out: slow phones get their last letters in, and nobody waits for quick ones', () => {
  const t = playing();
  const done = (who, word) => t.room.act(who, 'draft', { n: t.room.round.contact.n, word, last: true });
  const one = counting(t);
  t.typing(t.ana, 'ear');
  t.typing(t.ben, 'earth');
  t.pass(t.length() + 40);
  done(t.sam, '');
  done(t.cal, '');
  done(t.ben, 'earth');
  t.pass(1200); // Ana was typing and hasn't said she's done, so she's worth waiting for
  assert.equal(t.status(one), 'open');
  done(t.ana, 'earth');
  assert.equal(t.status(one), 'matched', 'the moment the last one is in');
  assert.equal(t.timers(), 0);

  const two = counting(t, 'Bends your arm');
  t.answer(t.ana, 'elbow');
  t.answer(t.ben, 'elbow');
  t.pass(t.length() + RULES.lagGrace - 1);
  assert.equal(t.status(two), 'open');
  t.pass(2);
  assert.equal(t.status(two), 'matched', 'someone who isn’t typing only holds things up for a moment');
});

test('time runs out: an update that arrives just after the answer doesn’t hold things up', () => {
  const t = playing();
  const id = counting(t);
  for (const who of [t.ana, t.ben]) {
    t.answer(who, 'earth');
    t.typing(who, 'earth');
  }
  t.pass(t.length() + RULES.lagGrace + 1);
  assert.equal(t.status(id), 'matched');
});

test('time runs out: a timer that goes off early doesn’t leave everyone hanging', () => {
  const t = playing();
  const id = counting(t);
  t.answer(t.ana, 'earth');
  t.answer(t.ben, 'earth');
  t.pass(t.length() - 3);
  t.room.timeUp();
  assert.equal(t.status(id), 'open');
  assert.equal(t.timers(), 1);
  t.finish();
  assert.equal(t.status(id), 'matched');
});

test('time runs out: once your own clock has ended, your word is final', () => {
  const t = playing();
  const id = counting(t);
  t.answer(t.ana, 'earth');
  const { n } = t.room.round.contact;
  t.pass(t.length() - 20);
  t.room.act(t.ben, 'draft', { n, word: 'eagle', last: true }); // a clock that runs slightly fast
  t.typing(t.ben, 'earth');
  assert.equal(t.status(id), 'open', 'which doesn’t end it early for anyone else');
  t.finish();
  assert.equal(t.item(id).tries[0].word, 'EAGLE');
});

test('what people are typing is never sent to anyone, and doesn’t carry over', () => {
  const t = playing();
  const before = t.effects.length;
  counting(t);
  const { n } = t.room.round.contact;
  t.typing(t.ana, 'earth');
  t.typing(t.sam, 'everest');
  assert.equal(t.effects.length, before + 2, 'only the clue and the contact were announced');
  for (const p of [t.sam, t.ana, t.ben, t.cal]) assert.ok(!/earth|everest/i.test(JSON.stringify(t.room.viewFor(p))));
  t.typing(t.ana, '  ');
  t.finish();
  const id = counting(t, 'Tall mountain');
  t.room.act(t.ben, 'draft', { n, word: 'everest' }); // a late message about the last contact
  t.finish();
  assert.deepEqual([t.item(id).word, t.item(id).tries[0].word], [null, null]);
  assert.deepEqual(t.room.act(t.ben, 'draft', { n, word: 'x' }), {}, 'and is harmless when nothing is running');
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

test('the key word has to be in the dictionary, however sure the Wordmaster is', () => {
  const t = table();
  const pick = (word, sure) => t.room.act(t.sam, 'pickWord', { word, sure });
  t.room.act(t.sam, 'volunteer');
  t.room.act(t.sam, 'start');
  for (const sure of [false, true]) {
    for (const word of ['treooeoe', 'Shakespeare', 'Paris', 'zorblax']) no(() => pick(word, sure), /isn’t in the dictionary/);
    no(() => pick('ice cream', sure), /single word/);
    no(() => pick('it', sure), /three letters/);
  }
  const { confirm } = pick('elefant', true);
  assert.deepEqual([confirm.best, confirm.keep], ['ELEPHANT', false], 'a typo is corrected, and can’t be kept');
  assert.equal(t.room.phase, 'picking');
  pick('ELEPHANT', true);
  assert.equal(t.room.round.word, 'ELEPHANT');
});

test('unusual dictionary words can be the key word, once the Wordmaster says it isn’t a typo', () => {
  const t = table();
  t.room.act(t.sam, 'volunteer');
  t.room.act(t.sam, 'start');
  const { confirm } = t.room.act(t.sam, 'pickWord', { word: 'aahing' });
  assert.equal(confirm.keep, true);
  t.room.act(t.sam, 'pickWord', { word: 'aahing', sure: true });
  assert.equal(t.room.round.word, 'AAHING');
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

test('points: 1 for every other dictionary word blocked, clue or no clue, contact or no contact', () => {
  const t = playing();
  t.block('ear');
  t.block('egg');
  assert.equal(totals(t).Sam, 2);
  const id = t.clue(t.ana, 'Our planet');
  t.contact(t.ben, id);
  t.block('engine');
  t.block('eclipse');
  assert.equal(totals(t).Sam, 4);
  t.answer(t.ana, 'earth');
  t.block('earth');
  assert.equal(totals(t).Sam, 14);
});

test('points: names, phrases and made-up words can be blocked, but earn nothing', () => {
  const t = playing();
  t.block('Everest'); //                      a name the game knows
  t.block('evil twin'); //                    two words
  t.block('eeyoreish', { sure: true }); //    made up, and kept when asked
  assert.equal(totals(t).Sam, 0);
  assert.deepEqual(t.room.round.used.map((u) => u.word), ['EVEREST', 'EVILTWIN', 'EEYOREISH'], 'they’re out all the same');
  no(() => t.link(t.ana, 'everest', t.ben, 'everest'), /already out/);
  t.finish();
  t.block('eyot', { sure: true }); // unusual, but in the dictionary
  assert.equal(totals(t).Sam, 11, 'which counts (the other 10 are for Ana’s silence)');
});

test('points: naming the clue-giver’s word earns 10 even if it’s a name', () => {
  const t = playing();
  counting(t, 'Tall mountain');
  t.answer(t.ana, 'everest');
  t.block('everest');
  assert.equal(totals(t).Sam, 10);
});

test('points: the full 10 for the Wordmaster when the clue-giver never gives a word', () => {
  const t = playing();
  const wordmaster = [{ id: t.sam.id, points: 10 }];
  counting(t);
  t.answer(t.ben, 'earth');
  t.finish();
  assert.equal(totals(t).Sam, 10, 'whether or not they blocked anything');
  assert.deepEqual(t.effects.at(-1).points, wordmaster);
  assert.equal(t.room.viewFor(t.sam).match.scores[0].blocks, 1);

  counting(t);
  t.block('eagle');
  t.block('engine');
  t.answer(t.ben, 'earth');
  t.finish();
  assert.equal(totals(t).Sam, 21, '10 in all for one of the blocks, 1 for the other');
  assert.deepEqual(t.effects.at(-1).points, wordmaster);

  counting(t);
  t.finish();
  assert.equal(totals(t).Sam, 31);
  assert.equal(totals(t).Ben, -5, 'pressing Contact and typing nothing still costs 5');
  assert.deepEqual(t.effects.at(-1).points, [...wordmaster, { id: t.ben.id, points: -5 }]);
});

test('points: but not when they typed something, however wrong', () => {
  const t = playing();
  const id = counting(t);
  t.answer(t.ben, 'earth');
  t.typing(t.ana, 'ezzz');
  t.finish();
  assert.equal(t.item(id).word, 'EZZZ');
  assert.equal(totals(t).Sam, 0);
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
  t.typing(t.ben, 'eaz');
  t.finish();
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
