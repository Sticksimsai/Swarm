// Persistent state (tasks, brain) plus the event bus the dashboard listens to.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

export const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
const FILE = path.join(DATA_DIR, 'swarm.json');

export const bus = new EventEmitter();
bus.setMaxListeners(0);

export const db = { tasks: [], brain: [], styles: [], meta: { xSinceId: null } };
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

// ---- run archive: the index stays small, each run's findings and recording live in their own files ----
const RUNS = path.join(DATA_DIR, 'runs');
export const runDir = (id) => path.join(RUNS, id);
export function archiveRun(task, recording = null) {
  fs.mkdirSync(runDir(task.id), { recursive: true });
  const detail = { findings: task.findings || {}, dossier: task.dossier || null, styles: task.styles || [], recording };
  fs.writeFileSync(path.join(runDir(task.id), 'run.json'), JSON.stringify(detail));
  delete task.findings;
  delete task.dossier;
  delete task.styles;
}
export function loadRun(id) {
  try {
    return JSON.parse(fs.readFileSync(path.join(runDir(id), 'run.json'), 'utf8'));
  } catch {
    return { findings: {}, dossier: null, styles: [], recording: null };
  }
}
// Pictures are the only thing that grows quickly: past the limit, the oldest runs lose theirs.
export function prunePictures(limitMb = Number(process.env.PICTURES_MB || 700)) {
  const list = [];
  let total = 0;
  for (const t of db.tasks) {
    let names = [];
    try { names = fs.readdirSync(runDir(t.id)).filter((n) => n.endsWith('.jpg')); } catch { continue; }
    let size = 0;
    for (const n of names) { try { size += fs.statSync(path.join(runDir(t.id), n)).size; } catch { /* gone */ } }
    total += size;
    list.push({ id: t.id, names, size });
  }
  for (const r of list) {
    if (total <= limitMb * 1e6) break;
    for (const n of r.names) fs.rmSync(path.join(runDir(r.id), n), { force: true });
    total -= r.size;
  }
}

// Bring data written by earlier versions up to date.
db.styles ||= [];
db.tasks.forEach((t, i) => { t.seq ??= i; });
db.meta.nextSeq ??= db.tasks.reduce((m, t) => Math.max(m, t.seq + 1), 0);
if (db.tasks.length === 1 && db.tasks[0].tokens == null && db.stats) {
  // only one run so far, so the running totals are its own
  Object.assign(db.tasks[0], { tokens: db.stats.tokensIn + db.stats.tokensOut, pages: db.stats.pages });
}
for (const t of db.tasks) {
  t.model ??= process.env.SWARM_MODEL || 'claude-sonnet-5-6';
  if (t.findings && t.status !== 'queued') { try { archiveRun(t); } catch (e) { console.error('[store] archive failed:', e.message); } }
}
for (const b of db.brain) {
  b.kind ??= b.tags.includes('dossier') ? 'dossier' : /prompt|blocked|reading/i.test(b.title) ? 'prompting' : /licen|source|repo|clone/i.test(b.title) ? 'code' : 'interface';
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
db.stats = { tokensIn: 0, tokensOut: 0, tokensCached: 0, tools: 0, pages: 0, requests: 0, ...(db.stats || {}) };
// Token use and model stay in the data file; the site never receives them.
export const publicStats = () => ({ pages: db.stats.pages, requests: db.stats.requests, tools: db.stats.tools });
let statsTimer = null;
export function bump(key, n = 1) {
  db.stats[key] += n;
  if (statsTimer) return;
  statsTimer = setTimeout(() => {
    statsTimer = null;
    emit('stats', publicStats());
    save();
  }, 300);
}

// ---- brain: everything the swarm has learned, searched by every later run ----
export const KINDS = ['style', 'interface', 'prompting', 'mechanics', 'code'];

// Styles are measured by the browser from the page itself, one record per site.
export function styleSave(taskId, style) {
  const i = db.styles.findIndex((s) => s.host === style.host);
  if (i >= 0) db.styles.splice(i, 1);
  db.styles.push({ ...style, taskId, at: Date.now() });
  if (db.styles.length > 1500) db.styles.shift();
  save();
  emit('styles', { count: db.styles.length });
}

// Advice earlier runs left for one role.
export function playbook(role, limit = 6) {
  return db.brain.filter((b) => b.kind === 'prompting' && (!b.role || b.role === role)).slice(-limit);
}

export function brainSave({ taskId = null, title, content, tags = [], kind = 'interface', role = null }) {
  const entry = {
    id: newId(4),
    taskId,
    kind,
    role,
    title: String(title || 'untitled').slice(0, 160),
    content: String(content || '').slice(0, 6000),
    tags: (Array.isArray(tags) ? tags : []).slice(0, 8).map((t) => String(t).toLowerCase().slice(0, 40)),
    at: Date.now(),
  };
  db.brain.push(entry);
  if (db.brain.length > 3000) db.brain.shift();
  save();
  emit('brain', { count: lessonCount(), title: entry.title, kind });
  return entry;
}

export const lessonCount = () => db.brain.filter((b) => b.kind !== 'dossier').length;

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
    seq: t.seq,
    pages: t.pages || 0,
    lessons: t.lessons || 0,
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
    agents: Object.fromEntries(Object.entries(t.agents || {}).map(([id, a]) => [id, { status: a.status, note: a.note }])),
  };
}
