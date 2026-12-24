// The rules of Contact. One Room is one group of friends playing round after round.
//
// Nothing in here knows about browsers or sockets. The server passes each
// player's action to act(), and sends everyone viewFor(player) after a change.
// viewFor is also what keeps secrets: the key word only goes to the Wordmaster,
// and what people type during a countdown stays private until it's over.
//
// A contact goes like this:
//   someone presses Contact -> everyone reads the clue -> countdown -> result
// From the moment it starts, the clue-giver and any other guesser can answer, and
// the Wordmaster can block. The clue-giver has to answer too, or it fails. They
// don't see the blocks until they've locked in their word, so they can't dodge one.
//
// A match is one round per player. Points add up across it, and it ends with the
// final rankings, or sooner if most players vote to stop between rounds.

import { randomBytes } from 'node:crypto';
import { MAX_WORD, check, normalise, sameWord } from './words.js';
import { ideas } from './ideas.js';

export const RULES = {
  minPlayers: 3, //           the Wordmaster and two people to make contact
  maxPlayers: 16,
  countdowns: [5, 8, 10, 15], // seconds the host can choose from
  readTime: 2000, //          ms everyone gets to read a clue before its countdown
  openClues: 3, //            unanswered clues one player can have at once
  shortestKeyWord: 3,
  clueLength: 200,
  nameLength: 16,
  lagGrace: 600, //           ms after zero in which words already on their way still count
  finalePause: 7000, //       ms to take in the last round before the final rankings
};

/** What everything is worth. */
export const POINTS = {
  clue: 25, //       your clue gets through
  answer: 15, //     you match a clue that gets through
  keyClue: 50, //    your clue for the key word gets through
  keyAnswer: 40, //  you match it
  block: 10, //      Wordmaster: naming the clue-giver's word during a contact
  otherBlock: 1, //  Wordmaster: blocking any other word, in a contact or not
  otherBlockCap: 25, // the most those can add up to in one round (not in the instructions)
  silence: -5, //    pressing Contact and then typing nothing
};

const COLOURS = 12;
const AWAY_TOO_LONG = 10 * 60_000;
const EMPTY_TOO_LONG = 30 * 60_000;

/** A move the rules don't allow. The message is shown to the player as it is. */
export class Refused extends Error {}

function refuse(message) {
  throw new Refused(message);
}

function setTimer(ms, run) {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}

export class Room {
  /**
   * @param {string} code
   * @param {object} [hooks] replaced in the tests to control time and chance
   *   notify(effects)   called after every change; effects drive sounds and animations
   */
  constructor(code, { notify = () => {}, later = setTimer, now = Date.now, random = Math.random } = {}) {
    Object.assign(this, { code, notify, later, now, random });
    this.players = new Map();
    this.seats = 0;
    this.hostId = null;
    this.volunteerId = null;
    this.seconds = RULES.countdowns[0];
    this.phase = 'lobby'; // lobby -> picking -> playing -> over -> picking ... -> final
    this.round = null;
    this.rounds = 0; // every round ever started here, so each has its own number
    this.match = null;
    this.stopFinale = null;
    this.clips = new Map(); // voice clues
    this.usedIdeas = new Set();
    this.lastActive = now();
  }

  // -------------------------------------------------------------- people

  /** Everyone still in the game, whether or not their phone is awake. */
  present() {
    return [...this.players.values()].filter((p) => !p.gone);
  }

  online() {
    return this.present().filter((p) => p.online);
  }

  /** The host, or whoever has been here longest while the host is away. */
  host() {
    const host = this.players.get(this.hostId);
    return host && !host.gone && host.online ? host : this.online()[0] ?? null;
  }

  join(rawName) {
    const name = tidy(rawName, RULES.nameLength) || refuse('Type your name first.');
    if (this.present().length >= RULES.maxPlayers) refuse('This game is full.');

    const taken = new Set(this.present().map((p) => p.name.toLowerCase()));
    let unique = name;
    for (let n = 2; taken.has(unique.toLowerCase()); n++) unique = `${name} ${n}`;

    const inUse = new Set(this.present().map((p) => p.colour));
    let colour = this.seats % COLOURS;
    for (let tries = 0; inUse.has(colour) && tries < COLOURS; tries++) colour = (colour + 1) % COLOURS;

    const player = {
      id: `p${++this.seats}`,
      token: randomBytes(18).toString('base64url'),
      name: unique,
      colour,
      online: true,
      gone: false,
      lastSeen: this.now(),
    };
    this.players.set(player.id, player);
    if (!this.present().some((p) => p.id === this.hostId)) this.hostId = player.id;
    this.checkFinale(); // one more player means one more round
    this.changed([{ type: 'join', by: player.id }]);
    return player;
  }

