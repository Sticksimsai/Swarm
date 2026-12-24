/* Swarm dashboard: state from /api/state, kept live over /api/stream.
   Everything drawn here is real: the text is the agents' own output as it streams, the hooks
   sit on elements found in the page each browser has open, the counters are measured. */
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const REPLAY = window.SWARM_REPLAY || null; // recorded session, for the standalone preview
const STILL = matchMedia('(prefers-reduced-motion: reduce)').matches;
const S = { config: {}, roles: [], agents: {}, slots: [], tasks: [], stats: {}, brainCount: 0 };
const compact = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e5 ? Math.round(n / 1e3) + 'k' : Math.round(n).toLocaleString('en'));

// ---------- header ----------
function notice(text) {
  $('notice').textContent = text || '';
  $('notice').hidden = !text;
}
function renderTop() {
  const c = S.config;
  const f = $('flags');
  f.replaceChildren();
  const add = (on, text) => f.append(el('li', on ? 'on' : '', text));
  add(c.mode === 'live', c.mode === 'live' ? c.model : c.mode === 'test' ? 'test model' : 'no model key');
  add(c.xListening, c.xListening ? `listening on X${c.xHandle ? ' @' + c.xHandle : ''}` : 'X off');
  add(c.forkEnabled, c.forkEnabled ? 'forking on' : 'forking off');
  add(false, `${c.runsToday ?? 0} of ${c.dailyCap ?? 0} runs today`);
  $('key').disabled = !c.summonNeedsKey;
  $('summon').querySelector('button').disabled = !c.summonAvailable;
  if (REPLAY) { notice(REPLAY.note); ['target', 'note', 'key'].forEach((id) => { $(id).disabled = true; }); }
  else if (c.browserError) notice('Browsers are offline: ' + c.browserError);
  else if (c.mode === 'no-key') notice('Add ANTHROPIC_API_KEY to start the agents. Summons queue up until then.');
  else if (c.mode === 'test') notice('Test model: browsers and pipeline are real, the text and token counts are scripted.');
  else if (!c.summonAvailable) notice('Set ADMIN_KEY to summon from this page.');
}

// ---------- counters ----------
const COUNTERS = [
  ['tokens', () => (S.stats.tokensIn || 0) + (S.stats.tokensOut || 0)],
  ['pages read', () => S.stats.pages || 0],
  ['requests', () => S.stats.requests || 0],
  ['tool calls', () => S.stats.tools || 0],
  ['memories', () => S.brainCount || 0],
].map(([label, get]) => {
  const box = el('div');
  const dd = el('dd', null, '0');
  box.append(el('dt', null, label), dd);
  $('counters').append(box);
  return { get, dd, shown: 0 };
});
function tickCounters() {
  for (const c of COUNTERS) {
    const goal = c.get();
    if (c.shown === goal) continue;
    c.shown = STILL || Math.abs(goal - c.shown) < 1 ? goal : c.shown + (goal - c.shown) * 0.12;
    c.dd.textContent = compact(c.shown);
  }
}

