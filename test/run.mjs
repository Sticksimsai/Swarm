// End-to-end check: real server, real Chrome, scripted model. Usage: node test/run.mjs
import http from 'node:http';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

import { page as fixturePage } from './fixtures.mjs';
const fixture = http.createServer((q, r) => r.setHeader('content-type', 'text/html').end(fixturePage(q.url))).listen(4010);
const paths = ['/', '/repo', '/docs', '/thread', '/app'];
const env = { ...process.env, PORT: '4000', SWARM_MOCK: '1', ALLOW_LOCAL: '1', MOCK_URLS: paths.map((x) => 'http://localhost:4010' + x).join(','), ADMIN_KEY: 'testkey', DATA_DIR: '/tmp/swarm-test-data', CHROME_PATH: process.env.CHROME_PATH || '/usr/bin/google-chrome' };
fs.rmSync(env.DATA_DIR, { recursive: true, force: true });
const server = spawn('node', ['server/index.js'], { env, stdio: 'inherit' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const base = 'http://localhost:4000';
let fail = 0;
const check = (name, ok, extra = '') => { console.log(ok ? 'PASS' : 'FAIL', name, extra); if (!ok) fail++; };

try {
  for (let i = 0; i < 40; i++) { try { if ((await fetch(base + '/healthz')).ok) break; } catch {} await sleep(500); }
  const state0 = await (await fetch(base + '/api/state')).json();
  check('state loads, test mode', state0.config.mode === 'test');
  check('3 browsers live', state0.slots.length === 3 && state0.slots.every((s) => s.live), JSON.stringify(state0.config.browserError));
  check('summon without key rejected', (await fetch(base + '/api/summon', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"target":"x"}' })).status === 401);
  const frame = await fetch(base + '/frame/0');
  check('browser frame is a JPEG', frame.ok && frame.headers.get('content-type') === 'image/jpeg');

  const browser = await chromium.launch({ executablePath: env.CHROME_PATH, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.fill('#target', 'http://localhost:4010/');
  await page.fill('#note', 'make it a honey-themed version');
  await page.fill('#key', 'testkey');
  await sleep(2500);
  await page.screenshot({ path: '/tmp/swarm-idle.png' });
  // record the session (events plus browser frames) for the standalone preview
  const rec = { state: await (await fetch(base + '/api/state')).json(), events: [], frames: [] };
  let t0 = 0;
  const stop = new AbortController();
  (async () => {
    const res = await fetch(base + '/api/stream', { signal: stop.signal });
    let buf = '';
    for await (const c of res.body) {
      buf += Buffer.from(c).toString();
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const m = /^event: (.*)\ndata: (.*)$/s.exec(buf.slice(0, i));
        buf = buf.slice(i + 2);
        if (m) rec.events.push([Date.now() - t0, m[1], JSON.parse(m[2])]);
      }
    }
  })().catch(() => {});
  const last = {};
  const grab = setInterval(async () => {
    for (const i of [0, 1, 2]) {
      const b = Buffer.from(await (await fetch(`${base}/frame/${i}`)).arrayBuffer()).toString('base64');
      if (b !== last[i]) { last[i] = b; rec.events.push([Date.now() - t0, 'frame', [i, rec.frames.push(b) - 1]]); }
    }
  }, 90);
  await sleep(300);
  t0 = Date.now();
  await page.click('#summon button');
  await sleep(6500);
  await page.screenshot({ path: '/tmp/swarm-running.png' });
  const onTarget = (s) => s.url.includes('4010') && s.title.includes('Honeypot') && s.boxes.length > 2;
  let mid;
  for (let i = 0; i < 25; i++) { mid = await (await fetch(base + '/api/state')).json(); if (mid.slots.some(onTarget)) break; await sleep(200); }
  check('task running with agents working', mid.tasks[0]?.status === 'running' && Object.values(mid.agents).some((a) => a.status === 'working'));
  check('a browser is on the target', mid.slots.some(onTarget), JSON.stringify(mid.slots.map((s) => s.url)));

  let done = null;
  for (let i = 0; i < 60 && !done; i++) { await sleep(1000); const s = await (await fetch(base + '/api/state')).json(); if (['done', 'failed'].includes(s.tasks[0].status)) done = s; }
  check('task finished', done?.tasks[0].status === 'done', done?.tasks[0].error || '');
  const t = await (await fetch(`${base}/api/tasks/${done.tasks[0].id}`)).json();
  check('dossier written', !!t.dossier);
  check('reader/forker skipped without repo', t.agents.reader.status === 'skipped' && t.agents.forker.status === 'skipped');
  check('brain grew', done.brainCount >= 2, String(done.brainCount));
  clearInterval(grab);
  stop.abort();
  rec.task = t;
  if (process.env.RECORD) fs.writeFileSync(process.env.RECORD, JSON.stringify(rec));
  check('telemetry counted', done.stats.pages >= 9 && done.stats.tokensIn > 0 && done.stats.tools >= 9, JSON.stringify(done.stats));
  check('model text streamed live', rec.events.filter((e) => e[1] === 'delta').length > 50);
  await page.click('.run');
  await sleep(800);
  await page.screenshot({ path: '/tmp/swarm-dossier.png' });
  await page.goto(base + '/#', { waitUntil: 'domcontentloaded' });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await sleep(800);
  await page.screenshot({ path: '/tmp/swarm-mobile.png' });
  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
} catch (e) {
  console.log('FAIL exception', e.message); fail++;
} finally {
  server.kill('SIGTERM'); fixture.close();
  await sleep(500);
  process.exit(fail ? 1 : 0);
}
