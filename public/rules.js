import { html } from './vendor/preact-htm.js';

const steps = [
  [html`<rect x="4" y="12" width="24" height="24" /><rect x="32" y="12" width="24" height="24" class="faint" />`,
    'The Wordmaster picks a key word from the dictionary: no names, nothing made up. Everyone sees the first letter, but not how long the word is.'],
  [html`<path d="M6 8h48v24H24l-10 9v-9H6z" />`,
    'Think of any word that starts with that letter, and type or record a clue for it. Names are fine here.'],
  [html`<circle cx="22" cy="24" r="16" class="one" /><circle cx="38" cy="24" r="16" class="two" /><path d="M30 10.1a16 16 0 0 1 0 27.8 16 16 0 0 1 0-27.8z" class="both" />`,
    'Know what someone means? Press Contact. You and the clue-giver both have to type the word before time runs out, and anyone else can join in. Whatever is in your box at zero is sent. If you match, the next letter is revealed.'],
  [html`<circle cx="13" cy="24" r="11" class="one" /><circle cx="47" cy="24" r="11" class="two" /><rect x="26" y="2" width="8" height="44" class="bar" />`,
    'The Wordmaster blocks words by saying what it’s not: “Not SNAKE”. A blocked word is out for the round. During a contact, the clue-giver can’t see the blocks until they’ve locked in their word. The key word can’t be blocked.'],
  [html`<rect x="4" y="15" width="23" height="18" class="faint" /><rect x="33" y="15" width="23" height="18" />`,
    'No match? The clue is out and everyone sees both words. If the Wordmaster leaves one of them alone, ask yourself why.'],
  [html`<path d="M12 36 9 14l13 8 8-15 8 15 13-8-3 22z" />`,
    'Make contact on the key word itself to win the round. Whoever gave that clue is the next Wordmaster.'],
];

const points = [
  ['Your clue gets through', 25],
  ['You answer a clue that gets through', 15],
  ['Your clue cracks the key word', 50],
  ['You answer the key word clue', 40],
  ['As Wordmaster, you block the word in a contact, or the clue-giver never types one', 10],
  ['As Wordmaster, you block any other dictionary word', 1],
  ['You press Contact and type nothing', '−5'],
];

export const Rules = () => html`
  <ul class="rules">
    ${steps.map(([picture, text], i) => html`<li key=${i}><svg viewBox="0 0 60 48" aria-hidden="true">${picture}</svg><p>${text}</p></li>`)}
  </ul>
  <p class="points-intro">A match is one round for each player. Most points wins.</p>
  <dl class="points">${points.map(([what, worth]) => html`<div key=${what}><dt>${what}</dt><dd>${worth}</dd></div>`)}</dl>`;
