/* Swarm. The home page is a map: the name, set in dots, one dot per run. Going into a dot opens
   that run, live if it is working now, played back from its recording if it has finished. */
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const STILL = matchMedia('(prefers-reduced-motion: reduce)').matches;
const TOUCH = matchMedia('(hover: none)').matches;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const compact = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'k' : Math.round(n).toLocaleString('en'));
const short = (t) => t.replace(/^https?:\/\/(www\.)?/, '').replace(/\?.*$/, '').replace(/\/$/, '');
const modelName = (m) => { const p = String(m || '').replace(/^claude-/, '').match(/^([a-z]+)-(.+)$/); return p ? p[1][0].toUpperCase() + p[1].slice(1) + ' ' + p[2].replace(/-/g, '.') : m || 'unknown model'; };
const S = { config: {}, roles: [], agents: {}, slots: [], tasks: [], stats: {}, brainCount: 0, styleCount: 0, log: [] };
const name = (t) => (/^https?:\/\/(x|twitter)\.com\/([^/]+)\/status/.exec(t.target) || [])[2] ? '@' + /com\/([^/]+)/.exec(t.target)[1] + ' on X' : short(t.target);
const say = (t) => `${name(t)}, ${t.status === 'queued' ? 'queued' : compact(t.tokens) + ' tokens'}, ${modelName(t.model)}`;

// ---------- shapes: which model a swarm ran on ----------
const shapeOf = (m) => (/opus|fable/.test(m) ? 'ring' : /haiku/.test(m) ? 'square' : 'disc');
const SHAPE_SVG = {
  disc: '<circle cx="5.5" cy="5.5" r="5" fill="#fff"/>',
  ring: '<circle cx="5.5" cy="5.5" r="4.4" fill="none" stroke="#fff" stroke-width="2"/>',
  square: '<rect x="1" y="1" width="9" height="9" fill="#fff"/>',
};

