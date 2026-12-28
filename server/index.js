import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { db, bus, recentLog, taskSummary, loadRun, runDir, lessonCount, styleCount, isShown, idShown, publicStats, database, KINDS } from './store.js';
import { slots, startBrowsers, stopBrowsers, browserError } from './browsers.js';
import * as browsers from './browsers.js';
import { MODEL, live, mock } from './agent.js';
import { ROLES, publicCrews, config, enqueue, rebuild, summonFromX, startQueue, runsToday } from './orchestrator.js';
import { readBuild, dress, HEADERS } from './build.js';
import { card } from './card.js';
import { forkEnabled, whoForks } from './github.js';
import { startListener, xSearchEnabled, xState, xClientReady, xConnected, beginConnect, finishConnect } from './x.js';

const PORT = Number(process.env.PORT || 3000);
const ADMIN_KEY = process.env.ADMIN_KEY || '';
const OPEN_SUMMON = process.env.OPEN_SUMMON === '1';
const here = path.dirname(fileURLToPath(import.meta.url));

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '20kb' }));
// The page names its script and styles by their contents, so a browser can never pair a new page
// with an old cached script.
const PUBLIC = path.join(here, '..', 'public');
const stamp = (file) => `/${file}?v=${crypto.createHash('sha256').update(fs.readFileSync(path.join(PUBLIC, file))).digest('hex').slice(0, 10)}`;
const page = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8').replace('href="/style.css"', `href="${stamp('style.css')}"`).replace('src="/app.js"', `src="${stamp('app.js')}"`);
const SITE = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
// What a shared link shows. It names the swarm but never says what it is looking into.
function send(res, { title = 'Swarm', text = 'Drop a link, release the swarm. AI agents read it, find the code and build their own version while you watch.', url = '/', image = '/card.png' } = {}) {
  const tags = [['property', 'og:site_name', 'Swarm'], ['property', 'og:type', 'website'], ['property', 'og:title', title], ['property', 'og:description', text], ['property', 'og:url', SITE + url], ['property', 'og:image', SITE + image], ['property', 'og:image:width', '1200'], ['property', 'og:image:height', '630'], ['property', 'og:image:alt', `${title}, in white dots on black with pixel bees`], ['name', 'description', text], ['name', 'twitter:card', 'summary_large_image'], ['name', 'twitter:title', title], ['name', 'twitter:description', text], ['name', 'twitter:image', SITE + image]];
  const head = `<title>${title}</title>\n<link rel="canonical" href="${SITE + url}">\n${tags.map(([k, n, v]) => `<meta ${k}="${n}" content="${v}">`).join('\n')}`;
  res.set('Cache-Control', 'no-cache').type('html').send(page.replace('<title>Swarm</title><!--share-->', () => head));
}
app.get(['/', '/index.html'], (_req, res) => send(res));
app.get('/database', (_req, res) => send(res, { title: 'Swarm database', url: '/database' }));
app.get('/summon', (_req, res) => { res.set('X-Robots-Tag', 'noindex'); send(res); });
app.get(/^\/find\/([a-f0-9]+)$/, (req, res) => send(res, { title: 'Swarm database', url: req.path }));
const swarmBy = (n) => db.tasks.find((t) => t.seq + 1 === Number(n) && isShown(t));
app.get(/^\/v(\d{1,6})(?:\/(article|build))?$/, (req, res) => {
  const t = swarmBy(req.params[0]);
  if (!t) return res.redirect(302, '/');
  const v = t.seq + 1, part = req.params[1];
  send(res, {
    title: `Swarm v${v}` + (part === 'build' ? ', the build out' : part === 'article' ? ', the article' : ''),
    text: t.status === 'done' ? 'This swarm has landed. Watch what it did, read what it found and try what it built.' : 'Watch the agents work: every page they open, what they read and what they build.',
    url: `/v${v}${part ? '/' + part : ''}`,
    image: `/v${v}.png`,
  });
});
const picture = (res, n) => res.set('Cache-Control', 'public, max-age=86400').type('png').send(card(n));
app.get('/card.png', (_req, res) => picture(res, 0));
app.get(/^\/v(\d{1,6})\.png$/, (req, res) => (swarmBy(req.params[0]) ? picture(res, Number(req.params[0])) : res.status(404).end()));

app.use(express.static(PUBLIC, { maxAge: 0, setHeaders: (res, file) => { if (file.endsWith('.woff2')) res.set({ 'Cache-Control': 'public, max-age=31536000', 'Access-Control-Allow-Origin': '*' }); } }));

