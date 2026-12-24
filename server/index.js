import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { db, bus, recentLog, taskSummary } from './store.js';
import { slots, startBrowsers, stopBrowsers, browserError } from './browsers.js';
import * as browsers from './browsers.js';
import { MODEL, live, mock } from './agent.js';
import { ROLES, agents, config, enqueue, startQueue, runsToday } from './orchestrator.js';
import { forkEnabled } from './github.js';
import { startListener, xListening, xReplyEnabled, xSearchEnabled, xHandle } from './x.js';

const PORT = Number(process.env.PORT || 3000);
const ADMIN_KEY = process.env.ADMIN_KEY || '';
const OPEN_SUMMON = process.env.OPEN_SUMMON === '1';
const here = path.dirname(fileURLToPath(import.meta.url));

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '20kb' }));
app.use(express.static(path.join(here, '..', 'public'), { maxAge: '5m' }));

app.get('/healthz', (_req, res) => res.json({ ok: true }));

function snapshot() {
  return {
    config: {
      mode: mock ? 'test' : live ? 'live' : 'no-key',
      model: MODEL,
      browsers: slots.length,
      browserError: browsers.browserError,
      xListening,
      xSearch: xSearchEnabled,
      xReply: xReplyEnabled,
      xHandle,
      forkEnabled,
      scout: config.scout,
      dailyCap: config.dailyCap,
      runsToday: runsToday(),
      summonNeedsKey: !OPEN_SUMMON,
      summonAvailable: OPEN_SUMMON || !!ADMIN_KEY,
    },
    roles: ROLES.map((r) => ({ id: r.id, name: r.name, job: r.job })),
    agents,
    slots: slots.map((s) => s.meta()),
    tasks: db.tasks.slice(-60).map(taskSummary),
    stats: db.stats,
    brainCount: db.brain.length,
    brainRecent: db.brain.slice(-6).reverse().map((b) => ({ title: b.title, at: b.at })),
    log: recentLog(),
  };
}

app.get('/api/state', (_req, res) => res.json(snapshot()));

app.get('/api/tasks/:id', (req, res) => {
  const t = db.tasks.find((x) => x.id === req.params.id);
  if (!t) return res.status(404).json({ error: 'Not found' });
  res.json({ ...taskSummary(t), note: t.note, context: t.context, repoLicence: t.repoLicence || null, findings: t.findings || {}, dossier: t.dossier || null });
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
  const { target, note } = req.body || {};
  if (typeof target !== 'string' || !target.trim()) return res.status(400).json({ error: 'Give the swarm a target: a link or a project name' });
  try {
    const task = enqueue({ source: 'manual', target, note: typeof note === 'string' ? note : '' });
    res.json({ ok: true, task: taskSummary(task) });
  } catch (e) {
    res.status(429).json({ error: e.message });
  }
});

// Server-sent events: every agent step, log line and task change.
app.get('/api/stream', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  const onEvent = (ev) => res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev.data)}\n\n`);
  bus.on('event', onEvent);
  const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
  req.on('close', () => {
    clearInterval(ping);
    bus.off('event', onEvent);
  });
});

// Live view of one browser as MJPEG: works in a plain <img>.
app.get('/stream/:index', (req, res) => {
  const slot = slots[Number(req.params.index)];
  if (!slot) return res.status(404).end();
  res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame', 'Cache-Control': 'no-store', Connection: 'close' });
  res.write('--frame\r\n');
  const send = (buf) => {
    if (res.writableLength > 1_500_000) return; // slow viewer: drop frames rather than queue them
    res.write(`Content-Type: image/jpeg\r\nContent-Length: ${buf.length}\r\n\r\n`);
    res.write(buf);
    res.write('\r\n--frame\r\n'); // closing the part now makes browsers show this frame at once
  };
  if (slot.frame) send(slot.frame);
  slot.on('frame', send);
  // keep idle panes fresh and the connection alive
  const tick = setInterval(() => slot.frame && send(slot.frame), 10_000);
  req.on('close', () => {
    clearInterval(tick);
    slot.off('frame', send);
  });
});

app.get('/frame/:index', (req, res) => {
  const slot = slots[Number(req.params.index)];
  if (!slot || !slot.frame) return res.status(404).end();
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' }).end(slot.frame);
});

await startBrowsers();
app.listen(PORT, () => {
  console.log(`[swarm] http://localhost:${PORT}  mode=${mock ? 'test' : live ? 'live' : 'no-key'} model=${MODEL}`);
  if (browserError) console.log('[swarm] browsers unavailable:', browserError);
  startListener((summon) => {
    try {
      enqueue(summon);
    } catch (e) {
      console.error('[x] summon dropped:', e.message);
    }
  });
  startQueue();
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    await stopBrowsers();
    process.exit(0);
  });
}
