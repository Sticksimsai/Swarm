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
  if (t.redo && t.status !== 'done') { // a rebuild was cut off: the finished run is still on disk
    t.status = 'done';
    for (const k of ['redo', 'findings', 'dossier', 'styles', 'draft']) delete t[k];
  }
  const cut = 'Interrupted by a restart';
  const dry = t.status === 'failed' && /credit balance/i.test(t.error || '');
  const again = t.status === 'failed' && (t.error === cut || /credit balance/i.test(t.error || '')) && Date.now() - t.finishedAt < 6 * 3600_000;
  if (t.status === 'running' || again) {
    // somebody was given the link, so it goes back in line and carries on, up to six times
    if (!dry) t.restarts = (t.restarts ?? (t.restarted ? 1 : 0)) + 1;
    // finished research is kept, so only the part that was cut off is done again
    const kept = {};
    if (dry && !t.findings) try { t.findings = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'runs', t.id, 'run.json'), 'utf8')).findings; } catch { /* nothing kept */ }
    for (const r of ['scout', 'hunter', 'mapper', 'reader']) if (((t.agents || {})[r] || {}).status === 'done' && (t.findings || {})[r]) kept[r] = t.findings[r];
    if (dry || t.restarts <= 6) Object.assign(t, { status: 'queued', error: null, agents: {}, findings: {}, startedAt: null, finishedAt: null, ...(Object.keys(kept).length ? { kept } : { pages: 0 }) });
    else if (t.status === 'running') Object.assign(t, { status: 'failed', error: 'Interrupted by a restart', finishedAt: Date.now() });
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

// Swarms taken off the site, by number: HIDDEN_SWARMS=2,7. Their files stay on the disk, so clearing the
// setting brings them back.
const HIDDEN = new Set((process.env.HIDDEN_SWARMS || '').split(/[^\d]+/).filter(Boolean).map(Number));
export const isShown = (t) => !!t && !HIDDEN.has(t.seq + 1);
const hiddenIds = new Set(db.tasks.filter((t) => !isShown(t)).map((t) => t.id));
export const idShown = (id) => !hiddenIds.has(id);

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
    if (recent.length > 900) recent.shift();
  }
  bus.emit('event', ev);
}
export const recentLog = () => recent.slice();