  byToken(token) {
    return this.present().find((p) => p.token === token) ?? null;
  }

  setOnline(player, online) {
    if (player.gone || player.online === online) return;
    player.online = online;
    player.lastSeen = this.now();
    this.changed();
  }

  remove(player) {
    if (player.gone) return;
    player.gone = true;
    player.online = false;
    if (this.volunteerId === player.id) this.volunteerId = null;
    if (this.hostId === player.id) this.hostId = (this.online()[0] ?? this.present()[0])?.id ?? null;

    const { round } = this;
    const wasOver = this.phase === 'over';
    if (round && round.wordmasterId === player.id && this.phase === 'playing') {
      this.endRound('left');
    } else if (round && round.wordmasterId === player.id && this.phase === 'picking') {
      if (this.present().length) this.beginPicking(this.randomPlayer(), 'random', { again: true });
      else this.phase = 'lobby';
    } else if (round && this.phase === 'playing') {
      this.dropFromContact(player);
      round.feed = round.feed.filter((item) => !(item.kind === 'clue' && item.by === player.id && item.status === 'open'));
      this.checkGiveUp();
    } else if (this.phase === 'over' && round.result.nextId === player.id) {
      round.result.nextId = null;
    }
    this.match?.endVotes.delete(player.id);
    if (!this.checkEndVotes()) this.checkFinale();
    this.changed([{ type: 'leave', by: player.id }, ...(this.phase === 'over' && !wasOver ? [{ type: 'over' }] : [])]);
  }

  /** Clears out people who never came back. Returns true when the room itself can go. */
  sweep() {
    const now = this.now();
    for (const player of this.present()) {
      if (!player.online && now - player.lastSeen > AWAY_TOO_LONG && this.online().length) this.remove(player);
    }
    if (this.online().length) this.lastActive = now;
    return now - this.lastActive > EMPTY_TOO_LONG;
  }

  close() {
    this.round?.contact?.stop();
    this.stopFinale?.();
  }

  // -------------------------------------------------------------- actions

  /** Runs one player's action. Throws Refused when the rules say no. */
  act(player, type, data = {}) {
    if (!Object.hasOwn(ACTIONS, type)) refuse('That isn’t something you can do here.');
    if (player.gone) refuse('You’ve left this game.');
    return ACTIONS[type].call(this, player, data ?? {}) ?? {};
  }

  changed(effects = []) {
    this.notify(effects);
  }

  asHost(player) {
    if (this.host()?.id !== player.id) refuse('Only the host can do that.');
  }

  asGuesser(player) {
    const round = this.inPlay();
    if (player.id === round.wordmasterId) refuse('You’re the Wordmaster this round.');
    return round;
  }

  asWordmaster(player) {
    const round = this.inPlay();
    if (player.id !== round.wordmasterId) refuse('Only the Wordmaster can block.');
    return round;
  }

  inPlay() {
    if (this.phase !== 'playing') refuse('The round isn’t running right now.');
    return this.round;
  }

  // -------------------------------------------------------------- starting a round

  /** `again` hands the same round to someone else instead of starting a new one. */
  beginPicking(wordmaster, how, { again = false } = {}) {
    this.phase = 'picking';
    if (!again) {
      this.rounds++;
      this.match.round++;
    }
    this.checkFinale();
    this.volunteerId = null;
    this.clips.clear();
    this.round = {
      number: this.rounds,
      wordmasterId: wordmaster.id,
      how, // volunteer, random, or won
      word: null,
      revealed: 1,
      feed: [],
      nextItem: 1,
      used: [], // words that are out of play this round
      said: [], // words from failed contacts, ready for the Wordmaster to block
      contacts: 0,
      contact: null,
      gained: new Map(), // player id -> points this round
      otherBlocks: 0, //    points so far for blocks that weren't a clue's word
      giveUp: new Set(),
      startedAt: 0,
      count: { clues: 0, contacts: 0, blocks: 0, misses: 0 },
      result: null,
    };
    const effects = [];
    if (how === 'random') {
      effects.push({ type: 'spin', chosen: wordmaster.id, among: this.online().map((p) => p.id) });
    }
    this.changed(effects);
  }