// ---------- browsers ----------
function renderPanes() {
  if (document.querySelectorAll('.pane').length !== S.slots.length) {
    document.querySelectorAll('.pane').forEach((p) => p.remove());
    const left = Math.ceil(S.slots.length * 0.6);
    $('stage').classList.toggle('solo', S.slots.length === 1);
    S.slots.forEach((s, i) => {
      const pane = el('section', 'pane');
      pane.id = 'pane' + s.index;
      const bar = el('div', 'bar');
      bar.append(el('b'), el('span'));
      const view = el('div', 'view');
      if (s.live) {
        const img = el('img');
        img.alt = `Live view of browser ${s.index + 1}`;
        view.append(img);
      } else view.append(el('p', null, 'This browser is offline.'));
      pane.append(bar, view);
      if (i < left) $('wingL').append(pane);
      else $('wingR').insertBefore(pane, $('runs'));
    });
  }
  S.slots.forEach((s) => { updatePane(s); if (s.n) loadShot(s.index); });
}
// One picture in flight per browser; positions wait for the picture they were measured on.
const shots = {};
async function loadShot(index) {
  const q = (shots[index] ??= { busy: false, again: false, shown: 0, waiting: null, url: '' });
  if (REPLAY) return;
  if (q.busy) { q.again = true; return; }
  q.busy = true;
  try {
    const res = await fetch('/frame/' + index);
    if (res.ok) {
      const url = URL.createObjectURL(await res.blob());
      const img = document.querySelector(`#pane${index} img`);
      if (img) {
        const next = new Image();
        next.src = url;
        await next.decode();
        img.src = url;
        await img.decode().catch(() => {});
        if (q.url) URL.revokeObjectURL(q.url);
        q.url = url;
        checkTone();
      }
      q.shown = Number(res.headers.get('X-Frame'));
      settle(index);
    }
  } catch { /* the next picture will do */ }
  q.busy = false;
  if (q.again) { q.again = false; loadShot(index); }
}
function settle(index) {
  const q = shots[index];
  const s = S.slots.find((x) => x.index === index);
  if (q && s && q.waiting && q.shown >= q.waiting.n) { s.boxes = q.waiting.boxes; q.waiting = null; }
}
function updatePane(s) {
  const pane = $('pane' + s.index);
  if (!pane) return;
  pane.classList.toggle('busy', !!s.agent);
  pane.querySelector('b').textContent = s.agent || 'Idle';
  const u = pane.querySelector('.bar span');
  u.textContent = s.url ? short(s.url) : 'waiting for an agent';
  u.title = s.title || '';
}
// Bright pages are shown as negatives so the wall stays black.
const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
probe.canvas.width = 16;
probe.canvas.height = 10;
function checkTone() {
  document.querySelectorAll('.view img').forEach((img) => {
    if (!img.naturalWidth) return;
    try {
      probe.drawImage(img, 0, 0, 16, 10);
      const d = probe.getImageData(0, 0, 16, 10).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
      img.classList.toggle('neg', sum / (160 * 3) > 128);
    } catch { /* frame not ready */ }
  });
}
if (!REPLAY) setInterval(checkTone, 1000);

// ---------- minds ----------
const minds = {};
function renderMinds() {
  $('minds').replaceChildren();
  for (const r of S.roles) {
    const box = el('article', 'mind');
    const head = el('header');
    const status = el('span');
    head.append(el('h2', null, r.name), status);
    const job = el('p', 'job', r.job);
    const out = el('div', 'out');
    box.append(head, job, out);
    $('minds').append(box);
    minds[r.id] = { box, status, job, out, open: null, role: r };
    updateMind(r.id);
  }
}
function updateMind(id) {
  const m = minds[id];
  const a = S.agents[id];
  if (!m || !a) return;
  m.box.className = 'mind ' + a.status;
  m.status.textContent = a.status;
  m.job.textContent = a.tokens ? `${compact(a.tokens)} tokens, ${a.tools} ${a.tools === 1 ? 'tool' : 'tools'}` : m.role.job;
}
function put(id, kind, text) {
  const m = minds[id];
  if (!m) return null;
  const p = el('p', kind, text);
  m.out.append(p);
  while (m.out.children.length > 14) m.out.firstChild.remove();
  return p;
}
function addDelta({ id, text }) {
  const m = minds[id];
  if (!m) return;
  if (!m.open) m.open = put(id, 'think', '');
  m.open.textContent += text;
}
function addLog(l) {
  if (l.role === 'system') { $('nowEvent').textContent = l.text; return; }
  const m = minds[l.role];
  if (!m) return;
  if (l.kind === 'think' && m.open) { m.open.textContent = l.text; m.open = null; return; }
  m.open = null;
  put(l.role, l.kind, l.text);
}

