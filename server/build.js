// Build outs: single pages the Builder writes. They always run sealed (their own origin, no
// network), with a shelf of open-licensed typefaces they can use by name.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDir } from './store.js';

const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'fonts', 'build');
export const FONTS = [
  { name: 'Bricolage Grotesque', file: 'bricolage-grotesque', weight: '200 800', stretch: '75% 100%', feel: 'quirky, warm display and text sans' },
  { name: 'Archivo', file: 'archivo', weight: '100 900', stretch: '62% 125%', feel: 'sturdy sans from extra narrow to extra wide' },
  { name: 'Anybody', file: 'anybody', weight: '100 900', stretch: '50% 150%', feel: 'squarish, elastic display, very wide or very narrow' },
  { name: 'Hanken Grotesk', file: 'hanken-grotesk', weight: '100 900', feel: 'quiet, clear interface sans' },
  { name: 'Figtree', file: 'figtree', weight: '300 900', feel: 'friendly geometric interface sans' },
  { name: 'Rubik', file: 'rubik', weight: '300 900', feel: 'soft-cornered, playful, good in games' },
  { name: 'Syne', file: 'syne', weight: '400 800', feel: 'odd, wide, art-school display' },
  { name: 'Big Shoulders Display', file: 'big-shoulders-display', weight: '100 900', feel: 'tall condensed posters and scoreboards' },
  { name: 'Fraunces', file: 'fraunces', weight: '100 900', feel: 'soft old-style display serif' },
  { name: 'Playfair', file: 'playfair', weight: '300 900', feel: 'high-contrast editorial serif' },
  { name: 'Newsreader', file: 'newsreader', weight: '200 800', feel: 'reading serif' },
  { name: 'Instrument Serif', file: 'instrument-serif', weight: '400', feel: 'narrow elegant display serif' },
  { name: 'Young Serif', file: 'young-serif', weight: '400', feel: 'heavy, characterful display serif' },
  { name: 'Martian Mono', file: 'martian-mono', weight: '100 800', stretch: '75% 112.5%', feel: 'technical monospace with range' },
  { name: 'Silkscreen', file: 'silkscreen', weight: '400', feel: 'pixel lettering' },
];
const FACES = `<style>${FONTS.map((f) => `@font-face{font-family:'${f.name}';src:url(/fonts/build/${f.file}.woff2) format('woff2');font-weight:${f.weight};${f.stretch ? `font-stretch:${f.stretch};` : ''}font-display:swap}`).join('')}</style>`;

export const HEADERS = {
  'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src 'self' data:; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
};
export const dress = (html) => (/<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + FACES) : html.replace(/^(\s*<!doctype[^>]*>)?/i, (m) => m + FACES));
export function fontFile(pathname) {
  const f = FONTS.find((x) => pathname === `/fonts/build/${x.file}.woff2`);
  return f ? fs.readFileSync(path.join(FONT_DIR, f.file + '.woff2')) : null;
}

// Work happens on a draft; what visitors see only changes once the Builder is finished.
const at = (id, name) => path.join(runDir(id), name);
export const readBuild = (id) => fs.readFileSync(at(id, 'build.html'), 'utf8');
export function readDraft(id) { try { return fs.readFileSync(at(id, 'draft.html'), 'utf8'); } catch { return null; } }
export function writeDraft(id, html) {
  if (!/<\/html>\s*$/i.test(html)) throw new Error('The document is cut short: it must end with </html>.');
  if (Buffer.byteLength(html) > 160_000) throw new Error('Too large. Keep the whole page under 120 KB.');
  fs.mkdirSync(runDir(id), { recursive: true });
  fs.writeFileSync(at(id, 'draft.html'), html);
}
export const dropDraft = (id) => fs.rmSync(at(id, 'draft.html'), { force: true });
export function releaseDraft(id) {
  if (!fs.existsSync(at(id, 'draft.html'))) return false;
  fs.renameSync(at(id, 'draft.html'), at(id, 'build.html'));
  return true;
}