  randomPlayer(exceptId) {
    const here = this.online().length ? this.online() : this.present();
    const others = here.filter((p) => p.id !== exceptId);
    const pool = others.length ? others : here;
    return pool[Math.floor(this.random() * pool.length)];
  }

  /** Counts everyone who has joined. A locked phone doesn't hold up the others. */
  requireEnoughPlayers() {
    const short = RULES.minPlayers - this.present().length;
    if (short > 0) refuse(`You need ${short} more ${short === 1 ? 'player' : 'players'}.`);
  }

  get prefix() {
    return this.round.word.slice(0, this.round.revealed);
  }

  // -------------------------------------------------------------- the match

  beginMatch() {
    this.match = {
      round: 0, //            the one being played, starting from 1
      played: 0, //           rounds finished
      scores: new Map(), //   player id -> { total, clues, answers, blocks }
      endVotes: new Set(),
      endedBy: null, //       'rounds' or 'vote'
    };
  }

  /** One round per player. Someone joining adds a round, someone leaving removes one. */
  matchLength() {
    return Math.max(this.match.round, this.present().length);
  }

  scoreOf(id) {
    const { scores } = this.match;
    if (!scores.has(id)) scores.set(id, { total: 0, clues: 0, answers: 0, blocks: 0 });
    return scores.get(id);
  }

  award(id, points) {
    const { gained } = this.round;
    this.scoreOf(id).total += points;
    gained.set(id, (gained.get(id) ?? 0) + points);
    return { id, points };
  }

  awardContact(clue, matched, forClue, forAnswer) {
    this.scoreOf(clue.by).clues++;
    for (const id of matched) this.scoreOf(id).answers++;
    return [this.award(clue.by, forClue), ...matched.map((id) => this.award(id, forAnswer))];
  }

  /** One point for a word that wasn't (yet) anyone's clue. Returns what it earned. */
  awardOtherBlock() {
    const { round } = this;
    const points = Math.min(POINTS.otherBlock, POINTS.otherBlockCap - round.otherBlocks);
    if (points <= 0) return 0;
    round.otherBlocks += points;
    this.award(round.wordmasterId, points);
    return points;
  }

  /** The clue's word is worth 10 in all, even if it first scored as an ordinary block. */
  awardClueBlock(contact, word) {
    const { round } = this;
    const already = contact.paid.get(word) ?? 0;
    round.otherBlocks -= already;
    this.award(round.wordmasterId, POINTS.block - already);
    return { id: round.wordmasterId, points: POINTS.block };
  }

  /** Whoever pressed Contact owes 5 if they never typed a thing. A dropped signal is let off. */
  chargeSilence(contact) {
    const starter = this.players.get(contact.starterId);
    if (contact.tried.has(starter.id) || !starter.online) return [];
    return [this.award(starter.id, POINTS.silence)];
  }

  /** After the last round, everyone gets a moment before the final rankings. */
  checkFinale() {
    const due = this.phase === 'over' && this.match.round >= this.matchLength();
    if (due && !this.stopFinale) {
      this.stopFinale = this.later(RULES.finalePause, () => {
        this.endMatch('rounds');
        this.changed([{ type: 'final' }]);
      });
    } else if (!due && this.stopFinale) {
      this.stopFinale();
      this.stopFinale = null;
    }
  }

  endMatch(endedBy) {
    this.stopFinale?.();
    this.stopFinale = null;
    this.match.endedBy = endedBy;
    this.phase = 'final';
  }

  endVotesNeeded() {
    return Math.floor(this.online().length / 2) + 1;
  }

  /** Ends the match once most of the people here have voted to stop. */
  checkEndVotes() {
    if (this.phase !== 'over' && this.phase !== 'picking') return false;
    const votes = [...this.match.endVotes].filter((id) => this.players.get(id).online).length;
    if (!votes || votes < this.endVotesNeeded()) return false;
    this.endMatch('vote');
    return true;
  }

  // -------------------------------------------------------------- the feed

  post(item) {
    const entry = { id: this.round.nextItem++, ...item };
    this.round.feed.push(entry);
    return entry;
  }

  openClues() {
    return this.round.feed.filter((item) => item.kind === 'clue' && item.status === 'open');
  }

