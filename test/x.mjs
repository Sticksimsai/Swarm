// X end to end against a stand-in for its API. Usage: node test/x.mjs
import http from 'node:http';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
process.env.DATA_DIR = '/tmp/swarm-x-unit';
const { sign, readTag } = await import('../server/x.js');
let fail = 0;
const check = (name, ok, extra = '') => { console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : extra); if (!ok) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// X's own published worked example of a signature
const h = sign('POST', 'https://api.twitter.com/1.1/statuses/update.json', { include_entities: 'true', status: 'Hello Ladies + Gentlemen, a signed OAuth request!' },
  { key: 'xvz1evFS4wEEPTGEFPHBog', secret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw', token: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb', tokenSecret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE' },
  { oauth_nonce: 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg', oauth_timestamp: '1318622958' });
check('signature matches the published example', h.includes(`oauth_signature="${encodeURIComponent('hCtSmYh+iHYCEqBWrE7C7hYmtUk=')}"`), h);

const me = { id: '1', username: 'swarmbot' };
const bob = { id: '50', author_id: '2', text: 'We just launched Acme' };
const tag = (text, parent = bob, more = {}) => readTag({ id: '60', author_id: '3', text, ...more }, parent, me);
check('a bare tag under a post counts', tag('@bob @swarmbot')?.target === 'https://x.com/i/status/50');
check('a twist is kept', tag('@bob @swarmbot swarm, make it a game')?.note === 'make it a game', JSON.stringify(tag('@bob @swarmbot swarm, make it a game')));
check('chat below our reply does not', tag('@swarmbot cool!', { id: '51', author_id: '1', text: 'Swarm v1 has begun' }) === null);
check('chat below a summon does not', tag('@ann @swarmbot what is this', { id: '52', author_id: '4', text: '@bob @swarmbot' }) === null);
check('a fresh tag further down does', !!tag('@ann hey @swarmbot look', { id: '52', author_id: '4', text: '@bob @swarmbot' }));
check('its own posts do not', readTag({ id: '61', author_id: '1', text: '@swarmbot' }, bob, me) === null);
check('a link in the tag wins', tag('@bob @swarmbot https://t.co/a', bob, { entities: { urls: [{ expanded_url: 'https://acme.dev' }] } })?.target === 'https://acme.dev');
check('stop is heard', tag('@bob @swarmbot stop')?.stop === true);

// the stand-in
const sf = (n) => String(((BigInt(Date.now()) - 1288834974657n) << 22n) + BigInt(n));
const inbox = [], replies = [];
let refuse = 1, sawQuery = null;
const post = (n, author, text, parent) => { const p = { id: sf(n + 4194304 * 5), author_id: author, text, created_at: new Date().toISOString(), referenced_tweets: [{ type: 'replied_to', id: parent.id }] }; inbox.push([p, parent]); return p; };
const fake = http.createServer(async (q, r) => {
  let body = ''; for await (const c of q) body += c;
  const u = new URL(q.url, 'http://x');
  const send = (code, j) => r.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(j));
  if (!/^OAuth .*oauth_signature="/.test(q.headers.authorization || '')) return send(401, { title: 'Unauthorized' });
  if (u.pathname === '/2/users/me') return send(200, { data: { id: '1', username: 'swarmbot' } });
  if (u.pathname === '/2/users/1/mentions') {
    sawQuery = u.searchParams;
    const fresh = inbox.filter(([p]) => BigInt(p.id) > BigInt(u.searchParams.get('since_id'))).reverse();
    return send(200, { data: fresh.map((f) => f[0]), includes: { tweets: fresh.map((f) => f[1]), users: [{ id: '3', username: 'cat' }, { id: '4', username: 'dan' }] }, meta: { result_count: fresh.length } });
  }
  if (u.pathname === '/2/tweets' && q.method === 'POST') { if (refuse-- > 0) return send(503, { title: 'Busy' }); replies.push(JSON.parse(body)); return send(201, { data: { id: '9' } }); }
  send(404, {});
}).listen(4041);
inbox.push([{ id: '100', author_id: '3', text: '@bob @swarmbot', created_at: new Date().toISOString(), referenced_tweets: [{ type: 'replied_to', id: '50' }] }, bob]); // from before it was switched on
const env = { ...process.env, PORT: '4040', DATA_DIR: '/tmp/swarm-x-data', SWARM_MOCK: '1', ALLOW_LOCAL: '1', BROWSERS: '1', ADMIN_KEY: 'k', PUBLIC_URL: 'https://swarm.test', X_API_BASE: 'http://localhost:4041', X_POLL_SECONDS: '0.4', X_API_KEY: 'a', X_API_SECRET: 'b', X_ACCESS_TOKEN: 'c', X_ACCESS_SECRET: 'd', CHROME_PATH: process.env.CHROME_PATH || '/usr/bin/google-chrome' };
fs.rmSync(env.DATA_DIR, { recursive: true, force: true });
const server = spawn('node', ['server/index.js'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
const state = async () => (await fetch('http://localhost:4040/api/state')).json();
const until = async (fn, s = 15) => { for (let i = 0; i < s * 5; i++) { try { if (await fn()) return true; } catch { /* not up yet */ } await sleep(200); } return false; };
try {
  check('the account is recognised', await until(async () => (await state()).config.xHandle === 'swarmbot', 25));
  await sleep(900);
  check('old tags are left alone', (await state()).tasks.length === 0);
  const t1 = post(1, '3', '@bob @swarmbot make it louder', bob);
  check('a tag starts a swarm', await until(async () => (await state()).tasks[0]?.status === 'running'));
  check('and is answered once, even after a refusal, with the link', await until(() => replies.length === 1) && replies[0].reply.in_reply_to_tweet_id === t1.id && replies[0].text === 'Swarm v1 has begun. Watch it live: https://swarm.test/v1', JSON.stringify(replies));
  const s = await state();
  check('the swarm knows its post and who asked', s.tasks[0].target === 'https://x.com/i/status/50' && s.tasks[0].summoner === '@cat');
  const go = await fetch('http://localhost:4040/v1', { redirect: 'manual' });
  check('the short link opens that swarm', go.status === 302 && go.headers.get('location') === `/#run-${s.tasks[0].id}`);
  post(2, '4', '@bob @swarmbot', bob);
  check('a second tag is pointed at the first', await until(() => replies.length === 2) && /Swarm v1 (is already on this|has already been here)/.test(replies[1].text) && (await state()).tasks.length === 1, JSON.stringify(replies[1]));
  post(3, '4', '@eve @swarmbot', { id: '70', author_id: '5', text: 'My neighbour is a private person' });
  post(4, '4', '@swarmbot thanks!', { id: '71', author_id: '1', text: 'Swarm v1 has begun' });
  await sleep(1800);
  check('private people and chat are left alone', (await state()).tasks.length === 1 && replies.length === 2);
  for (const n of [5, 6, 7]) post(n, '3', '@x @swarmbot', { id: '8' + n, author_id: '6', text: 'Project ' + n });
  check('one person can only start two a day', await until(() => replies.length === 5) && (await state()).tasks.length === 2 && replies.filter((r) => /all your swarms/.test(r.text)).length === 2, JSON.stringify(replies.map((r) => r.text)));
  await sleep(1200);
  check('only new tags are asked for', BigInt(sawQuery.get('since_id')) >= BigInt(inbox.at(-1)[0].id));
  check('the run finishes without a second answer', await until(async () => (await state()).tasks[0].status === 'done', 60) && replies.filter((r) => r.reply.in_reply_to_tweet_id === t1.id).length === 1);
  check('no key reaches the site', !/X_API|oauth/i.test(JSON.stringify(await state())));
} catch (e) { console.log('FAIL exception', e.message); fail++; } finally { server.kill('SIGTERM'); fake.close(); await sleep(400); process.exit(fail ? 1 : 0); }