// Sign the swarm's own X account in, once. Needs the summon key.
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const xBack = (req) => `${req.get('x-forwarded-proto') === 'https' || !/^(localhost|127\.)/.test(req.get('host') || '') ? 'https' : 'http'}://${req.get('host')}/x/callback`;
function xPage(req, res, note = '', code = 200) {
  const on = xConnected() && xState.handle;
  res.status(code).set({ 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' }).type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect X</title><link rel="icon" href="/icon.png"><style>
body{margin:0;background:#000;color:#fff;font:17px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh}main{width:min(560px,100% - 40px);padding:40px 0}h1{font-size:34px;letter-spacing:-.02em;margin:0 0 8px}p{color:#c9c9c9;margin:0 0 18px}b{color:#fff}code{display:block;border:1px solid #5a5a5a;padding:12px 14px;font:14px ui-monospace,monospace;overflow-wrap:anywhere;color:#fff;margin:6px 0 20px;user-select:all}label{display:block;margin-bottom:6px}input{width:100%;box-sizing:border-box;background:#000;color:#fff;border:1px solid #8a8a8a;padding:13px 14px;font:inherit}button{margin-top:14px;width:100%;background:#fff;color:#000;border:0;padding:14px;font:600 17px system-ui;cursor:pointer}:focus-visible{outline:3px solid #fff;outline-offset:3px}.note{border-left:4px solid #fff;padding:4px 0 4px 14px;color:#fff}a{color:#fff}</style><main>
<h1>${on ? `Connected as @${esc(xState.handle)}` : 'Connect X'}</h1>${note ? `<p class="note">${esc(note)}</p>` : ''}${xState.problem ? `<p class="note">${esc(xState.problem)}</p>` : ''}
${!xClientReady ? '<p>Add <b>X_CLIENT_ID</b> and <b>X_CLIENT_SECRET</b> to this service in Render first, then come back here.</p><p>Callback URL to paste into the X console:</p>' : `<p>${on ? 'Tag it under any post and a swarm starts. To use a different account, connect again.' : 'Log in to X as the account people will tag, then press the button. X will ask you to approve it.'}</p><p>This must be in the X app's callback URLs, exactly:</p>`}
<code>${esc(xBack(req))}</code>
${xClientReady ? `<form method="post" action="/x/connect"><label for="k">Summon key</label><input id="k" name="key" type="password" autocomplete="current-password" required><button>${on ? 'Connect again' : 'Connect X account'}</button></form>` : ''}<p style="margin-top:22px"><a href="/">Back to Swarm</a></p></main></html>`);
}
app.get('/x/connect', (req, res) => xPage(req, res));
app.post('/x/connect', express.urlencoded({ extended: false, limit: '2kb' }), (req, res) => {
  if (!xClientReady) return xPage(req, res);
  if (!keyOk(req.body && req.body.key)) return xPage(req, res, 'That is not the summon key.', 401);
  const { state, url } = beginConnect(xBack(req));
  // the same browser has to come back, so nobody can be tricked into connecting someone else's account
  res.cookie('xstate', state, { httpOnly: true, sameSite: 'lax', secure: xBack(req).startsWith('https'), maxAge: 600_000, path: '/x' });
  res.redirect(303, url);
});
app.get('/x/callback', async (req, res) => {
  const mine = /(?:^|;\s*)xstate=([\w-]+)/.exec(req.get('cookie') || '');
  res.clearCookie('xstate', { path: '/x' });
  if (req.query.error) return xPage(req, res, 'X did not connect the account. Press the button to try again.', 400);
  if (!mine || typeof req.query.code !== 'string' || req.query.state !== mine[1]) return xPage(req, res, 'That sign-in did not start here. Press the button to try again.', 400);
  try {
    await finishConnect(mine[1], req.query.code);
    res.redirect(303, '/x/connect');
  } catch (e) {
    console.error('[x] connect:', e.message);
    xPage(req, res, e.message, 502);
  }
});

app.get('/healthz', (_req, res) => res.json({ ok: true }));

function snapshot() {
  return {
    now: Date.now(),
    config: {
      mode: mock ? 'test' : live ? 'live' : 'no-key',
      browsers: slots.length,
      browserError: browsers.browserError,
      xSearch: xSearchEnabled,
      xHandle: xState.handle,
      forkEnabled,
      scout: config.scout,
      dailyCap: config.dailyCap,
      runsToday: runsToday(),
      summonNeedsKey: !OPEN_SUMMON,
      summonAvailable: OPEN_SUMMON || !!ADMIN_KEY,
    },
    roles: ROLES.map((r) => ({ id: r.id, name: r.name, job: r.job })),
    crews: publicCrews(),
    slots: slots.map((s) => s.meta()),
    tasks: db.tasks.filter(isShown).map(taskSummary),
    stats: publicStats(),
    brainCount: lessonCount(),
    styleCount: styleCount(),
    log: recentLog().filter((l) => idShown(l.taskId)),
  };
}

let state = { at: 0, text: '' }; // a crowd arriving together shares one copy
app.get('/api/state', (_req, res) => {
  if (Date.now() - state.at > 250) state = { at: Date.now(), text: JSON.stringify(snapshot()) };
  res.type('json').send(state.text);
});

app.get('/api/tasks/:id', (req, res) => {
  const t = db.tasks.find((x) => x.id === req.params.id && isShown(x));
  if (!t) return res.status(404).json({ error: 'Not found' });
  const detail = t.findings ? { findings: t.findings, dossier: t.dossier || null, styles: t.styles || [], recording: null } : loadRun(t.id);
  for (const e of (detail.recording && detail.recording.events) || []) if (e[1] === 'agent') { delete e[2].tokens; delete e[2].context; }
  res.json({ ...taskSummary(t), note: t.note, context: t.context, repoLicence: t.repoLicence || null, ...detail });
});

// Pictures from a run's recording.
app.get('/runs/:id/:shot.jpg', (req, res) => {
  if (!/^[a-f0-9]+$/.test(req.params.id) || !idShown(req.params.id) || !/^\d+$/.test(req.params.shot)) return res.status(404).end();
  res.sendFile(`${req.params.shot}.jpg`, { root: path.resolve(runDir(req.params.id)), maxAge: '1y', immutable: true }, (e) => e && !res.headersSent && res.status(404).end());
});

const lesson = (b) => ({ id: b.id, kind: b.kind, role: b.role || null, title: b.title, content: b.content, tags: b.tags, taskId: b.taskId, at: b.at });

app.get('/api/database', (_req, res) => res.json({ kinds: KINDS, ...database() }));

// Build outs are pages a model wrote, so each is served sealed: its own origin, no network.
app.get('/builds/:id', (req, res) => {
  if (!/^[a-f0-9]+$/.test(req.params.id) || !idShown(req.params.id)) return res.status(404).end();
  res.set({
    ...HEADERS,
    'X-Robots-Tag': 'noindex',
    'Cache-Control': 'no-cache',
  });
  try { res.type('html').send(dress(readBuild(req.params.id))); } catch { res.status(404).type('text').send('No build here'); }
});

// The whole database, one JSON record per line.
app.get('/api/dataset', (req, res) => {
  if (!keyOk(req.get('x-admin-key'))) return res.status(401).json({ error: 'The dataset needs the summon key' });
  res.set('Content-Type', 'application/x-ndjson');
  for (const s of db.styles) res.write(JSON.stringify({ type: 'style', source: 'measured in the browser', ...s }) + '\n');
  for (const b of db.brain) res.write(JSON.stringify({ type: b.kind === 'dossier' ? 'dossier' : 'lesson', source: 'written by the model', model: (db.tasks.find((t) => t.id === b.taskId) || {}).model || null, ...lesson(b) }) + '\n');
  res.end();
});

function keyOk(given) {
  if (!ADMIN_KEY || typeof given !== 'string') return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(ADMIN_KEY).digest();
  return crypto.timingSafeEqual(a, b);
}

app.post('/api/summon', (req, res) => {
  if (!OPEN_SUMMON && !keyOk(req.get('x-admin-key'))) {
    return res.status(ADMIN_KEY ? 401 : 403).json({ error: ADMIN_KEY ? 'Wrong summon key' : 'Manual summons are off until ADMIN_KEY is set' });
  }
  const { target, note, model } = req.body || {};
  if (typeof target !== 'string' || !target.trim()) return res.status(400).json({ error: 'Give the swarm a target: a link or a project name' });
  try {
    const task = enqueue({ source: 'manual', target, model, note: typeof note === 'string' ? note : '' });
    res.json({ ok: true, task: taskSummary(task) });
  } catch (e) {
    res.status(429).json({ error: e.message });
  }
});

// Make a finished swarm's build out again from what it already found.
app.post('/api/tasks/:id/rebuild', (req, res) => {
  if (!OPEN_SUMMON && !keyOk(req.get('x-admin-key'))) return res.status(401).json({ error: 'Enter your summon key on the home page first' });
  try {
    res.json({ ok: true, task: taskSummary(rebuild(req.params.id)) });
  } catch (e) {
    res.status(409).json({ error: e.message });
  }
});

// Server-sent events: every agent step, log line and task change.
app.get('/api/stream', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  // written out once, however many people are watching
  const onEvent = (ev) => res.write((ev.wire ??= `event: ${ev.type}\ndata: ${JSON.stringify(ev.data)}\n\n`));
  bus.on('event', onEvent);
  const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
  req.on('close', () => {
    clearInterval(ping);
    bus.off('event', onEvent);
  });
});

// The latest picture from one browser. The event stream says when there is a new one.
app.get('/frame/:index', (req, res) => {
  const slot = slots[Number(req.params.index)];
  if (!slot || !slot.frame) return res.status(404).end();
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'X-Frame': String(slot.n) }).end(slot.frame);
});

await startBrowsers();
app.listen(PORT, () => {
  console.log(`[swarm] http://localhost:${PORT}  mode=${mock ? 'test' : live ? 'live' : 'no-key'} model=${MODEL}`);
  if (browserError) console.log('[swarm] browsers unavailable:', browserError);
  startListener(summonFromX);
  startQueue();
  whoForks();
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    await stopBrowsers();
    process.exit(0);
  });
}