  clue(id) {
    return this.round.feed.find((item) => item.kind === 'clue' && item.id === id) ?? refuse('That clue is gone.');
  }

  ownClue(player, id) {
    const clue = this.clue(id);
    if (clue.by !== player.id) refuse('That isn’t your clue.');
    return clue;
  }

  refuseTooMany(player) {
    const waiting = this.openClues().filter((c) => c.by === player.id).length;
    if (waiting >= RULES.openClues) refuse(`You have ${waiting} clues waiting. Take one back to add another.`);
  }

  refuseUsed(word) {
    if (this.isOut(word)) refuse(`${word} is already out this round.`);
  }

  retire(word, how) {
    this.round.used.push({ word, how });
    this.round.said = this.round.said.filter((w) => !sameWord(w, word));
  }

  isOut(word) {
    return this.round.used.some((u) => sameWord(u.word, word));
  }

  // -------------------------------------------------------------- contact

  /** Time's up: compare what was typed. */
  finishContact() {
    const { round } = this;
    const { contact } = round;
    const { answers } = contact;
    contact.stop();
    round.contact = null;

    const clue = this.clue(contact.clueId);
    const word = answers.get(clue.by) ?? null; // null when the clue-giver ran out of time
    const others = [...new Set([contact.starterId, ...answers.keys()])].filter((id) => id !== clue.by);
    const tries = others.map((id) => {
      const said = answers.get(id) ?? null;
      return { by: id, word: said, matched: Boolean(word && said && sameWord(said, word)) };
    });
    const matched = tries.filter((t) => t.matched).map((t) => t.by);
    Object.assign(clue, { word, tries });
    const result = { clueId: clue.id, by: clue.by, word, tries, matched };

    if (!matched.length) {
      clue.status = 'missed';
      round.count.misses++;
      // Nothing is blocked automatically. The Wordmaster has to choose to block
      // these, and can't block the key word, which is a hint in itself.
      for (const said of [word, ...tries.map((t) => t.word)]) {
        if (!said || this.isOut(said) || round.said.some((w) => sameWord(w, said))) continue;
        round.said.push(said);
      }
      this.changed([{ type: 'miss', ...result, points: this.chargeSilence(contact) }]);
      return;
    }

    round.count.contacts++;
    if (sameWord(word, round.word)) {
      clue.status = 'cracked';
      const points = [...this.awardContact(clue, matched, POINTS.keyClue, POINTS.keyAnswer), ...this.chargeSilence(contact)];
      this.endRound('cracked', clue, matched, points);
      this.changed([{ type: 'cracked', ...result, points, keyWord: round.word }]);
      return;
    }

    clue.status = 'matched';
    const points = [...this.awardContact(clue, matched, POINTS.clue, POINTS.answer), ...this.chargeSilence(contact)];
    this.retire(word, 'contact');
    if (round.revealed === round.word.length) {
      // Every letter was already out, so there is nothing left to reveal.
      this.endRound('complete', clue, matched, points);
      this.changed([{ type: 'cracked', ...result, points, keyWord: round.word }]);
      return;
    }

    round.revealed++;
    this.post({ kind: 'letter', prefix: this.prefix });
    round.said = round.said.filter((w) => w.startsWith(this.prefix));
    // Most waiting clues won't fit the new letters, and only their authors know
    // which do. They're cleared, and the author can send one again with a tap.
    for (const other of this.openClues()) other.status = 'cleared';
    this.changed([{ type: 'match', ...result, points, prefix: this.prefix }]);
  }

  /** The Wordmaster has named the word the clue-giver typed, so the contact is over. */
  blockContact(word) {
    const { round } = this;
    const { contact } = round;
    const clue = this.clue(contact.clueId);
    contact.stop();
    round.contact = null;
    Object.assign(clue, { status: 'blocked', word });
    const points = [this.awardClueBlock(contact, contact.nots.find((not) => sameWord(not, word)))];
    this.changed([{ type: 'block', clueId: clue.id, by: clue.by, starter: contact.starterId, word, points }]);
  }

  /** Is this the clue-giver, still to lock in a word? Then the blocks are kept from them. */
  isBlindfolded(player) {
    const { contact } = this.round;
    return Boolean(contact) && this.clue(contact.clueId).by === player.id && !contact.answers.has(player.id);
  }

