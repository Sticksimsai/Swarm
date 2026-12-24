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
const compact = (n) => (n >= 1e4 ? Math.round(n / 1e3) + 'k' : Math.round(n).toLocaleString('en'));
const short = (t) => t.replace(/^https?:\/\/(www\.)?/, '').replace(/\?.*$/, '').replace(/\/$/, '');
const S = { config: {}, roles: [], agents: {}, slots: [], tasks: [], stats: {}, brainCount: 0, styleCount: 0, log: [] };
// Swarms go by their own names outside. What one is about only shows once you are in it.
const name = (t) => `Swarm v${t.seq + 1}`;
const about = (t) => { const m = /^https?:\/\/(?:x|twitter)\.com\/([^/]+)\/status/.exec(t.target); return m ? `@${m[1]} on X` : short(t.target); };
const crewName = (id) => `v${S.roles.findIndex((r) => r.id === id) + 1}_swarm`;
const STATUS = { done: 'finished', running: 'working', queued: 'queued', failed: 'stopped' };

// ---------- the bee ----------
const BEE_BODY = new Path2D('M167 0H211V46H167zM371 0H415V46H371zM211 46H257V117H211zM325 46H371V117H325zM189 117H393V140H189zM167 140H415V163H167zM167 163H415V176H167zM167 176H220V186H167zM264 176H318V186H264zM362 176H415V186H362zM167 186H220V208H167zM265 186H318V208H265zM362 186H415V208H362zM167 208H220V219H167zM265 208H318V219H265zM362 208H415V219H362zM167 219H415V231H167zM167 231H415V253H167zM167 253H190V298H167zM213 253H370V298H213zM392 253H415V298H392zM167 343H415V366H167zM167 366H415V388H167zM167 388H415V396H167zM199 441H383V470H199zM232 470H350V496H232zM263 496H320V540H263z');
const BEE_WING = new Path2D('M55 163H121V176H55zM460 163H527V176H460zM55 176H121V186H55zM460 176H527V186H460zM33 186H144V208H33zM438 186H549V208H438zM0 208H144V219H0zM438 208H582V219H438zM0 219H144V231H0zM438 219H583V231H438zM0 231H167V253H0zM415 231H582V253H415zM0 253H167V298H0zM415 253H582V298H415zM0 298H167V321H0zM415 298H582V321H415zM33 321H167V343H33zM415 321H549V343H415zM55 343H145V366H55zM437 343H527V366H437zM77 366H122V388H77zM460 366H505V388H460z');
// Four wing positions, drawn once per size. The dark edge keeps a bee readable on any page.
const hives = new Map();
function bee(size, edge = true) {
  const px = Math.max(6, Math.round(size * Math.min(2, devicePixelRatio || 1)));
  const key = px + (edge ? 'e' : '');
  if (hives.has(key)) return hives.get(key);
  const frames = [1, 0.72, 0.4, 0.72].map((flap) => {
    const c = document.createElement('canvas');
    c.width = c.height = Math.ceil(px * 1.14);
    const x = c.getContext('2d');
    const k = px / 583;
    x.setTransform(k, 0, 0, k, px * 0.07, px * 0.105);
    const wings = (fn) => { x.save(); x.translate(0, 250); x.scale(1, flap); x.translate(0, -250); fn(); x.restore(); };
    x.lineJoin = 'miter';
    if (edge) {
      x.strokeStyle = x.fillStyle = '#000';
      x.lineWidth = 60;
      wings(() => { x.stroke(BEE_WING); x.fill(BEE_WING); });
      x.stroke(BEE_BODY); x.fill(BEE_BODY);
    }
    x.strokeStyle = x.fillStyle = '#fff';
    x.lineWidth = 2;
    wings(() => { x.fill(BEE_WING); x.stroke(BEE_WING); });
    x.fill(BEE_BODY); x.stroke(BEE_BODY);
    return c;
  });
  hives.set(key, frames);
  return frames;
}
function drawBee(ctx, x, y, size, beat, edge) {
  const f = bee(size, edge)[STILL ? 0 : Math.floor(beat) & 3];
  const d = size * 1.14;
  ctx.drawImage(f, x - d / 2, y - d / 2, d, d);
}

