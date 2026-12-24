// Persistent state (tasks, brain) plus the event bus the dashboard listens to.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

export const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
const FILE = path.join(DATA_DIR, 'swarm.json');

export const bus = new EventEmitter();
bus.setMaxListeners(0);

export const db = { tasks: [], brain: [], meta: { xSinceId: null } };
try {
  Object.assign(db, JSON.parse(fs.readFileSync(FILE, 'utf8')));
} catch {
  /* first run */
}
for (const t of db.tasks) {
  if (t.status === 'running') {
    t.status = 'failed';
    t.error = 'Interrupted by a restart';
    t.finishedAt = Date.now();
  }
}

let timer = null;
export function save() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db));
      fs.renameSync(tmp, FILE);
    } catch (e) {
      console.error('[store] save failed:', e.message);
    }
  }, 400);
}

export const newId = (bytes = 5) => crypto.randomBytes(bytes).toString('hex');

const recent = [];
export function emit(type, data) {
  const ev = { type, data, at: Date.now() };
  if (type === 'log') {
    recent.push(data);
    if (recent.length > 300) recent.shift();
  }
  bus.emit('event', ev);
}
export const recentLog = () => recent.slice();

export function log(role, kind, text, taskId = null) {
  emit('log', { at: Date.now(), role, kind, text: String(text).slice(0, 600), taskId });
}

// ---- telemetry: real counters, kept across restarts ----
db.stats = { tokensIn: 0, tokensOut: 0, tools: 0, pages: 0, requests: 0, ...(db.stats || {}) };
let statsTimer = null;
export function bump(key, n = 1) {
  db.stats[key] += n;
  if (statsTimer) return;
  statsTimer = setTimeout(() => {
    statsTimer = null;
    emit('stats', db.stats);
    save();
  }, 300);
}

// ---- brain: everything the swarm has learned, searched by every later run ----
export function brainSave({ taskId = null, title, content, tags = [] }) {
  const entry = {
    id: newId(4),
    taskId,
    title: String(title || 'untitled').slice(0, 160),
    content: String(content || '').slice(0, 6000),
    tags: (Array.isArray(tags) ? tags : []).slice(0, 8).map((t) => String(t).toLowerCase().slice(0, 40)),
    at: Date.now(),
  };
  db.brain.push(entry);
  if (db.brain.length > 5000) db.brain.shift();
  save();
  emit('brain', { count: db.brain.length, title: entry.title });
  return entry;
}

export function brainSearch(query, limit = 5) {
  const terms = String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2);
  if (!terms.length) return [];
  const scored = [];
  for (const e of db.brain) {
    const title = e.title.toLowerCase();
    const tags = e.tags.join(' ');
    const body = e.content.toLowerCase();
    let score = 0;
    for (const t of terms) {
      if (title.includes(t)) score += 5;
      if (tags.includes(t)) score += 3;
      if (body.includes(t)) score += 1;
    }
    if (score) scored.push({ score, e });
  }
  scored.sort((a, b) => b.score - a.score || b.e.at - a.e.at);
  return scored.slice(0, limit).map((s) => s.e);
}

export function taskSummary(t) {
  return {
    id: t.id,
    source: t.source,
    target: t.target,
    summoner: t.summoner || null,
    status: t.status,
    createdAt: t.createdAt,
    startedAt: t.startedAt || null,
    finishedAt: t.finishedAt || null,
    repo: t.repo || null,
    fork: t.fork || null,
    error: t.error || null,
    agents: t.agents || {},
  };
}