  dropFromContact(player) {
    const { round } = this;
    const { contact } = round;
    if (!contact) return;
    contact.answers.delete(player.id);
    const giver = this.clue(contact.clueId).by;
    if (contact.starterId === player.id) contact.starterId = [...contact.answers.keys()].find((id) => id !== giver) ?? null;
    if (contact.starterId && giver !== player.id) return;
    contact.stop();
    round.contact = null;
  }

  // -------------------------------------------------------------- ending a round

  endRound(how, clue = null, matched = [], points = []) {
    const { round } = this;
    round.contact?.stop();
    round.contact = null;
    // The clue-giver who got there is next. If everyone gave up, the Wordmaster stays on.
    const nextId = clue ? clue.by : how === 'gaveUp' ? round.wordmasterId : null;
    round.result = {
      how, // cracked, complete, gaveUp, ended, or left
      word: round.word,
      clueBy: clue?.by ?? null,
      contactBy: matched,
      points,
      nextId,
      seconds: Math.round((this.now() - round.startedAt) / 1000),
      ...round.count,
    };
    this.phase = 'over';
    this.match.played++;
    this.checkFinale();
  }

  giveUpNeeded() {
    const guessers = this.online().filter((p) => p.id !== this.round.wordmasterId);
    return Math.floor(guessers.length / 2) + 1;
  }

  checkGiveUp() {
    if (this.phase !== 'playing') return false;
    const { round } = this;
    const votes = [...round.giveUp].filter((id) => this.players.get(id).online).length;
    if (!votes || votes < this.giveUpNeeded()) return false;
    this.endRound('gaveUp');
    return true;
  }

  // -------------------------------------------------------------- what each player may see

  /** The effects of a change, minus any that would give something away to this player. */
  effectsFor(player, effects) {
    if (!this.round?.contact || !this.isBlindfolded(player)) return effects;
    return effects.filter((effect) => effect.type !== 'not');
  }

  viewFor(player) {
    return {
      code: this.code,
      phase: this.phase,
      you: player.id,
      host: this.host()?.id ?? null,
      volunteer: this.volunteerId,
      seconds: this.seconds,
      players: [...this.players.values()].map(({ id, name, colour, online, gone }) => ({ id, name, colour, online, gone })),
      round: this.round && this.phase !== 'lobby' ? this.roundFor(player) : null,
      match: this.match && this.phase !== 'lobby' ? this.matchView() : null,
    };
  }

  matchView() {
    const { match, round } = this;
    const scores = this.present().map(({ id }) => ({ id, gained: round.gained.get(id) ?? 0, ...this.scoreOf(id) }));
    scores.sort((a, b) => b.total - a.total);
    for (const score of scores) score.rank = 1 + scores.filter((other) => other.total > score.total).length; // ties share a rank
    return {
      round: match.round,
      rounds: this.matchLength(),
      played: match.played,
      endedBy: match.endedBy,
      scores,
      endVotes: [...match.endVotes],
      endVotesNeeded: this.endVotesNeeded(),
    };
  }

  roundFor(player) {
    const { round } = this;
    const over = this.phase === 'over';
    const isWordmaster = player.id === round.wordmasterId;
    const { contact } = round;
    const now = this.now();
    const blindfolded = this.isBlindfolded(player);
    const isHidden = (word) => blindfolded && contact.nots.includes(word);
    return {
      number: round.number,
      wordmaster: round.wordmasterId,
      how: round.how,
      prefix: round.word ? this.prefix : '',
      word: over || isWordmaster ? round.word : null,
      used: round.used.filter((u) => !isHidden(u.word)),
      said: isWordmaster ? round.said.map((word) => ({ word, isKeyWord: sameWord(word, round.word) })) : [],
      feed: round.feed
        .filter((item) => item.kind !== 'not' || !isHidden(item.word))
        .map((item) => (item.kind === 'clue' ? this.clueFor(item, isHidden) : item)),
      contact: contact && {
        n: contact.n,
        clueId: contact.clueId,
        starter: contact.starterId,
        answered: [...contact.answers.keys()], // who has typed something, never what
        yours: contact.answers.get(player.id) ?? null,
        bounced: contact.bounced.get(player.id) ?? null, // your word, if it was just blocked
        nots: blindfolded ? [] : contact.nots,
        toGo: Math.max(0, contact.goAt - now), // ms until the countdown starts
        left: Math.max(0, contact.endsAt - now), // ms until it ends
        total: contact.endsAt - contact.goAt,
      },
      giveUp: this.phase === 'playing' ? { votes: [...round.giveUp], needed: this.giveUpNeeded() } : null,
      result: round.result,
    };
  }