// ---------- header ----------
function notice(text) {
  $('notice').textContent = text || '';
  $('notice').hidden = !text;
}
function renderTop() {
  const c = S.config;
  $('key').disabled = !c.summonNeedsKey;
  $('summon').querySelector('button').disabled = !c.summonAvailable;
  if (c.browserError) notice('Browsers are offline: ' + c.browserError);
  else if (c.mode === 'no-key') notice('Add ANTHROPIC_API_KEY to start the agents. Summons queue up until then.');
  else if (c.mode === 'test') notice('Test model: browsers and pipeline are real, the text is scripted.');
  else if (!c.summonAvailable) notice('Set ADMIN_KEY to summon from this page.');
  else notice('');
}
const COUNTERS = [
  ['swarms', () => S.tasks.filter((t) => t.status !== 'queued').length],
  ['pages read', () => S.stats.pages || 0],
  ['steps taken', () => S.stats.tools || 0],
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
  const list = [...S.tasks].sort((a, b) => (rank[a.status] ?? 2) - (rank[b.status] ?? 2) || b.seq - a.seq).slice(0, 3);
  $('latest').replaceChildren(...(list.length ? list : [null]).map((t) => {
    const li = el('li', t ? '' : 'none', t ? null : 'None yet. Summon one above and it takes the first dot.');
    if (!t) return li;
    const a = el('a');
    a.href = '#run-' + t.id;
    a.append(el('span', '', name(t)), el('span', '', STATUS[t.status]));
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
const M = { w: 0, h: 0, dpr: 1, seats: [], box: null, k: 1, goal: 1, fx: 0, fy: 0, mx: -999, my: -999, hot: null };

// The name as a tight crowd of bees. Seats are handed out in a fixed order, so a swarm keeps its spot.
const BEES = innerWidth < 860 ? 2400 : 6200;
function makeSeats(need) {
  const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  c.canvas.width = 1200;
  c.canvas.height = 320;
  c.font = '900 300px Geist, sans-serif';
  c.font = `900 ${(300 * 1180) / c.measureText('SWARM').width}px Geist, sans-serif`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText('SWARM', 600, 170);
  const px = c.getImageData(0, 0, 1200, 320).data;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const pts = [];
  // spread evenly but never in rows: of a few random spots, keep the one furthest from the rest
  const cell = 9, buckets = new Map();
  const near = (x, y) => { let d = 1e9; for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) for (const q of buckets.get(((x / cell) | 0) + i + ',' + (((y / cell) | 0) + j)) || []) d = Math.min(d, (q[0] - x) ** 2 + (q[1] - y) ** 2); return d; };
  while (pts.length < need) {
    let best = null, bd = -1;
    for (let k = 0; k < 6; k++) {
      let x, y;
      do { x = rnd() * 1200; y = rnd() * 320; } while (px[((y | 0) * 1200 + (x | 0)) * 4 + 3] < 128);
      const d = near(x, y);
      if (d > bd) { bd = d; best = [x, y]; }
    }
    pts.push(best);
    const key = ((best[0] / cell) | 0) + ',' + ((best[1] / cell) | 0);
    buckets.set(key, [...(buckets.get(key) || []), best]);
  }
  const ys = pts.map((p) => p[1]);
  const top = Math.min(...ys), height = Math.max(...ys) - top;
  M.aspect = 1200 / height;
  M.seats = pts.map(([x, y]) => ({ nx: x / 1200, ny: (y - top) / height, x: Math.random() * innerWidth, y: Math.random() * innerHeight, vx: 0, vy: 0, a: rnd() * 6.283, s: 0.6 + rnd() * 0.8, out: 0, back: 0 }));
}
function layoutMap() {
  const r = map.getBoundingClientRect();
  M.w = r.width;
  M.h = r.height;
  M.dpr = Math.min(2, devicePixelRatio || 1);
  map.width = M.w * M.dpr;
  map.height = M.h * M.dpr;
  const free = M.w > 860 ? M.h - 140 : M.h; // the band along the bottom
  const w = Math.min(M.w * 0.86, free * 0.62 * M.aspect);
  M.box = { x: (M.w - w) / 2, y: (free - w / M.aspect) / 2, w, h: w / M.aspect };
}
const seatOf = (t) => M.seats[t.seq % M.seats.length];
const radiusOf = () => clamp(M.box.w / 64, 9, 22);

function drawMap(now) {
  const t = now / 1000;
  M.k += (M.goal - M.k) * (STILL ? 1 : 0.09);
  if (view.state === 'open' && M.k > 8) return; // covered
  m2.setTransform(M.dpr, 0, 0, M.dpr, 0, 0);
  m2.clearRect(0, 0, M.w, M.h);
  const k = M.k;
  const X = (x) => M.fx + (x - M.fx) * k;
  const Y = (y) => M.fy + (y - M.fy) * k;
  const taken = new Set(S.tasks.map((r) => r.seq % M.seats.length));
  const cx = M.box.x + M.box.w / 2, cy = M.box.y + M.box.h / 2;
  const roomX = M.w * 0.49, roomY = Math.max(M.box.h * 0.8, Math.min(cy - 14, M.box.h * 1.15));
  const reach = 90;
  const shades = [[], [], []];
  const flying = [];
  M.seats.forEach((p, i) => {
    const hx = M.box.x + p.nx * M.box.w, hy = M.box.y + p.ny * M.box.h;
    const lit = taken.has(i);
    let tx = hx, ty = hy, pull = 0.045, drag = 0.82;
    if (!STILL && !lit) {
      // now and then a bee leaves its letter, flies a loop round the name and comes home
      if (t > p.back && t > p.out) {
        const away = M.flown || Math.random() > (M.w < 860 ? 0.02 : 0.05); // some are already out when you arrive
        p.out = away ? t + 5 + Math.random() * (M.w < 860 ? 700 : 280) : t;
        p.back = p.out + 5 + Math.random() * 9;
      }
      if (t > p.out && t < p.back) {
        const q = p.a + (t - p.out) * p.s * 0.75;
        tx = cx + (Math.cos(q) * 0.82 + Math.cos(q * 2.3 + p.a) * 0.2) * roomX;
        ty = cy + (Math.sin(q * 1.4 + p.nx * 5) * 0.75 + Math.sin(q * 3.1) * 0.2) * roomY;
        flying.push(p);
        p.aloft = true;
        pull = 0.0035;
        drag = 0.95;
        p.vx += Math.cos(t * 9 * p.s + p.a * 7) * 0.22; // the wobble of flight
        p.vy += Math.sin(t * 11 * p.s + p.a * 3) * 0.22;
      } else {
        p.aloft = p.aloft && Math.hypot(hx - p.x, hy - p.y) > 14; // stays a bee until it lands
        if (p.aloft) flying.push(p);
        const buzz = M.box.w / 760;
        tx += (Math.sin(t * 5.2 * p.s + p.a * 9) + Math.sin(t * 2.1 + p.a * 4)) * buzz * 0.6;
        ty += (Math.cos(t * 4.7 * p.s + p.a * 5) + Math.cos(t * 1.7 + p.a * 8)) * buzz * 0.6;
      }
      const dx = p.x - M.mx, dy = p.y - M.my, d2 = dx * dx + dy * dy;
      if (k < 1.2 && d2 < reach * reach) { const d = Math.sqrt(d2) + 1; const f = (1 - d / reach) * 1.5; p.vx += (dx / d) * f; p.vy += (dy / d) * f; }
    }
    if (STILL) { p.x = hx; p.y = hy; } else {
      p.vx = (p.vx + (tx - p.x) * pull) * drag;
      p.vy = (p.vy + (ty - p.y) * pull) * drag;
      p.x += p.vx;
      p.y += p.vy;
    }
    if (!lit && !p.aloft) shades[(i * 7) % 10 < 5 ? 2 : (i * 7) % 10 < 8 ? 1 : 0].push(p);
  });
  M.flown = true;
  const size = clamp(M.box.w / 490, 0.95, 3) * Math.min(k, 4);
  ['#7d7d7d', '#b9b9b9', '#ffffff'].forEach((c, s) => {
    m2.fillStyle = c;
    const w = size * (0.8 + s * 0.12);
    for (const p of shades[s]) {
      const x = X(p.x), y = Y(p.y);
      if (x < -9 || y < -9 || x > M.w + 9 || y > M.h + 9) continue;
      if (k > 1.6) { m2.beginPath(); m2.arc(x, y, w * 0.6, 0, 6.283); m2.fill(); } else m2.fillRect(x - w / 2, y - w / 2, w, w);
    }
  });
  const small = clamp(M.box.w / 95, 7, 14) * Math.min(k, 3);
  for (const p of flying) { const x = X(p.x), y = Y(p.y); if (x > -20 && y > -20 && x < M.w + 20 && y < M.h + 20) drawBee(m2, x, y, small * (0.8 + p.s * 0.25), t * 22 + p.a * 9, false); }
  m2.fillStyle = m2.strokeStyle = '#fff';
  for (const r of S.tasks) {
    const p = seatOf(r);
    const x = X(p.x), y = Y(p.y);
    const R = radiusOf() * Math.min(k, 2.4);
    const at = M.hot === r ? 1.35 : 1;
    if (r.status === 'running') {
      m2.lineWidth = 1;
      for (let j = 0; j < 3; j++) { const q = (t * 0.45 + j / 3) % 1; m2.globalAlpha = 1 - q; m2.beginPath(); m2.arc(x, y, R + q * 46, 0, 6.283); m2.stroke(); }
      m2.globalAlpha = 1;
    }
    m2.fillStyle = '#000';
    m2.beginPath(); m2.arc(x, y, R * 1.22 * at, 0, 6.283); m2.fill();
    m2.fillStyle = '#fff';
    m2.globalAlpha = r.status === 'queued' || r.status === 'failed' ? 0.5 : 1;
    drawBee(m2, x, y + Math.sin(t * 2.4 + r.seq) * 1.6, R * 2 * at, t * (r.status === 'running' ? 26 : 9) + r.seq, false);
    m2.globalAlpha = 1;
  }
  // name the newest swarm, so there is always one to aim for
  const last = S.tasks.reduce((a, b) => (!a || b.seq > a.seq ? b : a), null);
  if (last && k < 1.05 && !M.hot && M.w > 860) {
    const p = seatOf(last), R = radiusOf();
    const up = p.y < M.box.y + M.box.h / 2;
    const y1 = up ? M.box.y - 26 : M.box.y + M.box.h + 28;
    const right = p.x < M.w / 2;
    m2.lineWidth = 1;
    m2.beginPath(); m2.moveTo(p.x, p.y + (up ? -R - 3 : R + 3)); m2.lineTo(p.x, y1); m2.lineTo(p.x + (right ? 14 : -14), y1); m2.stroke();
    m2.font = '500 12.5px "Geist Mono", monospace';
    m2.textAlign = right ? 'left' : 'right';
    m2.textBaseline = 'middle';
    m2.fillText(name(last) + (last.status === 'running' ? ', working now' : ''), p.x + (right ? 20 : -20), y1);
  }
}
function nearest(x, y) {
  let best = null, bd = 1e9;
  for (const t of S.tasks) { const p = seatOf(t); const d = Math.hypot(p.x - x, p.y - y); if (d < bd) { bd = d; best = t; } }
  return best && bd < Math.max(TOUCH ? 24 : 13, radiusOf() + 5) ? best : null;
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
  const tip = $('tip');
  tip.hidden = !hit;
  if (tip.hidden) return;
  tip.textContent = name(hit);
  const flip = M.mx > M.w - 340;
  tip.style.transform = `translate(${flip ? M.mx - tip.offsetWidth - 14 : M.mx + 14}px, ${M.my + 16}px)`;
});
map.addEventListener('pointerleave', () => { M.mx = M.my = -999; M.hot = null; clearTimeout(intent); $('tip').hidden = true; });
map.addEventListener('click', (e) => { const r = map.getBoundingClientRect(); const hit = nearest(e.clientX - r.left, e.clientY - r.top); if (hit) location.hash = '#run-' + hit.id; });

// ---------- diving into a swarm ----------
const inside = $('inside');
const view = { state: 'closed', id: null, live: false, agents: {}, slots: [], token: 0, pics: {}, focus: 0, pinned: false };
function setOrigin(t) {
  const p = seatOf(t);
  const r = map.getBoundingClientRect();
  M.fx = M.box.x + p.nx * M.box.w;
  M.fy = M.box.y + p.ny * M.box.h;
  inside.style.transformOrigin = `${r.left + M.fx}px ${r.top + M.fy}px`;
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
  Object.assign(view, { id: t.id, live: t.status === 'running', agents: {}, slots: [], pics: {}, focus: 0, pinned: false });
  for (const r of S.roles) view.agents[r.id] = view.live ? { ...S.agents[r.id] } : { status: 'waiting' };
  $('now').textContent = '';
  $('blank').textContent = '';
  $('pic').removeAttribute('src');
  heading(t);
  renderMinds();
  if (view.live) {
    view.slots = S.slots.map((s) => ({ ...s, boxes: [] }));
    const busy = view.slots.find((s) => s.agentId);
    if (busy) view.focus = busy.index;
    renderTabs();
    S.log.filter((l) => l.taskId === t.id).forEach(addLog);
    view.slots.forEach((s) => loadShot(s.index));
    release();
    return;
  }
  renderTabs();
  release();
  if (t.status === 'queued') { $('blank').textContent = 'Queued. This swarm takes off when the one before it lands.'; return; }
  const d = await fetch('/api/tasks/' + t.id).then((r) => r.json()).catch(() => null);
  if (token !== view.token) return;
  if (!d || !d.recording || !d.recording.events.length) {
    for (const r of S.roles) view.agents[r.id] = { ...(t.agents[r.id] || { status: 'skipped' }) };
    S.roles.forEach((r) => {
      const text = d && (d.findings[r.id] || (t.agents[r.id] || {}).note);
      if (text) put(r.id, 'think', String(text).replace(/[#*`]/g, '').slice(0, 420));
      updateMind(r.id);
    });
    $('blank').textContent = t.error ? 'This swarm stopped: ' + t.error : 'This swarm flew before recording began, so there are no pages to show. Its article has everything it found.';
    return;
  }
  play(t, d.recording, token);
}
function heading(t) {
  $('vTitle').textContent = name(t);
  $('vFacts').textContent = [about(t), view.live ? 'live' : STATUS[t.status], t.pages ? `${t.pages} pages read` : '', t.lessons ? `${t.lessons} lessons learned` : '', t.repo || ''].filter(Boolean).join(', ');
  $('vDossier').href = '#article-' + t.id;
  $('vDossier').hidden = t.status !== 'done';
  $('vBuild').href = '#build-' + t.id;
  $('vBuild').hidden = !t.build;
}

// Play a recording back at about ten times the speed, with the long waits taken out.
async function play(t, recording, token) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  view.slots = Array.from({ length: recording.browsers || 1 }, (_, index) => ({ index, agent: null, agentId: null, url: '', boxes: [] }));
  renderTabs();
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
      else if (type === 'agent') { view.agents[d.id] = d; updateMind(d.id); }
      else if (type === 'browser') {
        const s = { ...d, boxes: [] };
        view.slots[d.index] = s;
        follow(s);
        if (d.shot != null) showPicture(d.index, `/runs/${t.id}/${d.shot}.jpg`).then((ok) => { if (ok && view.slots[d.index] === s) s.boxes = d.boxes; });
      }
    }
    await sleep(6000);
    if (token !== view.token) return;
    for (const r of S.roles) view.agents[r.id] = { status: 'waiting' };
    renderMinds();
  }
}

// ---------- the browser, whole ----------
function renderTabs() {
  const box = $('tabs');
  box.hidden = view.slots.length < 2;
  box.replaceChildren(...view.slots.map((s) => {
    const b = el('button', s.agentId ? 'busy' : '', s.agentId ? crewName(s.agentId) : `browser ${s.index + 1}`);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(view.focus === s.index));
    b.onclick = () => { view.pinned = view.pinned && view.focus === s.index ? false : true; look(s.index); };
    return b;
  }));
  const s = view.slots[view.focus];
  $('addr').textContent = s && s.url && s.url !== 'about:blank' ? s.url.replace(/^https?:\/\//, '') : '';
}
function look(index) {
  view.focus = index;
  if (view.pics[index]) $('pic').src = view.pics[index]; else $('pic').removeAttribute('src');
  renderTabs();
}
// Keep the browser someone is using in view, unless a tab was picked by hand.
function follow(s) {
  const now = view.slots[view.focus];
  if (!view.pinned && s.agentId && s.index !== view.focus && !(now && now.agentId)) look(s.index);
  else renderTabs();
}
async function showPicture(index, url) {
  const next = new Image();
  next.src = url;
  try { await next.decode(); } catch { return false; }
  view.pics[index] = url;
  if (view.focus === index) {
    $('blank').textContent = '';
    $('pic').src = url;
    await $('pic').decode().catch(() => {});
  }
  return true;
}
// Live pictures: one in flight per browser; positions wait for the picture they were measured on.
const shots = {};
const shotOf = (i) => (shots[i] ??= { busy: false, again: false, shown: 0, waiting: null, url: '' });
async function loadShot(index) {
  const q = shotOf(index);
  if (!view.live || view.state === 'closed') return;
  if (q.busy) { q.again = true; return; }
  q.busy = true;
  try {
    const res = await fetch('/frame/' + index);
    if (res.ok && view.live) {
      const url = URL.createObjectURL(await res.blob());
      await showPicture(index, url);
      const old = q.url;
      q.url = url;
      if (old) setTimeout(() => URL.revokeObjectURL(old), 1000);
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
const FACE = document.querySelector('.top .bee svg');
function renderMinds() {
  view.wide = null;
  $('agents').replaceChildren(...S.roles.map((r) => {
    const box = el('button');
    box.type = 'button';
    const face = el('span', 'face');
    face.append(FACE.cloneNode(true), crewName(r.id).split('_')[0]);
    const text = el('span', 'say');
    const who = el('span', 'who');
    const status = el('span');
    who.append(el('b', null, `${crewName(r.id)}, ${r.name}`), status);
    const line = el('span', 'line');
    const out = el('span', 'out');
    text.append(who, line, out);
    box.append(face, text);
    box.onclick = () => { view.wide = view.wide === r.id ? null : r.id; S.roles.forEach((x) => updateMind(x.id)); };
    minds[r.id] = { box, status, out, line, last: '', open: null, role: r };
    return box;
  }));
  S.roles.forEach((r) => updateMind(r.id));
}
// The working agents open up to show what they write; clicking another one opens that instead.
function updateMind(id) {
  const m = minds[id];
  const a = view.agents[id];
  if (!m || !a) return;
  m.box.className = `agent ${a.status}${(view.wide ? view.wide === id : a.status === 'working') ? ' wide' : ''}`;
  m.box.setAttribute('aria-label', `${crewName(id)}, ${m.role.name}, ${a.status}`);
  m.status.textContent = a.status;
  m.line.textContent = m.last || m.role.job;
}
function speak(id, text) {
  minds[id].last = text;
  minds[id].line.textContent = text;
}
let pinned = false;
function setPin(on) {
  pinned = on;
  $('rail').classList.toggle('pinned', on);
  $('pin').setAttribute('aria-pressed', String(on));
  $('pin').textContent = on ? 'Let it close' : 'Keep open';
  try { localStorage.setItem('swarmRail', on ? '1' : ''); } catch { /* storage unavailable */ }
  layoutFly();
}
$('pin').onclick = (e) => { setPin(!pinned); e.currentTarget.blur(); };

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
  speak(id, m.open.textContent);
}
function addLog(l) {
  if (l.role === 'system') { $('now').textContent = l.text; return; }
  const m = minds[l.role];
  if (!m) return;
  if (l.kind === 'think' && m.open) { m.open.textContent = l.text; m.open = null; return; }
  m.open = null;
  put(l.role, l.kind, l.text);
  speak(l.role, l.text);
}

// ---------- the bees over the page ----------
// Eight named bees, one per agent, and a cloud of workers. The agent reading a page flies from
// one real link, heading or button to the next; nobody ever sits still.
const fly = $('fly');
const g = fly.getContext('2d');
const F = { w: 0, h: 0, crew: {}, workers: [], page: { x: 0, y: 0, w: 1, h: 1 } };
const BAR = 38; // window bar and borders
// Fit the whole browser window into the free space at the page's own proportions.
function layoutFly() {
  const desk = $('desk'), win = $('window'), pic = $('pic');
  if (!desk.offsetWidth) return;
  const ratio = pic.naturalWidth ? pic.naturalWidth / pic.naturalHeight : 16 / 9;
  if (innerWidth > 860) {
    const pad = desk.offsetWidth > 1300 ? 22 : 12;
    const roomW = desk.offsetWidth - (pinned ? 470 : 78) - pad * 2;
    const roomH = desk.offsetHeight - pad * 2 - BAR;
    const w = Math.round(Math.min(roomW, roomH * ratio));
    const h = Math.round(w / ratio);
    const x = Math.round(pad + (roomW - w) / 2), y = Math.round(pad + (roomH - h) / 2);
    Object.assign(win.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + BAR + 'px' });
    F.page = { x: x + 1, y: y + BAR - 1, w: w - 2, h };
    F.w = desk.offsetWidth - (pinned ? 470 : 78);
    F.h = desk.offsetHeight;
  } else {
    const w = desk.offsetWidth, h = Math.round(w / ratio);
    win.style.height = h + BAR + 'px';
    F.page = { x: 0, y: BAR - 1, w, h };
    F.w = w;
    F.h = h + BAR;
  }
  const d = Math.min(2, devicePixelRatio || 1);
  fly.style.width = F.w + 'px';
  fly.style.height = F.h + 'px';
  fly.width = Math.round(F.w * d);
  fly.height = Math.round(F.h * d);
  F.d = d;
}
$('pic').addEventListener('load', () => { const r = $('pic').naturalWidth / $('pic').naturalHeight; if (Math.abs(r - (F.page.w / F.page.h)) > 0.02) layoutFly(); });
function release() {
  layoutFly();
  const cx = F.w / 2, cy = F.h / 2;
  S.roles.forEach((r, i) => { F.crew[r.id] = { x: cx, y: cy, vx: Math.cos(i) * 9, vy: Math.sin(i * 2) * 9, a: i * 0.785 + 0.3, s: 0.8 + (i % 3) * 0.2, until: 0, pick: 0 }; });
  F.workers = Array.from({ length: innerWidth < 860 ? 18 : 38 }, () => ({ x: cx, y: cy, vx: (Math.random() - 0.5) * 20, vy: (Math.random() - 0.5) * 20, a: Math.random() * 6.283, s: 0.7 + Math.random() * 0.7, until: 0, pick: 0 }));
}
function spots() {
  const s = view.slots[view.focus];
  if (!s || !s.agentId || !s.boxes) return [];
  const { x, y, w, h } = F.page;
  return s.boxes.map((b) => ({ x: x + b.x * w, y: y + b.y * h, w: b.w * w, h: b.h * h, label: b.label, kind: b.kind })).filter((b) => b.w < w * 0.9);
}
const steer = (p, tx, ty, pull, drag) => {
  p.vx = (p.vx + (tx - p.x) * pull) * drag;
  p.vy = (p.vy + (ty - p.y) * pull) * drag;
  p.x += p.vx;
  p.y += p.vy;
};
function brackets(b, pad, len) {
  const x0 = b.x - pad, y0 = b.y - pad, x1 = b.x + b.w + pad, y1 = b.y + b.h + pad;
  g.beginPath();
  g.moveTo(x0, y0 + len); g.lineTo(x0, y0); g.lineTo(x0 + len, y0);
  g.moveTo(x1 - len, y0); g.lineTo(x1, y0); g.lineTo(x1, y0 + len);
  g.moveTo(x1, y1 - len); g.lineTo(x1, y1); g.lineTo(x1 - len, y1);
  g.moveTo(x0 + len, y1); g.lineTo(x0, y1); g.lineTo(x0, y1 - len);
  for (const [c, w] of [['#000', 4], ['#fff', 1.6]]) { g.strokeStyle = c; g.lineWidth = w; g.stroke(); }
}
function drawFly(now) {
  if (!F.w) return;
  const t = now / 1000;
  g.setTransform(F.d, 0, 0, F.d, 0, 0);
  g.clearRect(0, 0, F.w, F.h);
  const found = spots();
  const reader = (view.slots[view.focus] || {}).agentId;
  const lead = F.crew[reader];
  let landed = null;
  if (found.length && lead) {
    if (t > lead.until || lead.pick >= found.length) { lead.pick = (Math.random() * found.length) | 0; lead.until = t + 1.1 + Math.random() * 0.9; }
    landed = found[lead.pick];
  }
  if (landed) brackets(landed, 5, Math.min(12, landed.h / 2 + 3));

  // workers spread over everything found, hop between finds, or trail whoever is working
  const size = clamp(F.page.w / 80, 9, 18);
  for (const w of F.workers) {
    let tx, ty;
    if (t > w.until) { w.pick = Math.random(); w.until = t + 1.4 + Math.random() * 3.6; }
    if (found.length) {
      const b = found[(w.pick * found.length) | 0];
      tx = b.x + ((w.a * 7) % 1) * b.w + Math.sin(t * 3.1 * w.s + w.a * 5) * 13;
      ty = b.y + (w.a > 3.14 ? b.h + 5 : -5) + Math.cos(t * 3.7 * w.s + w.a * 3) * 11;
    } else {
      const q = t * 0.5 * w.s + w.a * 4;
      tx = F.w * (0.5 + 0.46 * Math.cos(q + w.pick * 2));
      ty = F.h * (0.5 + 0.44 * Math.sin(q * 1.37 + w.a));
    }
    if (STILL) { w.x = tx; w.y = ty; } else { steer(w, tx, ty, found.length ? 0.012 : 0.004, 0.9); w.vx += Math.cos(t * 13 * w.s + w.a * 9) * 0.35; w.vy += Math.sin(t * 15 * w.s + w.a * 6) * 0.35; }
    drawBee(g, w.x, w.y, size * w.s, t * 26 + w.a * 9, true);
  }

  // the crew
  const big = clamp(F.page.w / 25, 28, 56);
  g.font = `600 ${F.w < 700 ? 11 : 13}px "Geist Mono", monospace`;
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  const order = [...S.roles].sort((a, b) => ((view.agents[a.id] || {}).status === 'working') - ((view.agents[b.id] || {}).status === 'working'));
  for (const r of order) {
    const p = F.crew[r.id];
    if (!p) continue;
    const on = (view.agents[r.id] || {}).status === 'working';
    let tx, ty, pull = 0.006, drag = 0.9;
    if (r.id === reader && landed) {
      const right = landed.x + landed.w + big * 0.75 < F.w - 90;
      tx = right ? landed.x + landed.w + big * 0.62 : landed.x - big * 0.62;
      ty = landed.y + landed.h / 2;
      pull = 0.03;
      drag = 0.82;
    } else {
      const q = t * (on ? 0.62 : 0.26) * p.s + p.a * 3;
      tx = F.w * (0.5 + 0.42 * Math.cos(q + p.a) * Math.cos(q * 0.31));
      ty = F.h * (0.5 + 0.38 * Math.sin(q * 1.3 + p.a * 2));
    }
    ty += Math.sin(t * 3.2 + p.a * 5) * 7;
    tx += Math.cos(t * 2.3 + p.a * 7) * 6;
    if (STILL) { p.x = tx; p.y = ty; } else steer(p, tx, ty, pull, drag);
    p.x = clamp(p.x, big / 2, F.w - big / 2);
    p.y = clamp(p.y, big / 2, F.h - big / 2 - 14);
    const z = on ? big : big * 0.72;
    drawBee(g, p.x, p.y, z, t * (on ? 28 : 18) + p.a * 9, true);
    const label = crewName(r.id);
    const w = g.measureText(label).width + 12;
    const lx = clamp(p.x - w / 2, 4, F.w - w - 4), ly = p.y + z * 0.62;
    g.fillStyle = '#000';
    g.fillRect(lx - 1.5, ly - 1.5, w + 3, 22);
    g.fillStyle = on ? '#fff' : '#000';
    g.fillRect(lx, ly, w, 19);
    g.fillStyle = on ? '#000' : '#fff';
    g.fillText(label, lx + 6, ly + 10);
  }
}
function frame(now) {
  requestAnimationFrame(frame);
  if (STILL && now % 500 > 40) return;
  tickCounters();
  drawMap(now);
  if (view.state !== 'closed') drawFly(now);
  if (!$('database').hidden) drawWires();
}

// ---------- database ----------
const D = { data: null, by: new Map(), near: new Map(), kind: 'all', hot: null };
const KIND = { all: 'All', style: 'Style', interface: 'Interface', prompting: 'Prompting', mechanics: 'Mechanics', code: 'Code' };
const laneOf = (id) => ({ f: 'finds', s: 'finds', a: 'articles', b: 'builds' })[id[0]];
const hrefOf = (x) => (x.id[0] === 'a' ? '#article-' : x.id[0] === 'b' ? '#build-' : '#find-') + x.id.slice(2);
const runOf = (id) => S.tasks.find((t) => t.id === id);
const titleOf = (x) => { if (x.title) return x.title; const t = runOf(x.taskId); return t ? (x.id[0] === 'b' ? `A version of ${about(t)}` : `What we found on ${about(t)}`) : 'Untitled'; };
async function loadDatabase() {
  const d = await fetch('/api/database').then((r) => r.json()).catch(() => null);
  if (!d) return false;
  D.data = d;
  D.by = new Map([...d.finds, ...d.articles, ...d.builds].map((x) => [x.id, x]));
  D.near = new Map();
  const add = (a, b, why) => { if (!D.near.has(a)) D.near.set(a, []); D.near.get(a).push({ id: b, why }); };
  for (const l of d.links) { add(l.a, l.b, l.why); add(l.b, l.a, l.why); }
  return true;
}
async function showDatabase() {
  $('database').hidden = false;
  if (!(await loadDatabase())) { $('finds').replaceChildren(el('p', 'none', 'Could not load the database. Reload to try again.')); return; }
  renderDatabase();
}
function sheetBar(s) {
  const sw = el('div', 'swatches');
  s.background.forEach((c) => { const i = el('i'); i.style.background = c.v; i.style.flex = String(Math.max(0.05, c.share)); i.title = `${c.v}, ${Math.round(c.share * 100)}% of the area`; sw.append(i); });
  return sw;
}
function card(x) {
  const a = el('a', 'item');
  a.href = hrefOf(x);
  a.dataset.id = x.id;
  a.append(el('h3', null, titleOf(x)));
  if (x.sheet) a.append(sheetBar(x.sheet), el('p', null, x.sheet.fonts.map((f) => f.v).join(', ')));
  else if (x.live) {
    const box = el('div', 'shot');
    const f = el('iframe');
    f.setAttribute('sandbox', 'allow-scripts');
    f.loading = 'lazy';
    f.tabIndex = -1;
    f.title = 'Preview of ' + titleOf(x);
    f.src = '/builds/' + x.taskId;
    box.append(f);
    a.append(box);
  } else if (x.text) a.append(el('p', null, x.text));
  const t = runOf(x.taskId);
  const n = (D.near.get(x.id) || []).length;
  const meta = el('small');
  meta.append(el('span', null, laneOf(x.id) === 'finds' ? KIND[x.kind] : x.id[0] === 'b' ? (x.live ? 'working page' : 'plan only') : t ? name(t) : ''), el('span', null, `${n} ${n === 1 ? 'link' : 'links'}`));
  a.append(meta);
  a.onpointerenter = () => focusItem(x.id);
  a.onpointerleave = () => focusItem(null);
  a.onfocus = () => focusItem(x.id);
  a.onblur = () => focusItem(null);
  return a;
}
function renderDatabase() {
  const d = D.data;
  if (!d) return;
  const q = $('find').value.trim().toLowerCase();
  const hit = (x) => !q || `${titleOf(x)} ${x.text} ${x.sheet ? JSON.stringify(x.sheet) : ''}`.toLowerCase().includes(q);
  const fill = (lane, list, empty) => {
    $(lane).replaceChildren(...(list.length ? list.slice(0, 160).map(card) : [el('p', 'none', q ? 'Nothing matches that search.' : empty)]));
    const h = document.querySelector(`[data-lane=${lane}] h2`);
    h.replaceChildren(h.firstChild.textContent, el('span', null, String(list.length)));
  };
  $('kinds').replaceChildren(...Object.entries(KIND).map(([k, label]) => {
    const b = el('button', null, `${label} ${k === 'all' ? d.finds.length : d.finds.filter((x) => x.kind === k).length}`);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(D.kind === k));
    b.onclick = () => { D.kind = k; renderDatabase(); };
    return b;
  }));
  fill('finds', d.finds.filter((x) => (D.kind === 'all' || x.kind === D.kind) && hit(x)), 'No finds yet. Each swarm adds some when it lands.');
  fill('articles', d.articles.filter(hit), 'No articles yet. Every finished swarm writes one.');
  fill('builds', d.builds.filter(hit), 'No build outs yet. The next swarm makes one.');
  sizePreviews();
}
function sizePreviews() { document.querySelectorAll('.shot').forEach((b) => { b.firstChild.style.transform = `scale(${b.clientWidth / 1280})`; }); }
function focusItem(id) {
  D.hot = id;
  $('flow').classList.toggle('focus', !!id);
  const near = new Set((D.near.get(id) || []).map((n) => n.id));
  document.querySelectorAll('.item').forEach((n) => { n.classList.toggle('at', n.dataset.id === id); n.classList.toggle('near', near.has(n.dataset.id)); });
}
// Wires run between the cards that are on screen: solid for where something came from or went,
// dotted along the edge of a column for finds that resemble each other.
const wc = $('wires').getContext('2d');
function drawWires() {
  const flow = $('flow');
  const W = flow.clientWidth, H = flow.clientHeight, d = Math.min(2, devicePixelRatio || 1);
  if (wc.canvas.width !== Math.round(W * d) || wc.canvas.height !== Math.round(H * d)) { wc.canvas.width = Math.round(W * d); wc.canvas.height = Math.round(H * d); }
  wc.setTransform(d, 0, 0, d, 0, 0);
  wc.clearRect(0, 0, W, H);
  if (!D.data || innerWidth <= 860) return;
  const o = flow.getBoundingClientRect();
  const at = new Map();
  for (const lane of ['finds', 'articles', 'builds']) {
    const r = $(lane).getBoundingClientRect();
    for (const n of $(lane).children) {
      if (!n.dataset.id) continue;
      const b = n.getBoundingClientRect();
      const top = Math.max(b.top, r.top), bottom = Math.min(b.bottom, r.bottom);
      if (bottom - top > 14) at.set(n.dataset.id, { l: b.left - o.left, r: b.right - o.left, y: (top + bottom) / 2 - o.top });
    }
  }
  const beat = (performance.now() / 1000) % 1;
  for (const pass of [0, 1]) for (const l of D.data.links) {
    const lit = D.hot && (l.a === D.hot || l.b === D.hot);
    if (!!lit !== !!pass) continue;
    const a = at.get(l.a), b = at.get(l.b);
    if (!a || !b) continue;
    wc.strokeStyle = lit ? '#fff' : D.hot ? 'rgba(255,255,255,.1)' : 'rgba(255,255,255,.3)';
    wc.lineWidth = lit ? 2 : 1;
    wc.setLineDash(l.why === 'similar' ? [2, 5] : []);
    let c;
    if (laneOf(l.a) === laneOf(l.b)) {
      const bow = Math.min(34, 12 + Math.abs(a.y - b.y) * 0.08);
      c = [a.l, a.y, a.l - bow, a.y, b.l - bow, b.y, b.l, b.y];
    } else {
      const [p, q] = a.l < b.l ? [a, b] : [b, a];
      const mid = (q.l - p.r) * 0.5;
      c = [p.r, p.y, p.r + mid, p.y, q.l - mid, q.y, q.l, q.y];
    }
    wc.beginPath(); wc.moveTo(c[0], c[1]); wc.bezierCurveTo(c[2], c[3], c[4], c[5], c[6], c[7]); wc.stroke();
    wc.setLineDash([]);
    if (lit && !STILL) { const u = 1 - beat; const f = (i) => u * u * u * c[i] + 3 * u * u * beat * c[i + 2] + 3 * u * beat * beat * c[i + 4] + beat ** 3 * c[i + 6]; drawBee(wc, f(0), f(1), 17, performance.now() / 40, true); }
  }
}
$('find').addEventListener('input', renderDatabase);
$('download').addEventListener('click', async () => {
  const res = await fetch('/api/dataset', { headers: { 'x-admin-key': $('key').value } }).catch(() => null);
  if (!res || !res.ok) { $('download').textContent = 'Enter your summon key on the home page first'; return; }
  const a = el('a');
  a.href = URL.createObjectURL(await res.blob());
  a.download = 'swarm-dataset.jsonl';
  a.click();
  $('download').textContent = 'Download';
});

// ---------- the reader: one find, article or build out, with everything wired to it ----------
async function openReader(kind, id) {
  $('dossier').hidden = false;
  const meta = $('dMeta');
  const body = $('dBody');
  meta.replaceChildren();
  body.replaceChildren();
  body.scrollTop = 0;
  $('dTitle').textContent = 'Opening';
  await loadDatabase();
  const key = kind === 'article' ? 'a-' + id : kind === 'build' ? 'b-' + id : D.by.has('f-' + id) ? 'f-' + id : 's-' + id;
  const x = D.by.get(key);
  const run = x && x.taskId ? runOf(x.taskId) : null;
  const add = (text, href, out) => { const li = el('li'); if (href) { const a = el('a', null, text); a.href = href; if (out) { a.target = '_blank'; a.rel = 'noopener noreferrer'; } li.append(a); } else li.textContent = text; meta.append(li); };
  if (!x) { $('dTitle').textContent = 'That is not in the database'; return; }
  $('dTitle').textContent = titleOf(x);
  const doc = el('div', 'doc');
  if (kind === 'find') {
    add(KIND[x.kind] + (x.sheet ? ', measured from the page' : ''));
    if (x.sheet) {
      const s = x.sheet;
      const dl = el('dl', 'spec');
      const row = (k, v) => v && dl.append(el('dt', null, k), el('dd', null, v));
      row('Surfaces', s.background.map((c) => `${c.v} ${Math.round(c.share * 100)}%`).join(', '));
      row('Text', s.text.map((c) => c.v).join(', '));
      row('Typefaces', s.fonts.map((f) => f.v).join(', '));
      row('Sizes', s.sizes.map((f) => f.v).join(', '));
      row('Corners', s.radii.length ? s.radii.map((f) => f.v).join(', ') : 'square');
      doc.append(sheetBar(s), dl);
    } else doc.innerHTML = md(x.text);
  }
  if (run) add(name(run), '#run-' + run.id);
  if (kind !== 'find') {
    const t = await fetch('/api/tasks/' + id).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!t) { doc.append(el('p', null, 'Could not load this one. Reload to try again.')); body.append(doc); return; }
    if (t.repo) add(`${t.repo}${t.repoLicence ? ` (${t.repoLicence})` : ''}`, 'https://github.com/' + t.repo, true);
    if (t.fork) add('fork: ' + t.fork, 'https://github.com/' + t.fork, true);
    if (kind === 'build') {
      if (x.live) {
        add('open full page', '/builds/' + id, true);
        const f = el('iframe', 'live');
        f.setAttribute('sandbox', 'allow-scripts');
        f.title = titleOf(x);
        f.src = '/builds/' + id;
        body.append(f);
      }
      doc.innerHTML = md((t.findings.builder || 'No plan was kept.').replace(/^#\s+.*\n/, ''));
    } else {
      if (/^https?:\/\//.test(t.target)) add('open the original', t.target, true);
      doc.innerHTML = md((t.dossier || '').replace(/^#\s+.*\n/, ''));
    }
    body.append(doc);
    const have = kind === 'article' ? S.roles.filter((r) => t.findings[r.id]) : [];
    if (have.length) body.append(el('h2', 'found', 'What each agent wrote'));
    for (const r of have) {
      const d = el('details');
      const sum = el('summary');
      sum.append(el('span', null, `${crewName(r.id)} ${r.name}`), el('span', null, (t.agents[r.id] || {}).status || ''));
      const inner = el('div', 'doc');
      inner.innerHTML = md(t.findings[r.id]);
      d.append(sum, inner);
      body.append(d);
    }
  } else body.append(doc);
  const wired = el('div', 'wired');
  const seen = new Set();
  const list = (D.near.get(key) || []).filter((n) => !seen.has(n.id) && seen.add(n.id));
  const mine = laneOf(key);
  for (const [lane, label] of [['finds', 'finds'], ['articles', 'articles'], ['builds', 'build outs']]) {
    const some = list.filter((n) => laneOf(n.id) === lane);
    if (!some.length) continue;
    wired.append(el('h2', null, lane === mine ? `Similar ${label}` : label[0].toUpperCase() + label.slice(1) + ' linked to this'));
    for (const n of some) {
      const y = D.by.get(n.id);
      const a = el('a');
      a.href = hrefOf(y);
      a.append(el('span', null, titleOf(y)), el('span', null, y.kind ? KIND[y.kind] : n.why));
      wired.append(a);
    }
  }
  if (wired.children.length) body.append(wired);
}

// ---------- where we are ----------
let base = ''; // the page the reader closes back to
function route() {
  const [, page, id] = location.hash.match(/^#(run|article|build|find|database)(?:-([a-f0-9]+))?$/) || [];
  const reading = page === 'article' || page === 'build' || page === 'find';
  if (!reading) base = page === 'run' || page === 'database' ? location.hash : '';
  else if (!base) base = '#database';
  $('close').href = base || '#';
  $('dossier').hidden = !reading;
  const under = reading ? base : location.hash;
  if (under === '#database') { if ($('database').hidden || !reading) showDatabase(); } else $('database').hidden = true;
  if (under.startsWith('#run-')) dive(under.slice(5), 'open'); else surface();
  if (reading) openReader(page, id);
}
addEventListener('hashchange', route);
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('dossier').hidden) location.hash = base;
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
      body: JSON.stringify({ target: $('target').value, note: $('note').value}),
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
  agent(a) { S.agents[a.id] = a; if (view.live && a.taskId === view.id) { view.agents[a.id] = a; updateMind(a.id); } },
  task(t) {
    const i = S.tasks.findIndex((x) => x.id === t.id);
    if (i >= 0) S.tasks[i] = t; else S.tasks.push(t);
    renderTasks();
    if (view.id !== t.id || view.state === 'closed') return;
    if (t.status === 'running' && !view.live) loadView(t); // it has just started
    else if (t.status !== 'running') { view.live = false; view.slots = view.slots.map((s) => ({ ...s, agentId: null, boxes: [] })); renderTabs(); }
    heading(t);
  },
  browser(s) {
    S.slots[s.index] = s;
    if (!view.live) return;
    const mine = { ...s, boxes: [] };
    view.slots[s.index] = mine;
    if (s.boxes.length) { shotOf(s.index).waiting = { n: s.n, boxes: s.boxes }; settle(s.index); }
    follow(mine);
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
  makeSeats(BEES);
  layoutMap();
  new ResizeObserver(layoutMap).observe(map);
  try { if (localStorage.getItem('swarmRail')) setPin(true); } catch { /* storage unavailable */ }
  new ResizeObserver(layoutFly).observe($('desk'));
  new ResizeObserver(sizePreviews).observe($('flow'));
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
