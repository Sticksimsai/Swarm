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
  check('page names its script by contents', /app\.js\?v=[a-f0-9]{10}/.test(await (await fetch(base + '/')).text()) && /style\.css\?v=[a-f0-9]{10}/.test(await (await fetch(base + '/')).text()));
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
  await page.click('#summon button');
  await page.waitForSelector('#latest a');
  await sleep(1200);
  await page.screenshot({ path: '/tmp/map-running.png' });
  await page.click('#latest a');
  await sleep(5200);
  await page.screenshot({ path: '/tmp/inside-live.png' });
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
  check('telemetry counted', done.stats.pages >= 9 && done.stats.tools >= 9, JSON.stringify(done.stats));
  const everything = JSON.stringify([done, t]) + (await (await fetch(base + '/app.js')).text()) + (await (await fetch(base + '/')).text());
  check('no token use or model names reach the site', !/token(s|sIn|sOut)"|claude-|sonnet|haiku|opus/i.test(everything), (/.{30}(?:token(?:s|sIn|sOut)"|claude-|sonnet|haiku|opus).{20}/i.exec(everything) || [''])[0]);
  await sleep(700);
  const kept = JSON.parse(fs.readFileSync(env.DATA_DIR + '/swarm.json', 'utf8')).tasks[0];
  check('usage still kept privately', kept.tokens > 0 && kept.model === 'claude-sonnet-5-6' && kept.pages >= 9);
  const pics = t.recording.events.filter((e) => e[1] === 'browser' && e[2].shot != null);
  check('run recorded', pics.length >= 9 && t.recording.events.length > 40, `${pics.length} pictures, ${t.recording.events.length} events`);
  check('recorded picture served', (await fetch(`${base}/runs/${t.id}/${pics[0][2].shot}.jpg`)).headers.get('content-type') === 'image/jpeg');
  check('bad picture paths refused', (await fetch(`${base}/runs/..%2f..%2f/1.jpg`)).status === 404);
  const data = await (await fetch(base + '/api/database')).json();
  const ids = new Set([...data.finds, ...data.articles, ...data.builds].map((x) => x.id));
  check('database has finds, an article with a headline and a live build', data.finds.length >= 6 && data.articles[0].title === 'Scripted headline about fee splits' && data.builds[0].live === true);
  check('everything is linked, to things that exist', ['from', 'led to', 'used in', 'similar'].every((w) => data.links.some((l) => l.why === w)) && data.links.every((l) => ids.has(l.a) && ids.has(l.b)), JSON.stringify(data.links.map((l) => l.why)));
  const built = await fetch(`${base}/builds/${t.id}`);
  check('build out served in a sealed sandbox', built.ok && /sandbox allow-scripts; default-src 'none'/.test(built.headers.get('content-security-policy')) && (await built.text()).includes('bees'));
  const sheet = data.finds.find((f) => f.sheet).sheet;
  check('styles measured', sheet.background[0].v.startsWith('#') && sheet.fonts.length > 0);
  check('dataset needs the key', (await fetch(base + '/api/dataset')).status === 401);
  const lines = (await (await fetch(base + '/api/dataset', { headers: { 'x-admin-key': 'testkey' } })).text()).trim().split('\n').map(JSON.parse);
  check('dataset is one record per line', lines.length >= 6 && lines.every((l) => l.type));

  await page.click('#inside .bee');
  await sleep(1500);
  await page.screenshot({ path: '/tmp/map-one.png' });
  const front = await page.evaluate(() => document.getElementById('home').innerText);
  check('the front page names swarms without saying what they are', /Swarm v1/.test(front) && !/localhost|4010/.test(front));
  // hover the lit dot: it should open, play back, and close again when the pointer leaves
  const dot = await page.evaluate(() => { const q = seatOf(S.tasks[0]); const r = map.getBoundingClientRect(); return { x: q.x + r.left, y: q.y + r.top }; });
  await page.mouse.move(dot.x + 60, dot.y + 60);
  await page.mouse.move(dot.x, dot.y, { steps: 6 });
  await sleep(420);
  await page.screenshot({ path: '/tmp/dive.png' });
  await sleep(4200);
  await page.screenshot({ path: '/tmp/peek.png' });
  check('hover opens the swarm', await page.evaluate(() => view.state === 'peek' && !view.live && view.slots.some((x) => x.boxes.length > 0 || x.url)));
  await page.mouse.move(3, 940);
  await sleep(700);
  check('leaving closes it', await page.evaluate(() => view.state === 'closed' && document.getElementById('inside').hidden));
  await page.mouse.move(dot.x, dot.y, { steps: 6 });
  await sleep(500);
  await page.mouse.click(dot.x, dot.y);
  await sleep(6500);
  const before = await page.evaluate(() => S.roles.map((r) => [F.crew[r.id].x, F.crew[r.id].y]));
  await sleep(900);
  check('every bee keeps moving', await page.evaluate((b) => S.roles.every((r, i) => Math.hypot(F.crew[r.id].x - b[i][0], F.crew[r.id].y - b[i][1]) > 1), before));
  check('click steps inside', await page.evaluate(() => view.state === 'open' && location.hash.startsWith('#run-')));
  await page.screenshot({ path: '/tmp/inside-playback.png' });
  const shape = () => page.evaluate(() => { const p = pic.getBoundingClientRect(), d = desk.getBoundingClientRect(); return { ratio: p.width / p.height, natural: pic.naturalWidth / pic.naturalHeight, inside: p.left >= d.left && p.right <= d.right && p.top >= d.top && p.bottom <= d.bottom + 1 }; });
  const fits = [];
  for (const [width, height] of [[2223, 848], [1280, 1000], [1600, 950]]) { await page.setViewportSize({ width, height }); await sleep(700); if (width === 2223) await page.screenshot({ path: '/tmp/wide.png' }); fits.push(await shape()); }
  check('the whole page shows, undistorted, at any window shape', fits.every((f) => f.inside && Math.abs(f.ratio - f.natural) < 0.02), JSON.stringify(fits.map((f) => f.ratio.toFixed(3))));
  await page.setViewportSize({ width: 2223, height: 848 });
  const shut = await page.evaluate(() => rail.offsetWidth);
  await page.mouse.move(2200, 400);
  await sleep(700);
  await page.screenshot({ path: '/tmp/rail.png' });
  check('active work slides out on hover', shut < 90 && (await page.evaluate(() => rail.offsetWidth)) > 400);
  await page.mouse.move(700, 400);
  await sleep(500);
  check('and back in', (await page.evaluate(() => rail.offsetWidth)) < 90);
  await page.setViewportSize({ width: 1600, height: 950 });
  await sleep(400);
  await page.click('#vDossier');
  await sleep(700);
  await page.screenshot({ path: '/tmp/dossier.png' });
  await page.goto(base + '/#database');
  await sleep(700);
  await page.screenshot({ path: '/tmp/database.png' });
  await page.hover('#articles .item');
  await sleep(300);
  await page.screenshot({ path: '/tmp/database-hover.png' });
  check('hovering lights the linked cards', await page.evaluate(() => document.querySelectorAll('.item.near').length >= 2));
  await page.click('#builds .item');
  await sleep(1200);
  await page.screenshot({ path: '/tmp/build.png' });
  check('build opens in the reader with its links', await page.evaluate(() => !!document.querySelector('.live') && document.querySelectorAll('.wired a').length >= 1));
  await page.keyboard.press('Escape');
  await sleep(200);
  check('closing returns to the database', await page.evaluate(() => location.hash === '#database' && dossier.hidden));
  await page.goto(base + '/#');
  await page.setViewportSize({ width: 390, height: 844 });
  await sleep(1500);
  await page.screenshot({ path: '/tmp/mobile.png' });
  await page.click('#latest a');
  await sleep(5000);
  await page.screenshot({ path: '/tmp/mobile-inside.png' });
  check('no sideways scroll on a phone', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
} catch (e) {
  console.log('FAIL exception', e.message); fail++;
} finally {
  server.kill('SIGTERM'); fixture.close();
  await sleep(500);
  process.exit(fail ? 1 : 0);
}