  // Safe to send to everyone: a clue only gains words once they've been said.
  clueFor({ kind, id, by, text, voice, status, word, tries }, isHidden) {
    const { used } = this.round;
    const isOut = (said) => Boolean(said) && used.some((u) => sameWord(u.word, said) && !isHidden(u.word));
    return {
      kind, id, by, text, voice, status, word,
      out: isOut(word),
      tries: tries?.map((t) => ({ ...t, out: isOut(t.word) })) ?? null,
    };
  }
}

// ---------------------------------------------------------------- what players can do

const ACTIONS = {
  // Lobby

  volunteer(player, { on = true }) {
    if (this.phase !== 'lobby') refuse('The game has already started.');
    if (on && this.volunteerId && this.volunteerId !== player.id) refuse(`${this.players.get(this.volunteerId).name} got there first.`);
    if (on) this.volunteerId = player.id;
    else if (this.volunteerId === player.id) this.volunteerId = null;
    this.changed();
  },

  setCountdown(player, { seconds }) {
    this.asHost(player);
    if (this.phase === 'playing') refuse('Wait until this round is over.');
    if (!RULES.countdowns.includes(seconds)) refuse('Pick one of the countdown lengths.');
    this.seconds = seconds;
    this.changed();
  },

  start(player) {
    this.asHost(player);
    if (this.phase !== 'lobby') refuse('The game has already started.');
    this.requireEnoughPlayers();
    this.beginMatch();
    const volunteer = this.players.get(this.volunteerId);
    if (volunteer?.online) this.beginPicking(volunteer, 'volunteer');
    else this.beginPicking(this.randomPlayer(), 'random');
  },

  // Wordmaster picks the key word

  idea(player) {
    if (this.phase !== 'picking' || player.id !== this.round.wordmasterId) refuse('Only the Wordmaster needs ideas.');
    let fresh = ideas.filter((word) => !this.usedIdeas.has(word));
    if (!fresh.length) {
      this.usedIdeas.clear();
      fresh = ideas;
    }
    const word = fresh[Math.floor(this.random() * fresh.length)];
    this.usedIdeas.add(word);
    return { word };
  },

  pickWord(player, { word, sure }) {
    if (this.phase !== 'picking') refuse('The key word is already set.');
    if (player.id !== this.round.wordmasterId) refuse('Only the Wordmaster picks the key word.');
    const settled = settle(word, sure);
    if (settled.confirm) return settled;
    if (settled.word.length < RULES.shortestKeyWord) refuse('Pick a word with at least three letters.');
    this.round.word = settled.word;
    this.round.startedAt = this.now();
    this.match.endVotes.clear();
    this.phase = 'playing';
    this.changed([{ type: 'begin', prefix: this.prefix }]);
  },

  // Guessers

  giveClue(player, { text, voice }) {
    const round = this.asGuesser(player);
    const hint = tidy(text, RULES.clueLength);
    const clip = voice && this.clips.get(voice.id);
    if (voice && clip?.by !== player.id) refuse('That recording didn’t upload. Try recording it again.');
    if (!hint && !clip) refuse('Write a clue or record one first.');
    this.refuseTooMany(player);

    round.count.clues++;
    const clue = this.post({
      kind: 'clue',
      by: player.id,
      text: clip ? '' : hint,
      voice: clip ? { id: voice.id, seconds: clip.seconds, bars: clip.bars } : null,
      status: 'open', // then matched, blocked, missed, cleared, or cracked
      word: null, //     only known once it's said
      tries: null,
    });
    this.changed([{ type: 'clue', by: player.id, id: clue.id }]);
    return { id: clue.id };
  },

  takeBack(player, { id }) {
    const round = this.asGuesser(player);
    const clue = this.ownClue(player, id);
    if (clue.status !== 'open') refuse('That clue is already settled.');
    if (round.contact?.clueId === id) refuse('Someone is making contact on it.');
    round.feed.splice(round.feed.indexOf(clue), 1);
    this.changed();
  },

  /** Sends a clue again after a new letter cleared it. */
  sendAgain(player, { id }) {
    const round = this.asGuesser(player);
    const old = this.ownClue(player, id);
    if (old.status !== 'cleared') refuse('That clue is already settled.');
    this.refuseTooMany(player);
    round.feed.splice(round.feed.indexOf(old), 1);
    const clue = this.post({ kind: 'clue', by: player.id, text: old.text, voice: old.voice, status: 'open', word: null, tries: null });
    this.changed([{ type: 'clue', by: player.id, id: clue.id }]);
    return { id: clue.id };
  },

  contact(player, { id }) {
    const round = this.asGuesser(player);
    const clue = this.clue(id);
    const giver = this.players.get(clue.by);
    if (giver === player) refuse('That’s your own clue.');
    if (clue.status !== 'open') refuse('That clue is already settled.');
    if (round.contact) refuse('One contact at a time. Try again when this one ends.');
    if (!giver.online) refuse(`${giver.name} is away, and has to be here to type their word.`);

    const now = this.now();
    // A voice clue gets as long as it takes to play it once.
    const reading = Math.max(RULES.readTime, clue.voice ? clue.voice.seconds * 1000 + 500 : 0);
    const goAt = now + reading;
    const endsAt = goAt + this.seconds * 1000;
    round.contact = {
      n: ++round.contacts,
      clueId: id,
      starterId: player.id,
      goAt,
      endsAt,
      answers: new Map(), // player id -> the word they typed
      bounced: new Map(), // player id -> their word, if it was blocked under them
      tried: new Set(), //   everyone who typed anything at all
      nots: [], //           words blocked since this contact started
      paid: new Map(), //    which of those scored as ordinary blocks, and how much
      stop: this.later(endsAt + RULES.lagGrace - now, () => this.finishContact()),
    };
    this.changed([{ type: 'contact', id, by: player.id }]);
  },

  /** Any guesser's word for the clue being contacted, the clue-giver's included. */
  answer(player, { word, sure, buzzer }) {
    const round = this.asGuesser(player);
    const contact = round.contact ?? refuse('That countdown is over.');
    const clue = this.clue(contact.clueId);
    const isGiver = clue.by === player.id;
    if (contact.answers.has(player.id)) {
      if (buzzer) return {};
      if (isGiver) refuse('You’ve already locked in your word.');
    }
    if (normalise(word)) contact.tried.add(player.id);

    const settled = buzzer ? atTheBuzzer(word, this.prefix) : settle(word, sure, this.prefix);
    if (!settled.word) return settled;
    if (isGiver && contact.nots.some((not) => sameWord(not, settled.word))) {
      this.blockContact(settled.word); // the Wordmaster had already named it
      return {};
    }
    this.refuseUsed(settled.word);
    contact.answers.set(player.id, settled.word);
    contact.bounced.delete(player.id);
    this.changed([{ type: 'answer', by: player.id }]);
    return settled;
  },

  giveUp(player, { on = true }) {
    const round = this.asGuesser(player);
    if (on) round.giveUp.add(player.id);
    else round.giveUp.delete(player.id);
    this.checkGiveUp();
    this.changed(this.phase === 'over' ? [{ type: 'over' }] : []);
  },

  // Wordmaster

  /** "Not SNAKE": puts a word out of play for the round, whoever was thinking of it. */
  block(player, { word, sure, buzzer }) {
    const round = this.asWordmaster(player);
    const isKeyWord = (w) => sameWord(w, round.word);
    if (isKeyWord(normalise(word))) refuse(KEY_WORD_BLOCK);

    const settled = buzzer ? atTheBuzzer(word, this.prefix) : settle(word, sure, this.prefix);
    if (settled.confirm) {
      const { confirm } = settled;
      if (confirm.best && isKeyWord(confirm.best)) refuse(KEY_WORD_BLOCK);
      const options = [confirm.best, ...confirm.others].filter((w) => w && !isKeyWord(w));
      if (!options.length && !confirm.keep) refuse(startsWith(this.prefix));
      Object.assign(confirm, { best: options[0] ?? null, others: options.slice(1) });
      return settled;
    }
    if (!settled.word) return settled;
    if (isKeyWord(settled.word)) refuse(KEY_WORD_BLOCK);
    this.refuseUsed(settled.word);

    round.count.blocks++;
    this.scoreOf(player.id).blocks++;
    this.retire(settled.word, 'block');
    this.post({ kind: 'not', by: player.id, word: settled.word });
    const { contact } = round;
    if (contact) {
      contact.nots.push(settled.word);
      const clue = this.clue(contact.clueId);
      const answer = contact.answers.get(clue.by);
      if (answer && sameWord(answer, settled.word)) {
        this.blockContact(answer);
        return settled;
      }
      // Anyone else who typed it can try a different word while there's time.
      for (const [id, theirs] of contact.answers) {
        if (!sameWord(theirs, settled.word)) continue;
        contact.answers.delete(id);
        contact.bounced.set(id, theirs);
      }
    }
    const points = this.awardOtherBlock();
    if (contact) contact.paid.set(settled.word, points);
    this.changed([{ type: 'not', word: settled.word }]);
    return settled;
  },

  // Between rounds, and when someone wanders off

  next(player, { random = false }) {
    const { round } = this;
    if (this.phase === 'over') {
      const chosen = this.players.get(round.result.nextId);
      if (player.id !== chosen?.id) this.asHost(player);
      if (this.stopFinale) refuse('That was the last round.');
      this.requireEnoughPlayers();
      if (chosen && !chosen.gone && !random) this.beginPicking(chosen, 'won');
      else this.beginPicking(this.randomPlayer(chosen?.id ?? round.wordmasterId), 'random');
    } else if (this.phase === 'picking') {
      if (player.id !== round.wordmasterId) this.asHost(player);
      this.beginPicking(this.randomPlayer(round.wordmasterId), 'random', { again: true });
    } else {
      refuse('Finish this round first.');
    }
  },

  endRound(player) {
    const round = this.inPlay();
    if (player.id !== round.wordmasterId) this.asHost(player);
    this.endRound('ended');
    this.changed([{ type: 'over' }]);
  },

  /** Between rounds, anyone can vote to stop the match there. */
  voteToEnd(player, { on = true }) {
    if (this.phase !== 'over' && this.phase !== 'picking') refuse('You can vote to end the match between rounds.');
    if (on) this.match.endVotes.add(player.id);
    else this.match.endVotes.delete(player.id);
    this.changed(this.checkEndVotes() ? [{ type: 'final' }] : []);
  },

  playAgain(player) {
    this.asHost(player);
    if (this.phase !== 'final') refuse('Finish this match first.');
    this.phase = 'lobby';
    this.round = null;
    this.match = null;
    this.changed();
  },

  kick(player, { id }) {
    this.asHost(player);
    const target = this.players.get(id);
    if (!target || target.gone) return;
    if (target.id === player.id) refuse('Use “Leave game” to go yourself.');
    this.remove(target);
  },

  leave(player) {
    this.remove(player);
  },
};