// ---------- header ----------
function notice(text) {
  $('notice').textContent = text || '';
  $('notice').hidden = !text;
}
function renderTop() {
  const c = S.config;
  const sel = $('model');
  if (sel.options.length !== c.models.length) {
    sel.replaceChildren(...c.models.map((m) => { const o = el('option', '', modelName(m)); o.value = m; return o; }));
    sel.value = c.model;
    $('shapes').replaceChildren(...c.models.map((m) => { const li = el('li'); li.innerHTML = `<svg viewBox="0 0 11 11" aria-hidden="true">${SHAPE_SVG[shapeOf(m)]}</svg>`; li.append(modelName(m)); return li; }));
  }
  $('key').disabled = !c.summonNeedsKey;
  $('summon').querySelector('button').disabled = !c.summonAvailable;
  if (c.browserError) notice('Browsers are offline: ' + c.browserError);
  else if (c.mode === 'no-key') notice('Add ANTHROPIC_API_KEY to start the agents. Summons queue up until then.');
  else if (c.mode === 'test') notice('Test model: browsers and pipeline are real, the text and token counts are scripted.');
  else if (!c.summonAvailable) notice('Set ADMIN_KEY to summon from this page.');
  else notice('');
}
const COUNTERS = [
  ['swarms', () => S.tasks.filter((t) => t.status !== 'queued').length],
  ['tokens', () => (S.stats.tokensIn || 0) + (S.stats.tokensOut || 0)],
  ['pages read', () => S.stats.pages || 0],
  ['requests', () => S.stats.requests || 0],
  ['lessons', () => S.brainCount],
  ['styles measured', () => S.styleCount],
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
function renderTasks() {
  const rank = { running: 0, queued: 1 };
  const list = [...S.tasks].sort((a, b) => (rank[a.status] ?? 2) - (rank[b.status] ?? 2) || b.seq - a.seq).slice(0, 4);
  $('latest').replaceChildren(...(list.length ? list : [null]).map((t) => {
    const li = el('li', t ? '' : 'none', t ? null : 'None yet. Summon one above and it takes the first dot.');
    if (!t) return li;
    const a = el('a');
    a.href = '#run-' + t.id;
    a.append(el('span', '', name(t)), el('span', '', t.status === 'done' ? `${compact(t.tokens)} tokens` : t.status));
    li.append(a);
    return li;
  }));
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

// ---------- the map ----------
const map = $('map');
const m2 = map.getContext('2d');
const M = { w: 0, h: 0, dpr: 1, seats: [], order: [], box: null, k: 1, goal: 1, fx: 0, fy: 0, mx: -999, my: -999, hot: null };

// The name as a dot grid. Seats are handed out in a fixed shuffled order, so a run keeps its dot.
function makeSeats(need) {
  const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  c.canvas.width = 1200;
  c.canvas.height = 300;
  c.font = '800 300px Geist, sans-serif';
  c.font = `800 ${(300 * 1180) / c.measureText('SWARM').width}px Geist, sans-serif`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText('SWARM', 600, 160);
  const px = c.getImageData(0, 0, 1200, 300).data;
  const grid = (step) => {
    const out = [];
    let row = 0;
    for (let y = step / 2; y < 300; y += step * 0.866, row++) for (let x = step / 2 + (row % 2 ? step / 2 : 0); x < 1200; x += step) if (px[((y | 0) * 1200 + (x | 0)) * 4 + 3] > 128) out.push([x, y]);
    return out;
  };
  let lo = 2, hi = 20;
  for (let i = 0; i < 14; i++) { const mid = (lo + hi) / 2; if (grid(mid).length >= need) lo = mid; else hi = mid; }
  const pts = grid(lo);
  const ys = pts.map((p) => p[1]);
  const top = Math.min(...ys), height = Math.max(...ys) - top;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = pts.length - 1; i > 0; i--) { const j = (rnd() * (i + 1)) | 0; [pts[i], pts[j]] = [pts[j], pts[i]]; }
  M.aspect = 1200 / height;
  M.step = lo / 1200;
  M.seats = pts.map(([x, y]) => ({ nx: x / 1200, ny: (y - top) / height, x: Math.random() * innerWidth, y: Math.random() * innerHeight, vx: 0, vy: 0, a: rnd() * 6.283 }));
}
function layoutMap() {
  const r = map.getBoundingClientRect();
  M.w = r.width;
  M.h = r.height;
  if (innerWidth > 860) inside.style.setProperty('--top', `${r.top}px`); // starts right under the header and any notice
  M.dpr = Math.min(2, devicePixelRatio || 1);
  map.width = M.w * M.dpr;
  map.height = M.h * M.dpr;
  const free = M.w > 860 ? M.h - 180 : M.h; // the band along the bottom
  const w = Math.min(M.w * 0.92, free * 0.8 * M.aspect);
  M.box = { x: (M.w - w) / 2, y: (free - w / M.aspect) / 2, w, h: w / M.aspect };
}
const seatOf = (t) => M.seats[t.seq % M.seats.length];
// Sizes run from small to large by tokens. As the map fills, the largest shrink until neighbours fit.
const radiusOf = (t) => {
  const gap = M.step * M.box.w;
  const crowd = Math.min(1, S.tasks.length / 200);
  const size = clamp(Math.log10(Math.max(1, (t.tokens || 0) / 20000)) / 2, 0, 1); // 20k to 2M
  return Math.max(2.2, gap * (0.3 + size * (1.05 * (1 - crowd) + 0.19 * crowd)));
};

function drawMap(now) {
  const t = now / 1000;
  M.k += (M.goal - M.k) * (STILL ? 1 : 0.09);
  if (view.state === 'open' && M.k > 8) return; // covered
  m2.setTransform(M.dpr, 0, 0, M.dpr, 0, 0);
  m2.clearRect(0, 0, M.w, M.h);
  const gap = M.step * M.box.w;
  const k = M.k;
  const X = (x) => M.fx + (x - M.fx) * k;
  const Y = (y) => M.fy + (y - M.fy) * k;
  const taken = new Set(S.tasks.map((r) => r.seq % M.seats.length));
  const r0 = Math.max(0.75, gap * 0.17) * Math.min(k, 4);
  const reach = 95;
  const shades = [[], [], []];
  M.seats.forEach((p, i) => {
    const hx = M.box.x + p.nx * M.box.w, hy = M.box.y + p.ny * M.box.h;
    if (STILL) { p.x = hx; p.y = hy; } else {
      p.vx = (p.vx + (hx - p.x) * 0.03) * 0.84;
      p.vy = (p.vy + (hy - p.y) * 0.03) * 0.84;
      const dx = hx - M.mx, dy = hy - M.my, d2 = dx * dx + dy * dy;
      if (k < 1.2 && d2 < reach * reach && !taken.has(i)) { const f = (1 - Math.sqrt(d2) / reach) * 1.1 / (Math.sqrt(d2) + 1); p.vx += dx * f; p.vy += dy * f; }
      p.x += p.vx;
      p.y += p.vy;
    }
    if (taken.has(i)) return;
    const wave = Math.sin(p.nx * 9 - t * 0.9 + p.ny * 2) + Math.sin(p.a + t * 0.6) * 0.6;
    shades[wave > 0.75 ? 2 : wave > -0.4 ? 1 : 0].push(p);
  });
  ['#5a5a5a', '#8a8a8a', '#c8c8c8'].forEach((c, s) => {
    m2.fillStyle = c;
    m2.beginPath();
    for (const p of shades[s]) { const x = X(p.x), y = Y(p.y); if (x > -9 && y > -9 && x < M.w + 9 && y < M.h + 9) { m2.moveTo(x + r0, y); m2.arc(x, y, r0, 0, 6.283); } }
    m2.fill();
  });
  m2.fillStyle = m2.strokeStyle = '#fff';
  for (const r of S.tasks) {
    const p = seatOf(r);
    const x = X(p.x), y = Y(p.y);
    let R = radiusOf(r) * Math.min(k, 3);
    m2.globalCompositeOperation = 'destination-out';
    m2.beginPath(); m2.arc(x, y, R + 3, 0, 6.283); m2.fill();
    m2.globalCompositeOperation = 'source-over';
    if (r.status === 'running') {
      R *= 1 + 0.12 * Math.sin(t * 6);
      for (let j = 0; j < 3; j++) { const q = (t * 0.45 + j / 3) % 1; m2.globalAlpha = (1 - q) * 0.8; m2.lineWidth = 1; m2.beginPath(); m2.arc(x, y, R + 4 + q * 44, 0, 6.283); m2.stroke(); }
      m2.globalAlpha = 1;
    }
    if (r.status === 'failed' || r.status === 'queued') { m2.lineWidth = 1; m2.setLineDash([2, 2]); m2.beginPath(); m2.arc(x, y, R, 0, 6.283); m2.stroke(); m2.setLineDash([]); continue; }
    const shape = shapeOf(r.model);
    if (shape === 'square') m2.fillRect(x - R * 0.88, y - R * 0.88, R * 1.76, R * 1.76);
    else if (shape === 'ring') { m2.lineWidth = Math.max(1.6, R * 0.42); m2.beginPath(); m2.arc(x, y, R - m2.lineWidth / 2, 0, 6.283); m2.stroke(); }
    else { m2.beginPath(); m2.arc(x, y, R, 0, 6.283); m2.fill(); }
  }
  // name the newest swarm, so there is always one to aim for
  const last = S.tasks.reduce((a, b) => (!a || b.seq > a.seq ? b : a), null);
  if (last && k < 1.05 && !M.hot && M.w > 860) {
    const p = seatOf(last), R = radiusOf(last);
    const up = p.y < M.box.y + M.box.h / 2;
    const y1 = up ? M.box.y - 20 : M.box.y + M.box.h + 22;
    const right = p.x < M.w / 2;
    m2.lineWidth = 1;
    m2.beginPath(); m2.moveTo(p.x, p.y + (up ? -R - 3 : R + 3)); m2.lineTo(p.x, y1); m2.lineTo(p.x + (right ? 14 : -14), y1); m2.stroke();
    m2.font = '500 12.5px "Geist Mono", monospace';
    m2.textAlign = right ? 'left' : 'right';
    m2.textBaseline = 'middle';
    m2.fillText((last.status === 'running' ? 'Working now: ' : 'Newest: ') + say(last), p.x + (right ? 20 : -20), y1);
  }
}
function nearest(x, y) {
  let best = null, bd = 1e9;
  for (const t of S.tasks) { const p = seatOf(t); const d = Math.hypot(p.x - x, p.y - y); if (d < bd) { bd = d; best = t; } }
  return best && bd < Math.max(TOUCH ? 24 : 13, radiusOf(best) + 6) ? best : null;
}
let intent = 0;
map.addEventListener('pointermove', (e) => {
  const r = map.getBoundingClientRect();
  M.mx = e.clientX - r.left;
  M.my = e.clientY - r.top;
  if (view.state !== 'closed' || e.pointerType === 'touch') return;
  const hit = nearest(M.mx, M.my);
  if (hit !== M.hot) {
    M.hot = hit;
    clearTimeout(intent);
    if (hit) intent = setTimeout(() => dive(hit.id, 'peek'), 260);
  }
  map.classList.toggle('hot', !!hit);
  const near = hit ? null : M.seats.find((p) => Math.hypot(p.x - M.mx, p.y - M.my) < 7);
  const tip = $('tip');
  tip.hidden = !hit && !near;
  if (tip.hidden) return;
  tip.className = 'tip' + (hit ? '' : ' free');
  tip.textContent = hit ? say(hit) : 'A free dot, waiting for its swarm';
  const flip = M.mx > M.w - 340;
  tip.style.transform = `translate(${flip ? M.mx - tip.offsetWidth - 14 : M.mx + 14}px, ${M.my + 16}px)`;
});
map.addEventListener('pointerleave', () => { M.mx = M.my = -999; M.hot = null; clearTimeout(intent); $('tip').hidden = true; });
map.addEventListener('click', (e) => { const r = map.getBoundingClientRect(); const hit = nearest(e.clientX - r.left, e.clientY - r.top); if (hit) location.hash = '#run-' + hit.id; });

// ---------- diving into a swarm ----------
const inside = $('inside');
const view = { state: 'closed', id: null, live: false, agents: {}, slots: [], token: 0, base: '' };
function setOrigin(t) {
  const p = seatOf(t);
  const r = map.getBoundingClientRect();
  M.fx = M.box.x + p.nx * M.box.w;
  M.fy = M.box.y + p.ny * M.box.h;
  const top = innerWidth > 860 ? r.top : 0;
  inside.style.transformOrigin = `${r.left + M.fx}px ${r.top + M.fy - top}px`;
}
function dive(id, state) {
  const t = S.tasks.find((x) => x.id === id);
  if (!t) return notice('That swarm was not found.');
  const fresh = view.id !== id;
  if (view.state === 'closed') setOrigin(t);
  $('tip').hidden = true;
  inside.hidden = false;
  inside.offsetWidth; // start the transition from the dot
  view.state = state;
  inside.classList.toggle('peek', state === 'peek');
  inside.classList.toggle('open', state === 'open');
  M.goal = 14;
  $('home').classList.add('diving');
  if (fresh) loadView(t);
}
function surface() {
  if (view.state === 'closed') return;
  view.state = 'closed';
  view.token++;
  inside.classList.remove('peek', 'open');
  M.goal = 1;
  $('home').classList.remove('diving');
  M.hot = null;
  setTimeout(() => { if (view.state === 'closed') { inside.hidden = true; view.id = null; } }, STILL ? 0 : 420);
}
inside.addEventListener('pointerleave', () => { if (view.state === 'peek') surface(); });
inside.addEventListener('click', () => { if (view.state === 'peek') location.hash = '#run-' + view.id; });

async function loadView(t) {
  const token = ++view.token;
  Object.assign(view, { id: t.id, live: t.status === 'running', agents: {}, slots: [] });
  for (const r of S.roles) view.agents[r.id] = view.live ? { ...S.agents[r.id] } : { status: 'waiting', tokens: 0, tools: 0 };
  $('now').textContent = '';
  heading(t);
  renderMinds();
  if (view.live) {
    view.slots = S.slots.map((s) => ({ ...s, boxes: [] }));
    renderPanes();
    S.log.filter((l) => l.taskId === t.id).forEach(addLog);
    view.slots.forEach((s) => loadShot(s.index));
    settleLayout();
    return;
  }
  renderPanes(1);
  settleLayout();
  if (t.status === 'queued') { $('now').textContent = 'Queued. This swarm starts when the one before it finishes.'; return; }
  const d = await fetch('/api/tasks/' + t.id).then((r) => r.json()).catch(() => null);
  if (token !== view.token) return;
  if (!d || !d.recording || !d.recording.events.length) {
    for (const r of S.roles) view.agents[r.id] = { tokens: 0, tools: 0, ...(t.agents[r.id] || { status: 'skipped' }) };
    S.roles.forEach((r) => {
      updateMind(r.id);
      const text = d && (d.findings[r.id] || (t.agents[r.id] || {}).note);
      if (text) put(r.id, 'think', String(text).replace(/[#*`]/g, '').slice(0, 420));
    });
    document.querySelector('.pane .view').append(el('p', null, 'No pictures were kept for this swarm. Its dossier has everything it found.'));
    $('now').textContent = t.error ? 'Stopped: ' + t.error : 'This swarm ran before recording began';
    regroup();
    return;
  }
  play(t, d.recording, token);
}
function heading(t) {
  $('vTitle').textContent = name(t);
  $('vFacts').textContent = [view.live ? 'live' : t.status, modelName(t.model), `${compact(t.tokens)} tokens`, t.pages ? `${t.pages} pages` : '', t.lessons ? `${t.lessons} lessons` : '', t.repo || ''].filter(Boolean).join(', ');
  $('vDossier').href = '#dossier-' + t.id;
  $('vDossier').hidden = t.status === 'queued';
}

// Play a recording back at about ten times the speed, with the long waits taken out.
async function play(t, recording, token) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  view.slots = Array.from({ length: recording.browsers || 1 }, (_, index) => ({ index, agent: null, agentId: null, url: '', boxes: [] }));
  renderPanes();
  settleLayout();
  const shots = recording.events.filter((e) => e[1] === 'browser' && e[2].shot != null);
  shots.slice(0, 6).forEach((e) => { new Image().src = `/runs/${t.id}/${e[2].shot}.jpg`; });
  while (token === view.token) {
    let prev = 0;
    for (const [at, type, d] of recording.events) {
      const wait = Math.min(type === 'browser' && d.shot != null ? 1100 : 600, (at - prev) / 9);
      prev = at;
      if (wait > 12) await sleep(wait);
      if (token !== view.token) return;
      if (type === 'log') addLog(d);
      else if (type === 'agent') { view.agents[d.id] = d; updateMind(d.id); regroup(); }
      else if (type === 'browser') {
        const s = { ...d, boxes: [] };
        view.slots[d.index] = s;
        updatePane(s);
        if (d.shot != null) showPicture(d.index, `/runs/${t.id}/${d.shot}.jpg`).then((ok) => { if (ok && view.slots[d.index] === s) s.boxes = d.boxes; });
      }
    }
    await sleep(6000);
    if (token !== view.token) return;
    for (const r of S.roles) view.agents[r.id] = { status: 'waiting', tokens: 0, tools: 0 };
    renderMinds();
  }
}

// ---------- browsers ----------
function renderPanes(n = view.slots.length) {
  document.querySelectorAll('.pane').forEach((p) => p.remove());
  $('stage').classList.toggle('solo', n < 2);
  const left = Math.ceil(n / 2);
  for (let i = 0; i < n; i++) {
    const s = view.slots[i] || { index: i, url: '' };
    const pane = el('section', 'pane');
    pane.id = 'pane' + i;
    const bar = el('div', 'bar');
    bar.append(el('b'), el('span'));
    const box = el('div', 'view');
    const img = el('img');
    img.alt = '';
    box.append(img);
    pane.append(bar, box);
    $(i < left ? 'wingL' : 'wingR').append(pane);
    updatePane(s);
  }
}
function updatePane(s) {
  const pane = $('pane' + s.index);
  if (!pane) return;
  pane.classList.toggle('busy', !!s.agent);
  pane.querySelector('b').textContent = s.agent || 'Browser';
  pane.querySelector('.bar span').textContent = s.url && s.url !== 'about:blank' ? short(s.url) : view.live ? 'waiting for an agent' : '';
}
const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
probe.canvas.width = 16;
probe.canvas.height = 10;
// Bright pages are shown as negatives, so the wall stays black.
async function showPicture(index, url) {
  const next = new Image();
  next.src = url;
  try { await next.decode(); } catch { return false; }
  const img = document.querySelector(`#pane${index} img`);
  if (!img) return false;
  probe.drawImage(next, 0, 0, 16, 10);
  const d = probe.getImageData(0, 0, 16, 10).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
  img.classList.toggle('neg', sum / 480 > 128);
  img.src = url;
  await img.decode().catch(() => {});
  return true;
}
// Live pictures: one in flight per browser; positions wait for the picture they were measured on.
const shots = {};
const shotOf = (i) => (shots[i] ??= { busy: false, again: false, shown: 0, waiting: null, url: '' });
async function loadShot(index) {
  const q = shotOf(index);
  if (!view.live) return;
  if (q.busy) { q.again = true; return; }
  q.busy = true;
  try {
    const res = await fetch('/frame/' + index);
    if (res.ok && view.live) {
      const url = URL.createObjectURL(await res.blob());
      await showPicture(index, url);
      if (q.url) URL.revokeObjectURL(q.url);
      q.url = url;
      q.shown = Number(res.headers.get('X-Frame'));
      settle(index);
    }
  } catch { /* the next picture will do */ }
  q.busy = false;
  if (q.again) { q.again = false; loadShot(index); }
}
function settle(index) {
  const q = shotOf(index);
  const s = view.slots[index];
  if (s && q.waiting && q.shown >= q.waiting.n) { s.boxes = q.waiting.boxes; q.waiting = null; }
}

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
  regroup();
}
function updateMind(id) {
  const m = minds[id];
  const a = view.agents[id];
  if (!m || !a) return;
  m.box.className = 'mind ' + a.status;
  m.status.textContent = a.status;
  m.job.textContent = a.tokens ? `${compact(a.tokens)} tokens${a.tools ? `, ${a.tools} ${a.tools === 1 ? 'tool' : 'tools'}` : ''}` : m.role.job;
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
  if (l.role === 'system') { $('now').textContent = l.text; return; }
  const m = minds[l.role];
  if (!m) return;
  if (l.kind === 'think' && m.open) { m.open.textContent = l.text; m.open = null; return; }
  m.open = null;
  put(l.role, l.kind, l.text);
}

// ---------- the swarm inside ----------
// Dots belong to agents. A working agent pulls most of them in; the core holds what is finished.
const cv = $('swarm');
const g = cv.getContext('2d');
const N = innerWidth < 860 ? 1300 : 2800;
const P = { x: new Float32Array(N), y: new Float32Array(N), vx: new Float32Array(N), vy: new Float32Array(N), a: new Float32Array(N), z: new Float32Array(N), r: new Float32Array(N), group: new Int8Array(N) };
for (let i = 0; i < N; i++) { P.a[i] = Math.random() * 6.283; P.z[i] = Math.random() * 2 - 1; P.r[i] = Math.cbrt(Math.random()); }
let W = 0, H = 0, DPR = 1, area = { x: 0, y: 0, w: 1, h: 1 }, nodes = [];
function layoutSwarm() {
  const stage = $('stage'), sp = $('space');
  W = stage.offsetWidth;
  H = stage.offsetHeight;
  if (!W) return;
  DPR = Math.min(2, devicePixelRatio || 1);
  cv.width = Math.round(W * DPR);
  cv.height = Math.round(H * DPR);
  area = { x: sp.offsetLeft, y: sp.offsetTop, w: sp.offsetWidth, h: sp.offsetHeight };
  const cx = area.x + area.w / 2, cy = area.y + area.h / 2;
  nodes = S.roles.map((r, i) => {
    const t = -Math.PI / 2 + (i / S.roles.length) * Math.PI * 2;
    return { id: r.id, name: r.name, x: cx + Math.cos(t) * area.w * 0.37, y: cy + Math.sin(t) * area.h * 0.38, R: 14, goal: 14 };
  });
  nodes.push({ id: 'core', name: '', x: cx, y: cy, R: 30, goal: 30 });
}
function settleLayout() {
  layoutSwarm();
  if (nodes.length) for (let i = 0; i < N; i++) { const c = nodes[nodes.length - 1]; P.x[i] = c.x + Math.cos(P.a[i]) * 8; P.y[i] = c.y + Math.sin(P.a[i]) * 8; P.vx[i] = P.vy[i] = 0; }
  regroup();
}
const WEIGHT = { working: 10, done: 1, waiting: 0.8, failed: 0.5, skipped: 0.25, idle: 0.6 };
function regroup() {
  if (!nodes.length) return;
  const w = nodes.map((n) => (n.id === 'core' ? 5 : WEIGHT[(view.agents[n.id] || {}).status] || 0.5));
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
  const z = stage.width / W || 1; // undo the scale while peeking
  for (const s of view.slots) {
    if (!s.agentId || !s.boxes || !s.boxes.length) continue;
    const view = document.querySelector(`#pane${s.index} .view`);
    const node = nodes.find((n) => n.id === s.agentId);
    if (!view || !node) continue;
    const r = view.getBoundingClientRect();
    const k = Math.max(r.width / 1120, r.height / 700) / z; // matches object-fit: cover, top left
    const ox = (r.left - stage.left) / z, oy = (r.top - stage.top) / z;
    const boxes = s.boxes
      .map((b) => ({ x: ox + b.x * 1120 * k, y: oy + b.y * 700 * k, w: b.w * 1120 * k, h: b.h * 700 * k, label: b.label, kind: b.kind }))
      .filter((b) => b.x + b.w < ox + r.width / z && b.y + b.h < oy + r.height / z);
    if (boxes.length) out.push({ node, boxes });
  }
  return out;
}

const bins = [[], [], []];
function drawSwarm(now) {
  const t = now / 1000;
  g.setTransform(DPR, 0, 0, DPR, 0, 0);
  g.clearRect(0, 0, W, H);

  {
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
    {
      const n = nodes[P.group[i]];
      if (!n) continue;
      const on = (view.agents[n.id] || {}).status === 'working';
      const spin = t * (on ? 1.5 : 0.35) + P.a[i];
      const ring = Math.sqrt(1 - P.z[i] * P.z[i]);
      const rad = n.R * (0.72 + 0.28 * P.r[i]) * (on ? 1 + 0.16 * Math.sin(t * 5 + P.a[i] * 3 + P.z[i] * 6) : 1);
      const tilt = 0.45;
      const zx = Math.sin(spin) * ring;
      tx = n.x + Math.cos(spin) * ring * rad;
      ty = n.y + (P.z[i] * Math.cos(tilt) - zx * Math.sin(tilt)) * rad;
      depth = (zx + 1) / 2;
      pull = 0.035;
    }
    if (STILL) { P.x[i] = tx; P.y[i] = ty; } else {
      P.vx[i] = (P.vx[i] + (tx - P.x[i]) * pull) * 0.8;
      P.vy[i] = (P.vy[i] + (ty - P.y[i]) * pull) * 0.8;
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

  {
    g.font = '500 12px "Geist Mono", monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const n of nodes) {
      if (!n.name) continue;
      const on = (view.agents[n.id] || {}).status === 'working';
      const y = Math.min(area.y + area.h - 8, n.y + n.R * 1.2 + 14);
      const w = g.measureText(n.name).width + 12;
      g.fillStyle = on ? '#fff' : '#000';
      g.fillRect(n.x - w / 2, y - 9, w, 18);
      g.fillStyle = on ? '#000' : '#a8a8a8';
      g.fillText(n.name, n.x, y);
    }
  }
}


function frame(now) {
  requestAnimationFrame(frame);
  if (STILL && now % 500 > 40) return;
  tickCounters();
  drawMap(now);
  if (view.state !== 'closed') drawSwarm(now);
}

// ---------- dossier ----------
async function showDossier(id) {
  $('dossier').hidden = false;
  const t = await fetch('/api/tasks/' + id).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const meta = $('dMeta');
  const body = $('dBody');
  meta.replaceChildren();
  body.replaceChildren();
  document.querySelector('.close').href = '#run-' + id;
  if (!t) { $('dTitle').textContent = 'That run was not found'; return; }
  $('dTitle').textContent = name(t);
  const add = (text, href) => {
    const li = el('li');
    if (href) { const a = el('a', null, text); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; li.append(a); } else li.textContent = text;
    meta.append(li);
  };
  add(`${t.status}, ${modelName(t.model)}, ${compact(t.tokens)} tokens`);
  if (t.summoner) add('summoned by ' + t.summoner);
  if (t.repo) add(`${t.repo}${t.repoLicence ? ` (${t.repoLicence})` : ''}`, 'https://github.com/' + t.repo);
  if (t.fork) add('fork: ' + t.fork, 'https://github.com/' + t.fork);
  if (/^https?:\/\//.test(t.target)) add('open target', t.target);
  const doc = el('div', 'doc');
  if (t.dossier) doc.innerHTML = md(t.dossier);
  else doc.append(el('p', null, t.status === 'failed' ? 'This run failed: ' + (t.error || 'unknown error') : 'The swarm is still on this. The dossier appears here when the Scribe finishes.'));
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

// ---------- what it has learned ----------
const L = { data: null, kind: 'all' };
const KIND = { all: 'Everything', style: 'Style', interface: 'Interface', prompting: 'Prompting', mechanics: 'Mechanics', code: 'Code' };
async function showLearned() {
  $('learned').hidden = false;
  L.data = await fetch('/api/learned').then((r) => r.json()).catch(() => null);
  renderLearned();
}
const source = (id) => {
  const t = S.tasks.find((x) => x.id === id);
  const box = el('p');
  if (!t) return box;
  const a = el('a', null, name(t));
  a.href = '#run-' + t.id;
  box.append('Learned from ', a);
  return box;
};
function renderLearned() {
  const body = $('lbody');
  if (!L.data) { body.replaceChildren(el('p', 'empty', 'Could not load the lessons. Reload to try again.')); return; }
  const q = $('find').value.trim().toLowerCase();
  const styles = L.data.styles.map((s) => ({ kind: 'style', at: s.at, taskId: s.taskId, sheet: s, hay: JSON.stringify(s).toLowerCase() }));
  const all = [...L.data.lessons.map((l) => ({ ...l, hay: `${l.title} ${l.content} ${l.tags}`.toLowerCase() })), ...styles].sort((a, b) => b.at - a.at);
  $('kinds').replaceChildren(...Object.entries(KIND).map(([k, label]) => {
    const b = el('button', null, `${label} ${k === 'all' ? all.length : all.filter((x) => x.kind === k).length}`);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(L.kind === k));
    b.onclick = () => { L.kind = k; renderLearned(); };
    return b;
  }));
  const list = all.filter((x) => (L.kind === 'all' || x.kind === L.kind) && (!q || x.hay.includes(q)));
  if (!list.length) { body.replaceChildren(el('p', 'empty', q ? 'Nothing matches that search.' : 'Nothing here yet. Each finished swarm adds to it.')); return; }
  body.replaceChildren(...list.slice(0, 250).map((x) => {
    const row = el('article', 'lesson');
    const mid = el('div');
    if (x.sheet) {
      const s = x.sheet;
      mid.append(el('h2', null, `How ${s.host} looks`));
      const sw = el('div', 'swatches');
      s.background.forEach((c) => { const i = el('i'); i.style.background = c.v; i.style.flex = String(Math.max(0.04, c.share)); i.title = `${c.v}, ${Math.round(c.share * 100)}% of the area`; sw.append(i); });
      const dl = el('dl', 'spec');
      const add = (k, v) => v && dl.append(el('dt', null, k), el('dd', null, v));
      add('Surfaces', s.background.map((c) => c.v).join('  '));
      add('Text', s.text.map((c) => c.v).join('  '));
      add('Typefaces', s.fonts.map((f) => f.v).join(', '));
      add('Sizes', s.sizes.map((f) => f.v).join(', '));
      add('Corners', s.radii.length ? s.radii.map((f) => f.v).join(', ') : 'square');
      mid.append(sw, dl);
    } else mid.append(el('h2', null, x.title), el('p', 'text', x.content));
    row.append(el('p', null, x.sheet ? 'Style, measured' : KIND[x.kind] + (x.role ? ` for the ${x.role}` : '')), mid, source(x.taskId));
    return row;
  }));
}
$('find').addEventListener('input', renderLearned);
$('download').addEventListener('click', async () => {
  const res = await fetch('/api/dataset', { headers: { 'x-admin-key': $('key').value } }).catch(() => null);
  if (!res || !res.ok) { $('download').textContent = 'Enter your summon key on the home page first'; return; }
  const a = el('a');
  a.href = URL.createObjectURL(await res.blob());
  a.download = 'swarm-dataset.jsonl';
  a.click();
  $('download').textContent = 'Download the dataset';
});

// ---------- where we are ----------
function route() {
  const [, page, id] = location.hash.match(/^#(run|dossier|learned)(?:-([a-f0-9]+))?$/) || [];
  $('dossier').hidden = page !== 'dossier';
  $('learned').hidden = page !== 'learned';
  if (page === 'run' || page === 'dossier') dive(id, 'open');
  else surface();
  if (page === 'dossier') showDossier(id);
  if (page === 'learned') showLearned();
}
addEventListener('hashchange', route);
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (location.hash.startsWith('#dossier')) location.hash = '#run-' + view.id;
  else if (location.hash) location.hash = '';
  else surface();
});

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
      body: JSON.stringify({ target: $('target').value, note: $('note').value, model: $('model').value }),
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

// ---------- live ----------
const ON = {
  log(l) { S.log.push(l); if (S.log.length > 300) S.log.shift(); if (view.live && l.taskId === view.id) addLog(l); },
  delta(d) { if (view.live) addDelta(d); },
  agent(a) { S.agents[a.id] = a; if (view.live && a.taskId === view.id) { view.agents[a.id] = a; updateMind(a.id); regroup(); } },
  task(t) {
    const i = S.tasks.findIndex((x) => x.id === t.id);
    if (i >= 0) S.tasks[i] = t; else S.tasks.push(t);
    renderTasks();
    if (view.id !== t.id || view.state === 'closed') return;
    if (t.status === 'running' && !view.live) loadView(t); // it has just started
    else if (t.status !== 'running') view.live = false;
    heading(t);
  },
  browser(s) {
    S.slots[s.index] = s;
    if (!view.live) return;
    const mine = { ...s, boxes: [] };
    view.slots[s.index] = mine;
    if (s.boxes.length) { shotOf(s.index).waiting = { n: s.n, boxes: s.boxes }; settle(s.index); }
    updatePane(mine);
  },
  shot(x) { if (view.live && view.state !== 'closed') loadShot(x.index); },
  brain(b) { S.brainCount = b.count; },
  styles(s) { S.styleCount = s.count; },
  stats(s) { S.stats = s; },
};
let booted = false;
async function load() {
  Object.assign(S, await (await fetch('/api/state')).json());
  renderTop();
  renderTasks();
  if (booted) return;
  booted = true;
  await Promise.race([document.fonts.load('800 100px Geist'), new Promise((r) => setTimeout(r, 1500))]).catch(() => {});
  makeSeats(Math.max(1600, Math.ceil(S.tasks.length * 1.1)));
  layoutMap();
  new ResizeObserver(layoutMap).observe(map);
  new ResizeObserver(() => { layoutSwarm(); regroup(); }).observe($('stage'));
  requestAnimationFrame(frame);
}
function connect() {
  const es = new EventSource('/api/stream');
  for (const [type, fn] of Object.entries(ON)) es.addEventListener(type, (e) => fn(JSON.parse(e.data)));
  let down = false;
  es.onerror = () => { down = true; };
  es.onopen = () => { if (down) { down = false; load().catch(() => {}); } };
}
load().then(() => { connect(); route(); }).catch((e) => { console.error(e); notice('Could not load the swarm. Check the server is running, then reload.'); });