// ---------- runs ----------
const short = (t) => t.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
function renderTasks() {
  const ol = $('tasks');
  ol.replaceChildren();
  const order = { running: 0, queued: 1 };
  const list = [...S.tasks].sort((a, b) => (order[a.status] ?? 2) - (order[b.status] ?? 2) || b.createdAt - a.createdAt);
  if (!list.length) ol.append(el('li', 'none', 'No runs yet. Paste a link above and press Summon.'));
  for (const t of list) {
    const li = el('li');
    const a = el('a', 'run ' + t.status);
    a.href = '#run-' + t.id;
    const done = Object.values(t.agents).filter((x) => x.status === 'done').length;
    const from = t.source === 'x' ? `X, ${t.summoner || 'unknown'}` : t.source === 'scout' ? 'picked by the swarm' : 'summoned here';
    a.append(el('span', null, short(t.target)), el('span', null, t.status), el('small', null, `${from}, ${done} of ${S.roles.length} agents finished${t.fork ? ', forked' : ''}`));
    li.append(a);
    ol.append(li);
  }
  const live = list.find((t) => t.status === 'running');
  $('nowTarget').textContent = live ? `Working on ${short(live.target)}` : 'Waiting for a summon';
}

// ---------- markdown (escaped first, then a small safe subset) ----------
function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
}
function md(src) {
  const out = [];
  let list = null;
  let para = [];
  let code = null;
  const flushPara = () => { if (para.length) { out.push('<p>' + inline(para.join(' ')) + '</p>'); para = []; } };
  const flushList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of String(src || '').split('\n')) {
    if (code) {
      if (/^```/.test(raw)) { out.push('<pre><code>' + esc(code.join('\n')) + '</code></pre>'); code = null; }
      else code.push(raw);
      continue;
    }
    const line = raw.trimEnd();
    if (/^```/.test(line)) { flushPara(); flushList(); code = []; continue; }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    const li = line.match(/^\s*([-*]|\d+\.)\s+(.*)$/);
    if (h) { flushPara(); flushList(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); }
    else if (li) {
      flushPara();
      const kind = /\d/.test(li[1]) ? 'ol' : 'ul';
      if (list !== kind) { flushList(); out.push(`<${kind}>`); list = kind; }
      out.push('<li>' + inline(li[2]) + '</li>');
    } else if (!line.trim()) { flushPara(); flushList(); }
    else { flushList(); para.push(line.trim()); }
  }
  if (code) out.push('<pre><code>' + esc(code.join('\n')) + '</code></pre>');
  flushPara();
  flushList();
  return out.join('\n');
}