/** Turns what someone typed into a word, or into a question to ask them first. */
function settle(raw, sure, prefix = '') {
  const typed = normalise(raw);
  if (!typed) refuse(String(raw ?? '').trim() ? 'Use letters from A to Z.' : 'Type a word first.');
  if (typed.length < 2) refuse('Use a word with at least two letters.');
  if (typed.length > MAX_WORD) refuse('That word is too long.');
  if (sure) {
    if (!typed.startsWith(prefix)) refuse(startsWith(prefix));
    return { word: typed };
  }
  const result = check(raw, prefix);
  if (result.wrongStart) refuse(startsWith(prefix));
  return result.word ? result : { confirm: result };
}

/**
 * Someone was still typing when time ran out. A finished word counts, and a typo
 * is taken as its best correction, since there's no time left to ask.
 */
function atTheBuzzer(raw, prefix) {
  const typed = normalise(raw);
  if (typed.length < 2 || typed.length > MAX_WORD) return {};
  const { word, best, keep, wrongStart } = check(raw, prefix);
  if (word) return { word };
  if (wrongStart || typed.length < 4) return {}; // barely started
  return { word: best ?? (keep ? typed : undefined) };
}

const KEY_WORD_BLOCK = 'That’s your key word, so you can’t block it.';
const startsWith = (prefix) => `It has to start with ${prefix}.`;

/** One line of ordinary text, no control characters, cut to length. */
function tidy(raw, limit) {
  const line = String(raw ?? '').replace(/[\p{Cc}\s\u202A-\u202E\u2066-\u2069]+/gu, ' ').trim();
  return [...line].slice(0, limit).join('').trim();
}
