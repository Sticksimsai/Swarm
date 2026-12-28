// Several swarms at once: they stay apart, and trouble in one does not reach the others. Usage: node test/many.mjs
import http from 'node:http';
import fs from 'node:fs';
import { spawn, execSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { page as fixture } from './fixtures.mjs';
let fail = 0;
const check = (name, ok, extra = '') => { console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : extra); if (!ok) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const web = http.createServer((q, r) => {
  if (q.url === '/raw') return r.writeHead(200, { 'content-type': 'text/plain', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" }).end('# A raw file\n'.repeat(80));
  r.writeHead(200, { 'content-type': 'text/html' }).end(fixture(q.url));
}).listen(4061);
const at = 'http://localhost:4061';
const env = { ...process.env, PORT: '4060', DATA_DIR: '/tmp/swarm-many-data', SWARM_MOCK: '1', MOCK_DRY: '/tmp/swarm-dry', ALLOW_LOCAL: '1', BROWSERS: '3', LITE: '0', MEMORY_LIMIT_MB: '1600', BROWSER_LIMIT_MB: '700', ADMIN_KEY: 'k', MOCK_URLS: ['/', '/repo', '/raw'].map((p) => at + p).join(), CHROME_PATH: process.env.CHROME_PATH || '/usr/bin/google-chrome' };
fs.rmSync(env.DATA_DIR, { recursive: true, force: true });
const boot = () => { const s = spawn('node', ['server/index.js'], { env, stdio: ['ignore', 'ignore', 'pipe'] }); s.stderr.on('data', (d) => { err += d; }); return s; };
let err = '';
let server = boot();
const site = 'http://localhost:4060';
const json = async (p) => (await fetch(site + p)).json();
const state = () => json('/api/state');
const until = async (fn, s) => { for (let i = 0; i < s * 4; i++) { try { if (await fn()) return true; } catch { /* not up yet */ } await sleep(250); } return false; };
const summon = (n) => fetch(site + '/api/summon', { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-key': 'k' }, body: JSON.stringify({ target: `${at}/p${n}`, note: `make it number ${n}` }) });
let browser;
try {
  await until(async () => (await fetch(site + '/healthz')).ok, 40);
  for (const n of [1, 2, 3, 4]) await summon(n);
  let s;
  check('three fly at once and the fourth waits', await until(async () => { s = await state(); return s.tasks.filter((t) => t.status === 'running').length === 3 && s.tasks[3].status === 'queued'; }, 5), JSON.stringify(s?.tasks.map((t) => t.status)));
  check('each has a crew of its own', Object.keys(s.crews).length === 3 && s.tasks.slice(0, 3).every((t) => s.crews[t.id]));
  // watch one of them while three are up
  browser = await chromium.launch({ executablePath: env.CHROME_PATH, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(site + '/v2', { waitUntil: 'domcontentloaded' });
  const strays = [];
  let shown = 0;
  for (let i = 0; i < 40; i++) {
    const v = await page.evaluate(() => ({ live: view.live, id: view.id, wrong: view.slots.filter((x) => x.taskId && x.taskId !== view.id).length, foreign: Object.keys(view.pics).filter((k) => (S.slots[k] || {}).taskId && S.slots[k].taskId !== view.id && view.focus === Number(k) && view.slots[k].agentId).length, pic: !!document.getElementById('pic').getAttribute('src') })).catch(() => null);
    if (v && v.live) { shown += v.pic; if (v.wrong || v.foreign) strays.push(v); }
    if (i === 12) await page.screenshot({ path: '/tmp/many-live.png' });
    await sleep(250);
  }
  check('a swarm shows only its own browsers', strays.length === 0 && shown > 3, JSON.stringify([shown, strays[0]]));
  // take one browser down in the middle of it all
  const before = (await state()).slots.filter((x) => x.live).length;
  for (const line of execSync("ps -eo pid,args").toString().split('\n')) if (/--swarm-slot=1(?!\d)/.test(line) && !/ps -eo/.test(line)) try { process.kill(Number(line.trim().split(' ')[0]), 'SIGKILL'); } catch { /* gone */ }
  await sleep(400);
  const mid = (await state()).slots;
  check('one browser going down leaves the others up', before === 3 && !mid[1].live && mid[0].live && mid[2].live, JSON.stringify([before, mid.map((x) => x.live)]));
  check('and it comes back', await until(async () => (await state()).slots.every((x) => x.live), 12));
  check('all four land', await until(async () => { s = await state(); return s.tasks.every((t) => t.status === 'done'); }, 150), JSON.stringify(s.tasks.map((t) => [t.status, t.error])));
  check('nobody is left at work', Object.keys(s.crews).length === 0 && s.slots.every((x) => !x.taskId));
  const runs = await Promise.all(s.tasks.map((t) => json('/api/tasks/' + t.id)));
  check('every recording tells its own story', runs.every((r) => r.recording && ['scout', 'mapper', 'builder', 'scribe', 'learner'].every((id) => r.recording.events.some((e) => e[1] === 'agent' && e[2].id === id && e[2].status === 'done'))) && runs.every((r) => r.recording.events.filter((e) => e[1] === 'log' && /^Building|^Swarm summoned/.test(e[2].text)).length === 1), JSON.stringify(runs.map((r) => r.recording?.events.length)));
  check('and its own pages and pictures', runs.every((r) => r.pages > 3 && r.pages <= 9 && r.recording.events.some((e) => e[2].shot != null)), JSON.stringify(runs.map((r) => r.pages)));
  check('raw files open without getting stuck', runs.some((r) => r.recording.events.some((e) => e[1] === 'browser' && /\/raw$/.test(e[2].url) && e[2].shot != null)) && !/took too long/.test(JSON.stringify(runs)));
  // a restart in the middle: the swarm goes again rather than failing the person who was given the link
  await summon(5);
  await until(async () => (await state()).tasks[4]?.status === 'running', 5);
  await until(async () => ['scout', 'hunter', 'mapper'].every(((a) => (r) => a[r]?.status === 'done')((await state()).tasks[4].agents)), 60);
  await sleep(700);
  server.kill('SIGTERM');
  await sleep(3000);
  server = boot();
  await until(async () => (await fetch(site + '/healthz')).ok, 40);
  check('a restart starts it over', await until(async () => { s = await state(); return s.tasks[4].status === 'done'; }, 90) && s.tasks[4].seq === 4, JSON.stringify(s.tasks[4]?.status));
  const log5 = (await state()).log.filter((l) => l.taskId === s.tasks[4].id);
  check('and keeps the research it had finished', log5.some((l) => /with the work of [34] agents kept/.test(l.text)) && !log5.some((l) => ['scout', 'hunter', 'mapper'].includes(l.role) && l.kind === 'tool') && s.tasks[4].pages > 0, JSON.stringify(log5.map((l) => l.role + ' ' + l.text).slice(0, 6)));
  // out of credit halfway: it waits, then carries on with its research once there is credit again
  await summon(6);
  await until(async () => ['scout', 'hunter', 'mapper'].every(((a) => (r) => a[r]?.status === 'done')((await state()).tasks[5].agents)), 60);
  fs.writeFileSync('/tmp/swarm-dry', '');
  check('out of credit is a pause, not a failure', await until(async () => (await state()).tasks[5].status === 'queued', 40));
  await sleep(2500);
  check('and nothing starts meanwhile', (await state()).tasks[5].status === 'queued');
  fs.rmSync('/tmp/swarm-dry');
  check('it carries on by itself after a top-up', await until(async () => { s = await state(); return s.tasks[5].status === 'done'; }, 90) && s.log.filter((l) => l.taskId === s.tasks[5].id && l.role === 'scout' && l.kind === 'tool').length <= 4 && s.log.some((l) => l.taskId === s.tasks[5].id && /agents kept/.test(l.text)), JSON.stringify(s.tasks[5]?.status));
  check('no page errors', errors.length === 0, errors.join());
  check('nothing thrown in the server', !/queue\]|TypeError|ReferenceError/.test(err), err.slice(0, 400));
} catch (e) { console.log('FAIL exception', e.stack); fail++; } finally { if (browser) await browser.close(); server.kill('SIGTERM'); web.close(); await sleep(2500); }
console.log(fail ? `${fail} failed` : 'all passed');
process.exit(fail ? 1 : 0);