// ---------- dossier ----------
let openId = null;
async function getTask(id) {
  if (REPLAY) { const t = REPLAY.task; if (t && t.id === id && S.tasks.some((x) => x.id === id && x.status === 'done')) return t; const live = S.tasks.find((x) => x.id === id); return live ? { ...live, findings: {} } : null; }
  const res = await fetch('/api/tasks/' + encodeURIComponent(id));
  return res.ok ? res.json() : null;
}
async function showDossier(id) {
  openId = id;
  $('dossier').hidden = false;
  const t = await getTask(id).catch(() => null);
  if (openId !== id) return;
  const meta = $('dMeta');
  const body = $('dBody');
  meta.replaceChildren();
  body.replaceChildren();
  if (!t) { $('dTitle').textContent = 'That run was not found'; return; }
  $('dTitle').textContent = short(t.target);
  const add = (text, href) => {
    const li = el('li');
    if (href) { const a = el('a', null, text); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; li.append(a); } else li.textContent = text;
    meta.append(li);
  };
  add(t.status);
  if (t.summoner) add('summoned by ' + t.summoner);
  if (t.repo) add(`${t.repo}${t.repoLicence ? ` (${t.repoLicence})` : ''}`, 'https://github.com/' + t.repo);
  if (t.fork) add('fork: ' + t.fork, 'https://github.com/' + t.fork);
  if (/^https?:\/\//.test(t.target)) add('open target', t.target);
  const doc = el('div', 'doc');
  if (t.dossier) doc.innerHTML = md(t.dossier);
  else doc.append(el('p', null, t.status === 'failed' ? 'This run failed: ' + (t.error || 'unknown error') : t.status === 'queued' ? 'Queued. The dossier appears here once the swarm has worked it.' : 'The swarm is on this now. The dossier appears here when the Scribe finishes.'));
  body.append(doc);
  const have = S.roles.filter((r) => t.findings[r.id] || (t.agents[r.id] && t.agents[r.id].note));
  if (have.length) body.append(el('h2', 'found', 'What each agent found'));
  for (const r of have) {
    const d = el('details');
    const sum = el('summary');
    sum.append(el('span', null, r.name), el('span', null, t.agents[r.id] ? t.agents[r.id].status : ''));
    const inner = el('div', 'doc');
    inner.innerHTML = md(t.findings[r.id] || t.agents[r.id].note);
    d.append(sum, inner);
    body.append(d);
  }
}
function route() {
  const m = location.hash.match(/^#run-([a-f0-9]+)$/);
  if (m) showDossier(m[1]);
  else { openId = null; $('dossier').hidden = true; }
}
addEventListener('hashchange', route);
addEventListener('keydown', (e) => { if (e.key === 'Escape' && openId) location.hash = ''; });

// ---------- summon ----------
try { $('key').value = localStorage.getItem('swarmKey') || ''; } catch { /* storage unavailable */ }
$('summon').addEventListener('submit', async (e) => {
  e.preventDefault();
  const key = $('key').value;
  try { localStorage.setItem('swarmKey', key); } catch { /* storage unavailable */ }
  try {
    const res = await fetch('/api/summon', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-key': key },
      body: JSON.stringify({ target: $('target').value, note: $('note').value }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return notice(j.error || 'The summon was not accepted. Try again.');
    $('target').value = '';
    $('note').value = '';
    renderTop();
  } catch {
    notice('Could not reach the server. Check it is running, then summon again.');
  }
});

// ---------- the swarm ----------
// Dots belong to agents. A working agent pulls most of them in, a finished one lets them go to
// the core. With nothing to do they fly in formation as the name.
const cv = $('swarm');
const g = cv.getContext('2d');
const N = innerWidth < 860 ? 1500 : 3400;
const P = { x: new Float32Array(N), y: new Float32Array(N), vx: new Float32Array(N), vy: new Float32Array(N), a: new Float32Array(N), z: new Float32Array(N), r: new Float32Array(N), group: new Int8Array(N), d: new Float32Array(N) };
let W = 0, H = 0, DPR = 1, area = { x: 0, y: 0, w: 1, h: 1 }, word = [], nodes = [];
const mouse = { x: -999, y: -999 };
addEventListener('pointermove', (e) => { const r = cv.getBoundingClientRect(); mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top; });

function layout() {
  const stage = $('stage').getBoundingClientRect();
  const sp = $('space').getBoundingClientRect();
  W = stage.width;
  H = stage.height;
  DPR = Math.min(2, devicePixelRatio || 1);
  cv.width = Math.round(W * DPR);
  cv.height = Math.round(H * DPR);
  area = { x: sp.left - stage.left, y: sp.top - stage.top, w: sp.width, h: sp.height };
  const cx = area.x + area.w / 2, cy = area.y + area.h / 2;
  const n = S.roles.length || 7;
  nodes = S.roles.map((r, i) => {
    const t = -Math.PI / 2 + (i / n) * Math.PI * 2;
    return { id: r.id, name: r.name, x: cx + Math.cos(t) * area.w * 0.36, y: cy + Math.sin(t) * area.h * 0.36, R: 14, goal: 14 };
  });
  nodes.push({ id: 'core', name: '', x: cx, y: cy, R: 30, goal: 30 });
  // sample the name into points
  const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const w = Math.max(1, Math.round(area.w * 0.9)), h = Math.max(1, Math.round(area.h));
  c.canvas.width = w;
  c.canvas.height = h;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.font = `800 100px Geist, sans-serif`;
  c.font = `800 ${Math.min(h * 0.6, (100 * w) / c.measureText('SWARM').width * 0.97)}px Geist, sans-serif`;
  c.fillText('SWARM', w / 2, h / 2);
  const px = c.getImageData(0, 0, w, h).data;
  word = [];
  for (let y = 0; y < h; y += 3) for (let x = 0; x < w; x += 3) if (px[(y * w + x) * 4 + 3] > 128) word.push([x + area.x + (area.w - w) / 2, y + area.y]);
  for (let i = word.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [word[i], word[j]] = [word[j], word[i]]; }
}
function scatter() {
  for (let i = 0; i < N; i++) {
    P.x[i] = Math.random() * W;
    P.y[i] = Math.random() * H;
    P.a[i] = Math.random() * Math.PI * 2;
    P.z[i] = Math.random() * 2 - 1;
    P.r[i] = Math.cbrt(Math.random());
  }
}
const WEIGHT = { working: 10, done: 1, waiting: 0.8, failed: 0.5, skipped: 0.25, idle: 0.6 };
let busy = false;
function regroup() {
  busy = S.tasks.some((t) => t.status === 'running');
  if (!nodes.length) return;
  const w = nodes.map((n) => (n.id === 'core' ? 5 : WEIGHT[(S.agents[n.id] || {}).status] || 0.5));
  const total = w.reduce((a, b) => a + b, 0);
  const unit = Math.min(area.w, area.h);
  nodes.forEach((n, i) => { n.goal = unit * (0.03 + 0.16 * Math.sqrt(w[i] / total)); });
  // move as few dots as possible, so only the changed clusters fly
  const want = w.map((x) => Math.floor((x / total) * N));
  const have = nodes.map(() => 0);
  const loose = [];
  for (let i = 0; i < N; i++) { const k = P.group[i]; if (k < want.length && have[k] < want[k]) have[k]++; else loose.push(i); }
  let k = 0;
  for (const i of loose) { while (k < want.length && have[k] >= want[k]) k++; if (k < want.length) { P.group[i] = k; have[k]++; } else P.group[i] = nodes.length - 1; }
}

// Hooks: the elements each busy browser has on screen, in canvas coordinates.
function hooks(stage) {
  const out = [];
  for (const s of S.slots) {
    if (!s.agentId || !s.boxes || !s.boxes.length) continue;
    const view = document.querySelector(`#pane${s.index} .view`);
    const node = nodes.find((n) => n.id === s.agentId);
    if (!view || !node) continue;
    const r = view.getBoundingClientRect();
    const k = Math.max(r.width / 1120, r.height / 700); // matches object-fit: cover, top left
    const ox = r.left - stage.left, oy = r.top - stage.top;
    const boxes = s.boxes
      .map((b) => ({ x: ox + b.x * 1120 * k, y: oy + b.y * 700 * k, w: b.w * 1120 * k, h: b.h * 700 * k, label: b.label, kind: b.kind }))
      .filter((b) => b.x + b.w < ox + r.width && b.y + b.h < oy + r.height);
    if (boxes.length) out.push({ node, boxes });
  }
  return out;
}

const bins = [[], [], []];
let lastT = 0;
function frame(now) {
  requestAnimationFrame(frame);
  if (STILL && now - lastT < 500) return;
  lastT = now;
  tickCounters();
  const t = now / 1000;
  g.setTransform(DPR, 0, 0, DPR, 0, 0);
  g.clearRect(0, 0, W, H);

  if (busy) {
    const stage = $('stage').getBoundingClientRect();
    const core = nodes[nodes.length - 1];
    g.lineWidth = 1;
    g.strokeStyle = 'rgba(255,255,255,.16)';
    g.beginPath();
    for (const n of nodes) if (n !== core) { g.moveTo(core.x, core.y); g.lineTo(n.x, n.y); }
    g.stroke();
    g.font = '500 11px "Geist Mono", monospace';
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    for (const { node, boxes } of hooks(stage)) {
      // brackets on everything seen
      g.strokeStyle = 'rgba(255,255,255,.75)';
      g.beginPath();
      for (const b of boxes) {
        const c = Math.min(5, b.h / 3);
        g.moveTo(b.x - 2, b.y - 2 + c); g.lineTo(b.x - 2, b.y - 2); g.lineTo(b.x - 2 + c, b.y - 2);
        g.moveTo(b.x + b.w + 2, b.y + b.h + 2 - c); g.lineTo(b.x + b.w + 2, b.y + b.h + 2); g.lineTo(b.x + b.w + 2 - c, b.y + b.h + 2);
      }
      g.stroke();
      // hold a few, and let go of one for another every so often
      const held = Math.min(7, boxes.length);
      for (let i = 0; i < held; i++) {
        const b = boxes[STILL ? i : (i + Math.floor(t / 1.4 + i * 0.37) * held) % boxes.length];
        const side = node.x > b.x ? b.x + b.w + 2 : b.x - 2;
        const by = b.y + b.h / 2;
        const jx = side + (node.x - side) * 0.35;
        const jy = by + (node.y - by) * 0.08;
        const far = W < 860; // stacked layout: the lines would cross everything in between
        g.strokeStyle = 'rgba(255,255,255,.5)';
        if (!far) { g.beginPath(); g.moveTo(side, by); g.lineTo(jx, jy); g.lineTo(node.x, node.y); g.stroke(); }
        g.fillStyle = '#fff';
        if (i < 3 && b.label) {
          const text = b.label.length > 18 ? b.label.slice(0, 17) + '…' : b.label;
          const tw = g.measureText(text).width + 8;
          g.fillRect(b.x - 2, b.y - 2, tw, 15);
          g.fillStyle = '#000';
          g.fillText(text, b.x + 2, b.y + 6);
          g.fillStyle = '#fff';
        }
        // data being carried back
        if (!STILL && !far) for (let j = 0; j < 5; j++) {
          const q = (t * 0.55 + j / 5 + i * 0.13) % 1;
          const [px, py] = q < 0.35 ? [side + (jx - side) * (q / 0.35), by + (jy - by) * (q / 0.35)] : [jx + (node.x - jx) * ((q - 0.35) / 0.65), jy + (node.y - jy) * ((q - 0.35) / 0.65)];
          g.fillRect(px - 1.25, py - 1.25, 2.5, 2.5);
        }
      }
    }
  }

  // the dots
  for (const b of bins) b.length = 0;
  for (const n of nodes) n.R += (n.goal - n.R) * 0.05;
  for (let i = 0; i < N; i++) {
    let tx, ty, depth = 0.6, pull = 0.02;
    if (busy) {
      const n = nodes[P.group[i]];
      if (!n) continue;
      const on = (S.agents[n.id] || {}).status === 'working';
      const spin = t * (on ? 1.5 : 0.35) + P.a[i];
      const ring = Math.sqrt(1 - P.z[i] * P.z[i]);
      const rad = n.R * (0.72 + 0.28 * P.r[i]) * (on ? 1 + 0.16 * Math.sin(t * 5 + P.a[i] * 3 + P.z[i] * 6) : 1);
      const tilt = 0.45;
      const zx = Math.sin(spin) * ring;
      tx = n.x + Math.cos(spin) * ring * rad;
      ty = n.y + (P.z[i] * Math.cos(tilt) - zx * Math.sin(tilt)) * rad;
      depth = (zx + 1) / 2;
      pull = 0.035;
    } else if (word.length) {
      const q = word[i % word.length];
      tx = q[0] + Math.sin(t * 0.9 + P.a[i] * 4) * 1.6;
      ty = q[1] + Math.cos(t * 0.8 + P.a[i] * 5) * 1.6;
      if (i % 14 === 0) { // strays circling the formation
        const s = t * (0.1 + P.r[i] * 0.16) + P.a[i];
        tx = area.x + area.w / 2 + Math.cos(s) * area.w * (0.3 + 0.2 * P.r[i]);
        ty = area.y + area.h / 2 + Math.sin(s * 1.3) * area.h * (0.3 + 0.18 * P.r[i]);
      }
      depth = 0.35 + 0.65 * P.r[i];
    } else continue;
    if (STILL) { P.x[i] = tx; P.y[i] = ty; } else {
      P.vx[i] = (P.vx[i] + (tx - P.x[i]) * pull) * 0.8;
      P.vy[i] = (P.vy[i] + (ty - P.y[i]) * pull) * 0.8;
      const mx = P.x[i] - mouse.x, my = P.y[i] - mouse.y, m2 = mx * mx + my * my;
      if (m2 < 4900) { const f = (1 - m2 / 4900) * 2.6 / (Math.sqrt(m2) + 0.1); P.vx[i] += mx * f; P.vy[i] += my * f; }
      P.x[i] += P.vx[i];
      P.y[i] += P.vy[i];
    }
    bins[depth < 0.34 ? 0 : depth < 0.7 ? 1 : 2].push(i);
  }
  ['rgba(255,255,255,.3)', 'rgba(255,255,255,.65)', '#fff'].forEach((c, k) => {
    const size = [1, 1.3, 1.8][k];
    g.fillStyle = c;
    for (const i of bins[k]) g.fillRect(P.x[i], P.y[i], size, size);
  });

  if (busy) {
    g.font = '500 12px "Geist Mono", monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const n of nodes) {
      if (!n.name) continue;
      const on = (S.agents[n.id] || {}).status === 'working';
      const y = Math.min(area.y + area.h - 8, n.y + n.R * 1.2 + 14);
      const w = g.measureText(n.name).width + 12;
      g.fillStyle = on ? '#fff' : '#000';
      g.fillRect(n.x - w / 2, y - 9, w, 18);
      g.fillStyle = on ? '#000' : '#a8a8a8';
      g.fillText(n.name, n.x, y);
    }
  }
}

// ---------- live ----------
const ON = {
  log: addLog,
  delta: addDelta,
  agent(a) { S.agents[a.id] = a; updateMind(a.id); regroup(); },
  task(t) {
    const i = S.tasks.findIndex((x) => x.id === t.id);
    if (i >= 0) S.tasks[i] = t; else S.tasks.push(t);
    const day = new Date().toISOString().slice(0, 10);
    S.config.runsToday = Math.max(S.config.runsToday || 0, S.tasks.filter((x) => x.startedAt && new Date(x.startedAt).toISOString().slice(0, 10) === day).length);
    renderTasks();
    regroup();
    if (openId === t.id && (t.status === 'done' || t.status === 'failed')) showDossier(t.id);
  },
  browser(s) { const i = S.slots.findIndex((x) => x.index === s.index); if (i < 0) return;
    if (!REPLAY && s.boxes.length) {
      const q = (shots[s.index] ??= { busy: false, again: false, shown: 0, waiting: null, url: '' });
      q.waiting = { n: s.n, boxes: s.boxes };
      s.boxes = [];
      S.slots[i] = s;
      settle(s.index);
    } else S.slots[i] = s;
    updatePane(s);
  },
  shot(x) { loadShot(x.index); },
  brain(b) { S.brainCount = b.count; },
  stats(s) { S.stats = s; },
};

let booted = false;
async function load(data) {
  Object.assign(S, data || (await (await fetch('/api/state')).json()));
  renderTop();
  renderPanes();
  renderMinds();
  renderTasks();
  S.log.forEach(addLog);
  if (!booted) {
    booted = true;
    await Promise.race([document.fonts.load('800 100px Geist'), new Promise((r) => setTimeout(r, 1500))]).catch(() => {});
    layout();
    scatter();
    new ResizeObserver(() => { layout(); regroup(); }).observe($('stage'));
    requestAnimationFrame(frame);
  } else layout();
  regroup();
}
function connect() {
  const es = new EventSource('/api/stream');
  for (const [name, fn] of Object.entries(ON)) es.addEventListener(name, (e) => fn(JSON.parse(e.data)));
  let down = false;
  es.onerror = () => { down = true; };
  es.onopen = () => { if (down) { down = false; load().catch(() => {}); } };
}
async function replay() {
  for (;;) {
    await load(structuredClone(REPLAY.state));
    const start = performance.now();
    for (const [at, type, data] of REPLAY.events) {
      const wait = at - (performance.now() - start);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (type === 'frame') { const img = document.querySelector(`#pane${data[0]} img`); if (img) { img.src = `f/${data[1]}.jpg`; img.classList.toggle('neg', !!data[2]); } } else ON[type](structuredClone(data));
    }
    await new Promise((r) => setTimeout(r, 9000));
    while (openId) await new Promise((r) => setTimeout(r, 1000));
  }
}

(REPLAY ? Promise.resolve(replay()) && Promise.resolve() : load().then(connect)).then(route).catch(() => notice('Could not load the swarm. Check the server is running, then reload.'));
