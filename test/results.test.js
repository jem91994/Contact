import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';

const posts = [];
const statuses = [];
const site = createServer(async (request, response) => {
  let body = '';
  for await (const part of request) body += part;
  posts.push({ url: request.url, key: request.headers.authorization, ...JSON.parse(body) });
  response.writeHead(statuses.shift() ?? 200).end();
}).listen(0);
await once(site, 'listening');
process.env.BOREDSQUAD_URL = `http://localhost:${site.address().port}`;
process.env.BOREDSQUAD_KEY = 'the-key';
const { findSite, sendResults } = await import('../server/results.js');
test.after(() => site.close());

test('scores go to the site once, with guests listed so that places are right', async () => {
  assert.equal(await findSite(), process.env.BOREDSQUAD_URL);
  const players = [{ points: 9, pass: null }, { points: 4, pass: 'sam' }];
  await sendResults(players);
  assert.equal(posts.length, 1);
  assert.deepEqual([posts[0].url, posts[0].key, posts[0].game, posts[0].players], ['/api/results', 'Bearer the-key', 'contact', players]);
});

test('nothing is sent when everyone is a guest', async () => {
  posts.length = 0;
  await sendResults([{ points: 9, pass: null }, { points: 4, pass: null }]);
  assert.equal(posts.length, 0);
});

test('a site that’s having trouble is asked again, about the same match', { timeout: 10_000 }, async () => {
  posts.length = 0;
  statuses.push(500);
  const keepAwake = setInterval(() => {}, 1000);
  await sendResults([{ points: 1, pass: 'sam' }, { points: 0, pass: null }]);
  clearInterval(keepAwake);
  assert.equal(posts.length, 2);
  assert.equal(posts[0].match, posts[1].match);
});
