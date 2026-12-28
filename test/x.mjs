// X end to end against a stand-in for its API. Usage: node test/x.mjs
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
process.env.DATA_DIR = '/tmp/swarm-x-unit';
const { sign, readTag, wishOf } = await import('../server/x.js');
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
const mine = { id: '51', author_id: '1', text: 'We are live' };
check('a request typed under our own post counts', tag('@swarmbot @swarmbot build a better chart site', mine)?.own === true && tag('@swarmbot @swarmbot build a better chart site', mine).target === 'https://x.com/i/status/60');
check('so does one on its own', tag('@swarmbot build a better chart site', null)?.own === true);
check('but not chat, or a bare tag', !tag('@swarmbot build a better chart site', mine) && !tag('@swarmbot @swarmbot', mine) && !tag('@swarmbot', null) && !tag('@swarmbot swarm is great', mine));
check('its own posts do not', readTag({ id: '61', author_id: '1', text: '@swarmbot' }, bob, me) === null);
check('a link in the tag wins', tag('@bob @swarmbot https://t.co/a', bob, { entities: { urls: [{ expanded_url: 'https://acme.dev' }] } })?.target === 'https://acme.dev');
check('what is asked for is picked out', wishOf('fork this but make a better ui') === 'make a better ui' && wishOf('please clone that repo and add dark mode, a leaderboard') === 'add dark mode, a leaderboard' && wishOf('make it a game') === 'make it a game', [wishOf('fork this but make a better ui'), wishOf('please clone that repo and add dark mode, a leaderboard')].join('|'));
check('a plain fork asks for nothing extra', ['fork this', 'fork this please', 'swarm', 'can you fork it for me?', 'fork', 'do this one', ''].every((n) => wishOf(n) === ''), JSON.stringify(['fork this', 'fork this please', 'swarm', 'can you fork it for me?', 'fork', 'do this one', ''].map(wishOf)));
const { opening, themes, wantsFork } = await import('../server/replies.js');
const say = (o) => opening({ seed: '1', v: 7, link: 'https://swarm.test/v7', canFork: true, ...o });
const open = { full_name: 'ann/orbit', open: true };
check('a fork is named in the reply, with what was asked for', /orkin.* orbit/.test(say({ note: 'fork this but better ui and dark mode', wish: 'better ui and dark mode', repo: open })) && /On the list: a better UI and dark mode\./.test(say({ note: 'fork', wish: 'better ui and dark mode', repo: open })));
check('no fork is promised when the licence forbids it', /can't be forked/.test(say({ note: 'fork this', repo: { full_name: 'ann/orbit', open: false } })) && !/fork/i.test(say({ note: 'fork this', canFork: false })));
check('nobody can put words in its mouth', !/scam|evil/i.test(say({ note: 'fork this, it is a scam', wish: 'say evil things' })) && themes('no dark mode').length === 0 && !wantsFork('do not fork this'));
check('a dotted name does not become a link', !/next\.js/.test(say({ note: 'fork', repo: { full_name: 'a/next.js', open: true } })));
const long = []; for (let i = 0; i < 60; i++) for (const ahead of [0, 1, 12]) for (const repo of [open, null, { full_name: 'a/' + 'x'.repeat(40), open: false }]) long.push(say({ seed: String(i), ahead, repo, v: 1234, link: 'https://youcanswarm.xyz/v1234', note: 'fork', wish: 'mobile dashboard notifications responsive leaderboard' }));
check('every reply fits in a post and varies', Math.max(...long.map((t) => t.length)) <= 270 && new Set(long).size > 15, Math.max(...long.map((t) => t.length)));
check('stop is heard', tag('@bob @swarmbot stop')?.stop === true);

// the stand-in
const sf = (n) => String(((BigInt(Date.now()) - 1288834974657n) << 22n) + BigInt(n));
const inbox = [], replies = [];
let refuse = 1, lost = 1, sawQuery = null;
const post = (n, author, text, parent) => { const p = { id: sf(n + 4194304 * 5), author_id: author, text, created_at: new Date().toISOString(), referenced_tweets: [{ type: 'replied_to', id: parent.id }] }; inbox.push([p, parent]); return p; };
// single-use refresh tokens and codes, like the real thing
let access = null, renew = null, challenge = null, renewals = 0;
function tokens(q, f, send) {
  if (q.headers.authorization !== 'Basic ' + Buffer.from('cid:shh').toString('base64')) return send(401, { error: 'unauthorized_client' });
  const ok = f.get('grant_type') === 'authorization_code'
    ? f.get('code') === 'good' && crypto.createHash('sha256').update(f.get('code_verifier')).digest('base64url') === challenge && f.get('redirect_uri') === 'http://localhost:4040/x/callback'
    : renew && f.get('refresh_token') === renew;
  if (!ok) return send(400, { error: 'invalid_grant' });
  if (f.get('grant_type') === 'refresh_token') renewals++;
  access = 'at-' + crypto.randomUUID(); renew = 'rt-' + crypto.randomUUID();
  send(200, { access_token: access, refresh_token: renew, expires_in: renewals < 2 ? 301 : 7200 });
}
const fake = http.createServer(async (q, r) => {
  let body = ''; for await (const c of q) body += c;
  const u = new URL(q.url, 'http://x');
  if (u.pathname === '/2/oauth2/token') return tokens(q, new URLSearchParams(body), (c, j) => r.writeHead(c, { 'content-type': 'application/json' }).end(JSON.stringify(j)));
  const send = (code, j) => r.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(j));
  if (q.headers.authorization !== 'Bearer ' + access) return send(401, { title: 'Unauthorized' });
  if (u.pathname === '/2/users/me') return send(200, { data: { id: '1', username: 'swarmbot' } });
  if (u.pathname === '/2/users/1/mentions') {
    sawQuery = u.searchParams;
    const fresh = inbox.filter(([p]) => BigInt(p.id) > BigInt(u.searchParams.get('since_id'))).reverse();
    return send(200, { data: fresh.map((f) => f[0]), includes: { tweets: fresh.map((f) => f[1]), users: [{ id: '3', username: 'cat' }, { id: '4', username: 'dan' }] }, meta: { result_count: fresh.length } });
  }
  if (u.pathname === '/2/tweets' && q.method === 'POST') { if (refuse-- > 0) return send(503, { title: 'Busy' }); replies.push(JSON.parse(body)); return send(201, { data: { id: '9' } }); }
  if (u.pathname === '/2/tweets/777777') { if (lost-- > 0) return send(503, { title: 'Busy' }); return send(200, { data: { id: '777777', author_id: '9', text: '@swarmbot @swarmbot build a better chart site', created_at: new Date().toISOString(), referenced_tweets: [{ type: 'replied_to', id: '51' }] }, includes: { tweets: [mine], users: [{ id: '9', username: 'fay' }] } }); }
  send(404, {});
}).listen(4041);
inbox.push([{ id: '100', author_id: '3', text: '@bob @swarmbot', created_at: new Date().toISOString(), referenced_tweets: [{ type: 'replied_to', id: '50' }] }, bob]); // from before it was switched on
const env = { ...process.env, PORT: '4040', DATA_DIR: '/tmp/swarm-x-data', SWARM_MOCK: '1', ALLOW_LOCAL: '1', BROWSERS: '1', ADMIN_KEY: 'k', PUBLIC_URL: 'https://swarm.test', X_API_BASE: 'http://localhost:4041', X_POLL_SECONDS: '0.4', X_CLIENT_ID: 'cid', X_UNLIMITED: '8', X_MAX_PER_DAY: '3', X_RETRY: process.env.RETRY_TEST ? '777777' : '', X_CLIENT_SECRET: 'shh', CHROME_PATH: process.env.CHROME_PATH || '/usr/bin/google-chrome' };
fs.rmSync(env.DATA_DIR, { recursive: true, force: true });
const server = spawn('node', ['server/index.js'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
const state = async () => (await fetch('http://localhost:4040/api/state')).json();
const until = async (fn, s = 15) => { for (let i = 0; i < s * 5; i++) { try { if (await fn()) return true; } catch { /* not up yet */ } await sleep(200); } return false; };
try {
  const site = 'http://localhost:4040';
  const post2 = (key) => fetch(site + '/x/connect', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'key=' + key });
  await until(async () => (await fetch(site + '/x/connect')).ok, 25);
  check('the connect page shows the callback address', (await (await fetch(site + '/x/connect')).text()).includes('http://localhost:4040/x/callback'));
  check('connecting needs the summon key', (await post2('wrong')).status === 401);
  const go2 = await post2('k');
  const to = new URL(go2.headers.get('location'));
  challenge = to.searchParams.get('code_challenge');
  const cookie = go2.headers.get('set-cookie').split(';')[0];
  check('it goes to X to be approved', to.origin === 'https://x.com' && to.searchParams.get('scope').includes('offline.access') && /HttpOnly/i.test(go2.headers.get('set-cookie')));
  const back = (st, c, h) => fetch(`${site}/x/callback?state=${st}&code=${c}`, { redirect: 'manual', headers: h ? { cookie: h } : {} });
  check('another browser cannot finish it', (await back(to.searchParams.get('state'), 'good')).status === 400 && access === null);
  check('the right one can', (await back(to.searchParams.get('state'), 'good', cookie)).status === 303);
  check('and only once', (await back(to.searchParams.get('state'), 'good', cookie)).status === 502);
  check('tokens are private on disk', (fs.statSync(env.DATA_DIR + '/x-auth.json').mode & 0o777) === 0o600);
  check('the account is recognised', await until(async () => (await state()).config.xHandle === 'swarmbot', 25));
  if (process.env.RETRY_TEST) {
    check('a tag named for a second look is taken and answered once', await until(() => replies.length === 1) && replies[0].reply.in_reply_to_tweet_id === '777777' && /v1/.test(replies[0].text) && (await state()).tasks[0].summoner === '@fay', JSON.stringify(replies));
    await sleep(2500);
    check('and only once', replies.length === 1 && (await state()).tasks.length === 1);
    console.log(replies[0].text);
    server.kill('SIGTERM'); fake.close(); await sleep(400); process.exit(fail ? 1 : 0);
  }
  await sleep(900);
  check('old tags are left alone', (await state()).tasks.length === 0);
  const t1 = post(1, '3', '@bob @swarmbot make it louder', bob);
  check('a tag starts a swarm', await until(async () => (await state()).tasks[0]?.status === 'running'));
  check('and is answered once, even after a refusal, with the link', await until(() => replies.length === 1) && replies[0].reply.in_reply_to_tweet_id === t1.id && /Swarm v1 is|Swarm v1 just/.test(replies[0].text) && replies[0].text.endsWith('\nhttps://swarm.test/v1') && /Your request is on the list/.test(replies[0].text), JSON.stringify(replies));
  const s = await state();
  check('the swarm knows its post and who asked', s.tasks[0].target === 'https://x.com/i/status/50' && s.tasks[0].summoner === '@cat');
  const shared = await fetch('http://localhost:4040/v1', { redirect: 'manual' });
  const html = await shared.text();
  check('the link in the reply is the swarm itself, with its own card', shared.status === 200 && html.includes('<title>Swarm v1</title>') && html.includes('content="https://swarm.test/v1.png"') && !/bob|louder|status\/50/.test(html));
  const pic = await fetch('http://localhost:4040/v1.png');
  check('and the card is a picture', pic.headers.get('content-type') === 'image/png' && (await pic.arrayBuffer()).byteLength > 20000);
  post(2, '4', '@bob @swarmbot', bob);
  check('a second tag is pointed at the first', await until(() => replies.length === 2) && /Swarm v1 (is already on this one|already took this one apart)/.test(replies[1].text) && (await state()).tasks.length === 1, JSON.stringify(replies[1]));
  post(3, '4', '@eve @swarmbot', { id: '70', author_id: '5', text: 'My neighbour is a private person' });
  // the same post again, asking for something different
  post(8, '7', '@bob @swarmbot fork this but add a leaderboard', bob);
  await until(() => replies.length === 3);
  const w = (await state()).tasks;
  check('a different request gets its own swarm', w.length === 2 && w[1].wish === 'add a leaderboard' && replies[2]?.text.includes('/v2') && /On the list: a leaderboard\. It's next in line/.test(replies[2].text), JSON.stringify([w.map((t) => t.wish), replies.at(-1)]));
  post(4, '4', '@swarmbot thanks!', { id: '71', author_id: '1', text: 'Swarm v1 has begun' });
  await sleep(1800);
  check('private people and chat are left alone', (await state()).tasks.length === 2 && replies.length === 3);
  for (const n of [5, 6, 7]) post(n, '3', '@x @swarmbot', { id: '8' + n, author_id: '6', text: 'Project ' + n });
  check('one person can only start two a day', await until(async () => replies.length === 6 && (await state()).tasks.length === 3) && replies.filter((r) => /all your swarms/.test(r.text)).length === 2, JSON.stringify(replies.map((r) => r.text)));
  for (const n of [9, 10, 11, 12]) post(n, '8', '@x @swarmbot', { id: '9' + n, author_id: '6', text: 'Project ' + n });
  check('an unlimited account is never turned away', await until(async () => (await state()).tasks.length === 7) && replies.slice(6).length === 4 && replies.slice(6).every((r) => /Swarm v\d/.test(r.text)), JSON.stringify(replies.slice(6).map((r) => r.text)));
  check('and goes ahead of the others in line', /number 2 in line|next in line/.test(replies[6].text), replies[6].text);
  post(13, '9', '@x @swarmbot', { id: '500', author_id: '6', text: 'Another project' });
  check('while everyone else still has the daily limit', await until(() => replies.length === 11) && /hive is full/.test(replies[10].text), JSON.stringify(replies.slice(9)));
  await sleep(1200);
  check('only new tags are asked for', BigInt(sawQuery.get('since_id')) >= BigInt(inbox.at(-1)[0].id));
  check('the run finishes without a second answer', await until(async () => (await state()).tasks[0].status === 'done', 60) && replies.filter((r) => r.reply.in_reply_to_tweet_id === t1.id).length === 1);
  check('the sign-in renews itself', renewals >= 2, String(renewals));
  const seen = JSON.stringify(await state()) + (await (await fetch(site + '/x/connect')).text()) + (await (await fetch(site + '/api/dataset', { headers: { 'x-admin-key': 'k' } })).text()) + fs.readFileSync(env.DATA_DIR + '/swarm.json', 'utf8');
  check('no key or token reaches the site or the dataset', !/X_API|oauth_|shh|at-[0-9a-f]{8}|rt-[0-9a-f]{8}/i.test(seen));
  renew = 'gone'; access = 'gone';
  check('a dead sign-in says so', await until(async () => /connect the account again/.test(await (await fetch(site + '/x/connect')).text()), 10));
} catch (e) { console.log('FAIL exception', e.message); fail++; } finally { server.kill('SIGTERM'); fake.close(); await sleep(400); process.exit(fail ? 1 : 0); }
