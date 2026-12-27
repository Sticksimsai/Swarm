// The picture shown when a swarm's link is shared: SWARM in dots, its number, and bees. Drawn here in
// plain code, so it costs no browser. It never hints at what the swarm is looking into.
import fs from 'node:fs';
import zlib from 'node:zlib';

const LETTERS = JSON.parse(fs.readFileSync(new URL('./lettering.json', import.meta.url), 'utf8'));
const BEE = 'M167 0H211V46H167zM371 0H415V46H371zM211 46H257V117H211zM325 46H371V117H325zM189 117H393V140H189zM167 140H415V163H167zM167 163H415V176H167zM167 176H220V186H167zM264 176H318V186H264zM362 176H415V186H362zM167 186H220V208H167zM265 186H318V208H265zM362 186H415V208H362zM167 208H220V219H167zM265 208H318V219H265zM362 208H415V219H362zM167 219H415V231H167zM167 231H415V253H167zM167 253H190V298H167zM213 253H370V298H213zM392 253H415V298H392zM167 343H415V366H167zM167 366H415V388H167zM167 388H415V396H167zM199 441H383V470H199zM232 470H350V496H232zM263 496H320V540H263zM55 163H121V176H55zM460 163H527V176H460zM55 176H121V186H55zM460 176H527V186H460zM33 186H144V208H33zM438 186H549V208H438zM0 208H144V219H0zM438 208H582V219H438zM0 219H144V231H0zM438 219H583V231H438zM0 231H167V253H0zM415 231H582V253H415zM0 253H167V298H0zM415 253H582V298H415zM0 298H167V321H0zM415 298H582V321H415zM33 321H167V343H33zM415 321H549V343H415zM55 343H145V366H55zM437 343H527V366H437zM77 366H122V388H77zM460 366H505V388H460z'
  .match(/M[^Mz]+z/g).map((s) => { const [x0, y0, x1, y1] = /M(\d+) (\d+)H(\d+)V(\d+)/.exec(s).slice(1).map(Number); return [x0, y0, x1, y1]; });
const W = 1200, H = 630;

function dot(px, x, y, r, tone) {
  for (let j = Math.max(0, Math.floor(y - r - 1)); j <= Math.min(H - 1, y + r + 1); j++) for (let i = Math.max(0, Math.floor(x - r - 1)); i <= Math.min(W - 1, x + r + 1); i++) {
    const cover = Math.min(1, Math.max(0, r + 0.5 - Math.hypot(i + 0.5 - x, j + 0.5 - y)));
    const k = j * W + i;
    if (cover) px[k] = Math.max(px[k], Math.round(tone * cover));
  }
}
function box(px, x0, y0, x1, y1, tone) {
  for (let j = Math.max(0, Math.round(y0)); j < Math.min(H, Math.round(y1)); j++) px.fill(tone, j * W + Math.max(0, Math.round(x0)), j * W + Math.min(W, Math.round(x1)));
}
function bee(px, x, y, size) {
  const s = size / 583, ox = x - size / 2, oy = y - (540 * s) / 2, edge = Math.max(2, size * 0.05);
  for (const [a, b, c, d] of BEE) box(px, ox + a * s - edge, oy + b * s - edge, ox + c * s + edge, oy + d * s + edge, 0);
  for (const [a, b, c, d] of BEE) box(px, ox + a * s, oy + b * s, ox + c * s, oy + d * s, 255);
}

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body) >>> 0, body.length + 4);
  return out;
};
function png(px) {
  const raw = Buffer.alloc((W + 1) * H);
  for (let y = 0; y < H; y++) px.copy(raw, y * (W + 1) + 1, y * W, (y + 1) * W);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head[8] = 8; // 8-bit grey
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 8 })), chunk('IEND', Buffer.alloc(0))]);
}

const made = new Map();
export function card(number) {
  const label = number ? 'v' + number : '';
  if (made.has(label)) return made.get(label);
  let seed = (number || 1) * 7919 + 13;
  const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  r(); r();
  const px = Buffer.alloc(W * H);
  // the flock around the letters, denser towards them
  for (let i = 0; i < 620; i++) { const a = r() * 6.283, d = 0.8 + r() * 0.75; dot(px, W / 2 + Math.cos(a) * 560 * d, H / 2 + Math.sin(a) * 270 * d, 0.8 + r() * 1.3, 90 + r() * 120); }
  const lay = (name, x, y, k = 1) => { const g = LETTERS[name]; for (let i = 0; i < g.pts.length; i += 2) dot(px, x + g.pts[i] * k, y + g.pts[i + 1] * k, 1.7 + r() * 0.75, 190 + r() * 65); return g.w * k; };
  const size = 0.9, top = label ? 42 : 158;
  lay('SWARM', (W - LETTERS.SWARM.w * size) / 2, top, size);
  const near = [];
  const place = (x, y, s) => { near.push([x, y, s]); bee(px, x, y, s); };
  if (label) {
    const chars = [...label], gap = -2;
    const wide = chars.reduce((a, c) => a + LETTERS[c].w + gap, -gap), big = 150;
    let x = (W - wide - big - 26) / 2;
    place(x + big / 2, 478, big);
    x += big + 26;
    for (const c of chars) x += lay(c, x, 378) + gap;
  }
  for (let i = 0, tries = 0; i < 26 && tries < 400; tries++) {
    const x = 40 + r() * (W - 80), y = 34 + r() * (H - 68), s = 24 + r() * 26;
    const onNumber = label && x > 330 && x < 870 && y > 372;
    if (onNumber || near.some(([a, b, c]) => Math.hypot(a - x, b - y) < (c + s) * 0.75)) continue;
    place(x, y, s); i++;
  }
  const out = png(px);
  if (made.size > 60) made.delete(made.keys().next().value);
  made.set(label, out);
  return out;
}