export function log(role, kind, text, taskId = null) {
  if (kind === 'error' && tidy(text) !== text) { console.error(`[${role}]`, text); text = tidy(text); }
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

// Raw text files open as plain black on white; there is no design there to learn from.
export const isDesigned = (s) => s.fonts.length > 0 && (s.background.length > 1 || s.text.length > 1 || !/^(monospace|times|serif|sans-serif)/i.test(s.fonts[0].v));
db.styles = db.styles.filter(isDesigned);

// Styles are measured by the browser from the page itself, one record per site.
export function styleSave(taskId, style) {
  const i = db.styles.findIndex((s) => s.host === style.host);
  if (i >= 0) db.styles.splice(i, 1);
  db.styles.push({ ...style, taskId, at: Date.now() });
  if (db.styles.length > 1500) db.styles.shift();
  save();
  emit('styles', { count: styleCount() });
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

// ---- the database: finds, the articles they came from and the build outs they fed, all linked ----
const STOP = new Set('the and for with that this from have has are was were not you your its their they them will can use used using into when which what where then than over only each more most one two also but any all out per how who does did been being via should would could must may might make makes made page pages site project swarm agent agents'.split(' '));
const words = (s) => (String(s).toLowerCase().match(/[a-z][a-z0-9]{2,}/g) || []).filter((w) => !STOP.has(w)).map((w) => w.replace(/(ing|ies|es|ed|s)$/, (m) => (w.length - m.length > 3 ? '' : m)));

// Similar items share uncommon words (TF-IDF, cosine). Returns pairs, each item's closest few.
export function similar(docs, perItem = 3, floor = 0.14) {
  const df = new Map();
  const bags = docs.map((d) => {
    const m = new Map();
    for (const w of words(d.title + ' ' + d.title + ' ' + d.text)) m.set(w, (m.get(w) || 0) + 1);
    for (const w of m.keys()) df.set(w, (df.get(w) || 0) + 1);
    return m;
  });
  const index = new Map();
  bags.forEach((m, i) => {
    let len = 0;
    for (const [w, n] of m) { const v = (1 + Math.log(n)) * Math.log(1 + docs.length / df.get(w)); m.set(w, v); len += v * v; }
    len = Math.sqrt(len) || 1;
    for (const [w, v] of m) {
      m.set(w, v / len);
      if (df.get(w) > 1 && df.get(w) < Math.max(8, docs.length * 0.4)) { if (!index.has(w)) index.set(w, []); index.get(w).push([i, v / len]); }
    }
  });
  const pairs = new Map();
  bags.forEach((m, i) => {
    const score = new Map();
    for (const [w, v] of m) for (const [j, u] of index.get(w) || []) if (j !== i) score.set(j, (score.get(j) || 0) + v * u);
    const best = [...score].filter((e) => e[1] >= floor).sort((a, b) => b[1] - a[1]).slice(0, perItem);
    for (const [j, v] of best) pairs.set([Math.min(i, j), Math.max(i, j)].join(), { a: docs[i].id, b: docs[j].id, score: Math.round(v * 100) / 100 });
  });
  return [...pairs.values()];
}

const plain = (md) => String(md || '').replace(/```[\s\S]*?```/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*`_>|]/g, '');
export function headline(md) {
  const m = /^#\s+(.{4,140})$/m.exec(plain(md));
  return m ? m[1].trim() : null;
}
export function excerpt(md, max = 260) {
  const body = plain(md).split('\n').filter((l) => l.trim() && !/^\s*#/.test(l)).map((l) => l.replace(/^\s*(?:[-*]|\d+\.)\s+/, '')).join(' ').replace(/\s+/g, ' ').trim();
  return body.length > max ? body.slice(0, max).replace(/\s\S*$/, '') + '…' : body;
}
// What the database shows of a finished run, kept in the index so nothing has to be reread.
export function describe(t, findings, dossier) {
  t.article = dossier ? { title: headline(dossier), text: excerpt(dossier) } : null;
  t.plan = findings && findings.builder && !/^Failed:/.test(findings.builder) ? { title: headline(findings.builder), text: excerpt(findings.builder) } : null;
}
for (const t of db.tasks) {
  if (t.article !== undefined || t.status === 'queued') continue;
  const run = loadRun(t.id);
  describe(t, run.findings, run.dossier);
}

let cache = { key: '', value: null };
export function database() {
  const lessons = db.brain.filter((b) => b.kind !== 'dossier' && idShown(b.taskId)).slice(-500);
  const styles = db.styles.filter((s) => idShown(s.taskId)).slice(-200);
  const runs = db.tasks.filter((t) => isShown(t) && (t.article || t.plan || t.build)).slice(-300);
  const key = [lessons.length, (lessons.at(-1) || {}).id, styles.length, (styles.at(-1) || {}).at, runs.length, (runs.at(-1) || {}).id, runs.filter((t) => t.article).length, runs.map((t) => (t.build ? t.build.at || 1 : 0)).join('.')].join();
  if (cache.key === key) return cache.value;
  const finds = [
    ...lessons.map((b) => ({ id: 'f-' + b.id, kind: b.kind, title: b.title, text: b.content, taskId: b.taskId, at: b.at })),
    ...styles.map((s) => ({ id: 's-' + crypto.createHash('sha256').update(s.host).digest('hex').slice(0, 8), kind: 'style', title: `How ${s.host} looks`, text: '', taskId: s.taskId, at: s.at, sheet: s })),
  ].sort((a, b) => b.at - a.at);
  const articles = runs.filter((t) => t.article).map((t) => ({ id: 'a-' + t.id, taskId: t.id, title: t.article.title, text: t.article.text, at: t.finishedAt })).reverse();
  const builds = runs.filter((t) => t.plan || t.build).map((t) => ({ id: 'b-' + t.id, taskId: t.id, title: (t.build && t.build.title) || (t.plan && t.plan.title), text: t.plan ? t.plan.text : '', live: !!t.build, fork: t.fork || null, at: t.finishedAt })).reverse();
  const links = [];
  const known = new Set([...finds, ...articles, ...builds].map((x) => x.id));
  const link = (a, b, why) => known.has(a) && known.has(b) && links.push({ a, b, why });
  for (const f of finds) link(f.id, 'a-' + f.taskId, 'from');
  for (const t of runs) {
    link('a-' + t.id, 'b-' + t.id, 'led to');
    for (const id of t.used || []) link('f-' + id, 'b-' + t.id, 'used in');
  }
  // styles match on their measured values; written finds and articles on their words
  const sheets = finds.filter((f) => f.sheet).map((f) => ({ id: f.id, title: '', text: [...f.sheet.fonts.map((x) => 'font' + x.v.replace(/[^a-z]/gi, '')), ...f.sheet.background.map((x) => 'c' + x.v.slice(1))].join(' ') }));
  for (const p of similar(sheets, 3, 0.2)) link(p.a, p.b, 'similar');
  for (const p of similar(finds.filter((f) => !f.sheet), 3)) link(p.a, p.b, 'similar');
  for (const p of similar(articles.map((a) => ({ ...a, title: a.title || '' })), 3)) link(p.a, p.b, 'similar');
  cache = { key, value: { finds, articles, builds, links } };
  return cache.value;
}

export const lessonCount = () => db.brain.filter((b) => b.kind !== 'dossier' && idShown(b.taskId)).length;
export const styleCount = () => db.styles.filter((s) => idShown(s.taskId)).length;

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

// Billing and service errors are for the log, not for visitors.
function tidy(s) {
  return /credit balance|request_id|anthropic|thinking.{0,3} block|invalid_request/i.test(s || '') ? 'It ran out of fuel partway through' : s;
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
    wish: t.wish || null,
    status: t.status,
    createdAt: t.createdAt,
    startedAt: t.startedAt || null,
    finishedAt: t.finishedAt || null,
    repo: t.repo || null,
    fork: t.fork || null,
    forkPath: t.forkPath || null,
    changes: t.codeBranch ? { branch: t.codeBranch, base: t.codeBase, files: t.codeFiles } : null,
    error: tidy(t.error) || null,
    build: t.build ? t.build.title : null,
    redo: !!t.redo,
    agents: Object.fromEntries(Object.entries(t.agents || {}).map(([id, a]) => [id, { status: a.status, note: tidy(a.note) }])),
  };
}
