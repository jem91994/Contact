import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, sameWord } from '../server/words.js';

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

test('plurals and spelling variants are the same word; lookalikes are not', () => {
  for (const [a, b] of [['ELEPHANT', 'ELEPHANTS'], ['COLOUR', 'COLOR'], ['BERRIES', 'BERRY'], ['WOLVES', 'WOLF'], ['DONUT', 'DOUGHNUTS']]) assert.ok(sameWord(a, b), `${a} ${b}`);
  for (const [a, b] of [['ELEPHANT', 'ELEGANT'], ['PRINCES', 'PRINCESS'], ['DESERT', 'DESSERT'], ['NEWS', 'NEW'], ['RUN', 'RUNNING']]) assert.ok(!sameWord(a, b), `${a} ${b}`);
});

test('two spellings of a name the dictionary has never heard of still match', () => {
  assert.ok(sameWord('ZORBLAXIA', 'ZORBLAKSIA'));
  assert.ok(!sameWord('ELEFANT', 'ELEGANT'), 'but a typo never counts as a different real word');
});
