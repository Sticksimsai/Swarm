// Changing the original project's own code in the fork. The agent only proposes edits, which are held
// in memory; the server decides what is allowed and commits the lot, once, to a branch of its own.
// Nothing here is ever run: a syntax check only reads the file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import * as github from './github.js';

const MAX_FILES = 14, MAX_FILE = 200_000, MAX_NEW = 400_000;
// Files that decide what gets installed or run on somebody's machine, or hold secrets, stay as they are.
const OFF_LIMITS = [
  /(^|\/)\.git/i, /(^|\/)\.(circleci|husky|buildkite|devcontainer|vscode|idea)\//i, /(^|\/)(\.gitlab-ci|\.travis|azure-pipelines|bitbucket-pipelines|appveyor)[^/]*$/i, /(^|\/)jenkinsfile$/i,
  /(^|\/)\.env/i, /(^|\/)\.(npmrc|yarnrc|pnpmfile|pypirc|netrc)/i, /\.(pem|key|p12|pfx|keystore)$/i, /(^|\/)\.pre-commit/i,
  /(^|\/)(package|composer|deno|bun)[^/]*\.(json|lock|yaml|jsonc)$/i, /\.lock$/i, /(^|\/)(pnpm-|yarn|bun\.lockb|go\.(mod|sum)|cargo\.toml|pyproject\.toml|setup\.(py|cfg)|pipfile|gemfile|requirements[^/]*\.txt|build\.rs|foundry\.toml)/i,
  /(^|\/)(dockerfile|makefile|justfile|procfile|rakefile)[^/]*$/i, /\.(sh|bash|ps1|bat|cmd|gradle|kts)$/i,
  /\.config\.[cm]?[jt]sx?$/i, /(^|\/)(gruntfile|gulpfile|conftest|setupTests)[^/]*$/i,
  /(^|\/)(licen[cs]e|copying|notice)[^/]*$/i, /^swarm\/v\d+\//i,
];
const clean = (p) => {
  const s = String(p || '').trim().replace(/^\.?\/+/, '');
  if (!s || s.length > 240 || /(^|\/)\.\.?(\/|$)|[\\\0-\x1f]|\/\//.test(s)) throw new Error('Bad path');
  return s;
};
const SECRET = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{30,}|\bsk-[A-Za-z0-9_-]{24,}|\bAKIA[0-9A-Z]{16}\b/;

function parses(file, text) {
  if (/\.json$/i.test(file)) { try { JSON.parse(text); return Promise.resolve(null); } catch (e) { return Promise.resolve(e.message); } }
  if (!/\.(js|mjs|cjs)$/i.test(file)) return Promise.resolve(null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-check-'));
  const f = path.join(dir, /\.cjs$/i.test(file) || !/^\s*(import|export)\b/m.test(text) ? 'x.cjs' : 'x.mjs');
  fs.writeFileSync(f, text);
  return new Promise((done) => execFile(process.execPath, ['--check', f], { timeout: 8000, cwd: dir, env: {} }, (e, _out, err) => {
    fs.rmSync(dir, { recursive: true, force: true });
    done(e ? (String(err).match(/^\w*Error: .*/m) || ['It does not parse'])[0] : null);
  }));
}

export async function openCode(fork) {
  const base = await github.forkHead(fork);
  const tree = new Map(base.files.map((f) => [f.path, f]));
  const read = new Map(), changed = new Map();
  const original = async (p) => {
    if (!tree.has(p)) return null;
    if (tree.get(p).size > MAX_FILE) throw new Error('That file is too large to change');
    if (!read.has(p)) read.set(p, await github.blob(fork, tree.get(p).sha));
    return read.get(p);
  };
  const now = async (p) => (changed.has(p) ? changed.get(p) : original(p));
  const stage = async (p, text) => {
    if (OFF_LIMITS.some((re) => re.test(p))) throw new Error(`${p} is off limits: the swarm does not change dependencies, scripts, build settings, licences or secrets`);
    if (tree.has(p) && tree.get(p).mode !== '100644') throw new Error(`${p} is a program or a link, so it is left as it is`);
    if (!changed.has(p) && changed.size >= MAX_FILES) throw new Error(`Only ${MAX_FILES} files can change in one go`);
    if (Buffer.byteLength(text) > MAX_FILE || [...changed].reduce((n, [k, v]) => n + (k === p ? 0 : v.length), text.length) > MAX_NEW) throw new Error('That is too much code for one change');
    const before = await original(p);
    if (SECRET.test(text) && !SECRET.test(before || '')) throw new Error('That looks like it holds a secret key');
    if (before === text) { changed.delete(p); return 'Same as the original, so nothing to change'; }
    changed.set(p, text);
    const wrong = await parses(p, text);
    if (wrong && !(before && (await parses(p, before)))) return `Saved, but it no longer parses: ${wrong}. Fix it.`;
    return 'Saved';
  };
  return {
    changed,
    broken: async () => { const bad = []; for (const [p, text] of changed) { const b = await original(p); if ((await parses(p, text)) && !(b && (await parses(p, b)))) bad.push(p); } return bad; },
    handlers: {
      code_files: async ({ folder, contains }) => {
        const at = folder ? clean(folder).replace(/\/?$/, '/') : '', word = String(contains || '').toLowerCase();
        const all = [...tree.values()].filter((f) => f.path.startsWith(at) && f.path.toLowerCase().includes(word) && !/(^|\/)(node_modules|dist|vendor)\//.test(f.path));
        return all.slice(0, 260).map((f) => `${f.path} (${f.size})`).join('\n') + (all.length > 260 ? `\n... and ${all.length - 260} more. Name a folder to narrow it.` : '') || 'No files there';
      },
      code_read: async ({ path: p, from_line }) => {
        const text = await now(clean(p));
        if (text == null) throw new Error('There is no such file');
        if (text.includes('\0')) throw new Error('That is not a text file');
        const lines = text.split('\n'), from = Math.max(1, Number(from_line) || 1);
        let out = '', i = from - 1;
        while (i < lines.length && out.length + lines[i].length < 11_000) out += lines[i++] + '\n';
        if (i === from - 1 && i < lines.length) out = lines[i++].slice(0, 11_000);
        return i < lines.length ? `${out}[lines ${from} to ${i} of ${lines.length}; read on with from_line ${i + 1}]` : out;
      },
      code_edit: async ({ path: p, edits }) => {
        const file = clean(p);
        let text = await now(file);
        if (text == null) throw new Error('There is no such file. Use code_write to make a new one.');
        const missed = [];
        for (const [i, e] of (Array.isArray(edits) ? edits : []).entries()) {
          const n = e && e.find ? text.split(e.find).length - 1 : 0;
          if (n === 1) text = text.replace(e.find, () => String(e.replace ?? ''));
          else missed.push(`edit ${i + 1} was not made: its text appears ${n} times`);
        }
        return [await stage(file, text), ...missed].join('. ');
      },
      code_write: async ({ path: p, content }) => stage(clean(p), String(content ?? '')),
      code_undo: async ({ path: p }) => (changed.delete(clean(p)) ? 'Back to the original' : 'That file was not changed'),
    },
    commit: (branch, message) => github.commitAll(fork, base, branch, message, [...changed].map(([p, content]) => ({ path: p, content }))),
  };
}
