// Sends final scores to the BoredSquad site, for the leaderboard. Players who logged in
// there arrive with a pass, a signed note only the site can read. Without BoredSquad
// next door, or with nobody logged in, this does nothing and the game plays the same.

import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const GAME = 'contact'; // its id in BoredSquad's games.js
const SITE = process.env.BOREDSQUAD_URL || 'http://localhost:8080';
const KEY_FILE = fileURLToPath(new URL('../../BoredSquad/data/game-key.txt', import.meta.url));
const TRIES = [0, 2000, 10_000, 60_000]; // ms to wait before each go

/** Proves to the site that scores come from here. The site makes the file the first time it runs. */
async function findKey() {
  return process.env.BOREDSQUAD_KEY || (await readFile(KEY_FILE, 'utf8').catch(() => '')).trim();
}

/** The site's address, for links in the game, or null if there's no site to link to. */
export async function findSite() {
  return (await findKey()) ? SITE : null;
}

/** @param {{ points: number, pass: string | null }[]} players everyone who finished, guests too */
export async function sendResults(players) {
  if (!players.some((p) => p.pass)) return;
  const body = JSON.stringify({ game: GAME, match: randomUUID(), players });
  let problem;
  for (const wait of TRIES) {
    await new Promise((resolve) => setTimeout(resolve, wait).unref());
    try {
      const response = await fetch(new URL('/api/results', SITE), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await findKey()}` },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return;
      problem = `it answered ${response.status}`;
      if (response.status < 500 && response.status !== 401) break; // asking again won't change its mind
    } catch (error) {
      problem = error.cause?.code ?? error.message;
    }
  }
  console.warn(`Couldn’t save the scores to BoredSquad at ${SITE}: ${problem}`);
}
