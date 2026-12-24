import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, isReal, sameWord, suggest } from '../server/words.js';
import { ideas } from '../server/ideas.js';

test('a real word that fits goes straight through', () => {
  assert.deepEqual(check('Elephant', 'EL'), { word: 'ELEPHANT' });
  assert.deepEqual(check('ice cream', 'I'), { word: 'ICECREAM' });
});

test('typos get the word you probably meant, first', () => {
  const typos = {
    elefant: 'ELEPHANT', recieve: 'RECEIVE', girafe: 'GIRAFFE', brocolli: 'BROCCOLI', dinasour: 'DINOSAUR',
    pinapple: 'PINEAPPLE', tomorow: 'TOMORROW', umberella: 'UMBRELLA', chocolte: 'CHOCOLATE', octapus: 'OCTOPUS',
  };
  for (const [typed, meant] of Object.entries(typos)) assert.equal(check(typed, meant[0]).best, meant, typed);
});

test('corrections always fit the revealed letters', () => {
  const { best, others } = check('elefant', 'ELEP');
  assert.equal(best, 'ELEPHANT');
  assert.ok(others.every((word) => word.startsWith('ELEP')));
});

test('unrelated words are turned away, not bent until they fit', () => {
  assert.deepEqual(check('tiger', 'EL'), { wrongStart: true });
  assert.deepEqual(check('james', 'E'), { wrongStart: true });
  assert.deepEqual(check('sonos', 'E'), { wrongStart: true });
});

test('a word nobody has heard of can still be kept as typed', () => {
  const answer = check('Zorblax', 'Z');
  assert.equal(answer.typed, 'ZORBLAX');
  assert.equal(answer.keep, true);
});

test('dictionary words are real; names, phrases and gibberish are not', () => {
  const real = 'elephant donut scatter spices yoyo tshirt jetpack selfie podcast frisbee quagga running colour';
  const not = 'everest shakespeare paris monday christmas pikachu netflix icecream treooeoe zorblax asdf elefant';
  for (const word of real.split(' ')) assert.ok(isReal(word.toUpperCase()), word);
  for (const word of not.split(' ')) assert.ok(!isReal(word.toUpperCase()), word);
});

test('every idea the game offers can be a key word', () => {
  assert.deepEqual(ideas.filter((word) => !isReal(word) || word.length < 3), []);
});

test('an unusual word is only queried if a common one is close', () => {
  assert.deepEqual(check('quoin', 'Q'), { word: 'QUOIN' });
  const { best, keep, real } = check('aahing', 'A');
  assert.ok(best && keep && real);
});

test('for the key word, names and made-up words can’t be kept or suggested', () => {
  assert.equal(check('Zorblax', '', { realOnly: true }).keep, false);
  assert.equal(check('Paris', '', { realOnly: true }).word, undefined);
  assert.equal(check('Paris', '').word, 'PARIS');
  for (const typo of ['shakespere', 'londn', 'pokemn', 'girafe']) assert.ok(suggest(typo.toUpperCase(), '', { realOnly: true }).every(isReal), typo);
});

test('rude words are real, but the game never brings them up', () => {
  assert.ok(isReal('SHIT') && check('shit', 'S').word);
  for (const typo of ['SHTI', 'FCUK', 'COKC']) assert.ok(!suggest(typo).some((word) => ['SHIT', 'FUCK', 'COCK'].includes(word)), typo);
});

test('plurals and spelling variants are the same word; lookalikes are not', () => {
  for (const [a, b] of [['ELEPHANT', 'ELEPHANTS'], ['COLOUR', 'COLOR'], ['BERRIES', 'BERRY'], ['WOLVES', 'WOLF'], ['DONUT', 'DOUGHNUTS']]) assert.ok(sameWord(a, b), `${a} ${b}`);
  for (const [a, b] of [['ELEPHANT', 'ELEGANT'], ['PRINCES', 'PRINCESS'], ['DESERT', 'DESSERT'], ['NEWS', 'NEW'], ['RUN', 'RUNNING']]) assert.ok(!sameWord(a, b), `${a} ${b}`);
});

test('two spellings of a name the dictionary has never heard of still match', () => {
  assert.ok(sameWord('ZORBLAXIA', 'ZORBLAKSIA'));
  assert.ok(!sameWord('ELEFANT', 'ELEGANT'), 'but a typo never counts as a different real word');
});
