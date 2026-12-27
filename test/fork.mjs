// Forking end to end against a stand-in for GitHub, with several swarms asked for at once. Usage: node test/fork.mjs
import http from 'node:http';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
let fail = 0;
const check = (name, ok, extra = '') => { console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : extra); if (!ok) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const repos = { 'ann/open': 'mit-0', 'bob/closed': null, 'hive/own': 'mit' };
const forks = [], commits = [], trees = [], made = [], refs = [];
const b64 = (s) => Buffer.from(s).toString('base64');
const FILES = { 'app.js': 'const score = 0;\nconsole.log(score);\n', 'package.json': '{"name":"open"}' };
let notReady = 2; // a fresh fork is not there straight away
const gh = http.createServer(async (q, r) => {
  let body = ''; for await (const c of q) body += c;
  const send = (code, j) => r.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(j));
  if (q.headers.authorization !== 'Bearer gh-test-token') return send(401, { message: 'Bad credentials' });
  const p = q.url.split('?')[0];
  if (p === '/user') return send(200, { login: 'hive' });
  const [, owner, name, rest] = /^\/repos\/([^/]+)\/([^/]+)(?:\/(.*))?$/.exec(p) || [];
  const full = `${owner}/${name}`;
  if (rest === 'forks' && q.method === 'POST') { forks.push(full); return send(202, { full_name: 'hive/' + name, fork: owner !== 'hive', html_url: 'x', default_branch: 'main' }); }
  if (rest && rest.startsWith('contents/')) {
    if (q.method !== 'PUT') return send(404, { message: 'Not Found' });
    if (notReady-- > 0) return send(404, { message: 'Not Found' });
    commits.push({ repo: full, path: rest.slice(9), text: Buffer.from(JSON.parse(body).content, 'base64').toString() });
    return send(201, { content: { html_url: 'x' } });
  }
  if (owner === 'hive' && name === 'open') {
    if (!rest) return send(200, { full_name: full, default_branch: 'main' });
    if (rest === 'merge-upstream') return send(200, {});
    if (rest === 'git/ref/heads/main') return send(200, { object: { sha: 'c0' } });
    if (rest === 'git/commits/c0') return send(200, { tree: { sha: 't0' } });
    if (rest === 'git/trees/t0') return send(200, { tree: Object.keys(FILES).map((f) => ({ path: f, type: 'blob', mode: '100644', sha: 'b-' + f, size: FILES[f].length })) });
    if (rest.startsWith('git/blobs/b-')) return send(200, { content: b64(FILES[rest.slice(12)]) });
    if (rest === 'git/trees') { trees.push(JSON.parse(body)); return send(201, { sha: 't1' }); }
    if (rest === 'git/commits') { made.push(JSON.parse(body)); return send(201, { sha: 'c1' }); }
    if (rest === 'git/refs') { refs.push(JSON.parse(body)); return send(201, {}); }
  }
  if (!rest && full in repos) return send(200, { full_name: full, license: repos[full] && { key: repos[full], spdx_id: repos[full].toUpperCase() }, default_branch: 'main', owner: { type: 'User' } });
  send(404, { message: 'Not Found' });
}).listen(4051);
const env = { ...process.env, PORT: '4050', DATA_DIR: '/tmp/swarm-fork-data', SWARM_MOCK: '1', BROWSERS: '1', ADMIN_KEY: 'k', PUBLIC_URL: 'https://swarm.test', GITHUB_API_BASE: 'http://localhost:4051', GITHUB_TOKEN: 'gh-test-token', FORK_ENABLED: '1', CHROME_PATH: process.env.CHROME_PATH || '/usr/bin/google-chrome' };
fs.rmSync(env.DATA_DIR, { recursive: true, force: true });
const server = spawn('node', ['server/index.js'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
let out = ''; server.stdout.on('data', (d) => { out += d; });
const site = 'http://localhost:4050';
const state = async () => (await fetch(site + '/api/state')).json();
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(site + '/healthz')).ok) break; } catch { /* not up yet */ } await sleep(250); }
  await sleep(500);
  check('it says whose account forks go to', out.includes('[github] forks go to hive'), out);
  await Promise.all(Object.keys(repos).map((r) => fetch(site + '/api/summon', { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-key': 'k' }, body: JSON.stringify({ target: 'https://github.com/' + r, note: r === 'ann/open' ? 'fork this but add a leaderboard for @ann' : '' }) })));
  await sleep(600);
  let s = await state();
  check('three at once: one flies, two wait their turn', s.tasks.filter((t) => t.status === 'running').length === 1 && s.tasks.filter((t) => t.status === 'queued').length === 2, JSON.stringify(s.tasks.map((t) => t.status)));
  let most = 0;
  for (let i = 0; i < 400; i++) { await sleep(500); s = await state(); most = Math.max(most, s.tasks.filter((t) => t.status === 'running').length); if (s.tasks.every((t) => t.finishedAt)) break; }
  check('all three land, one at a time', most === 1 && s.tasks.length === 3 && s.tasks.every((t) => t.status === 'done'), JSON.stringify(s.tasks.map((t) => [t.status, t.error])));
  const by = (r) => s.tasks.find((t) => t.target.endsWith(r));
  const a = by('ann/open'), dir = `swarm/v${a.seq + 1}/`;
  check('an open project is forked', a.fork === 'hive/open' && a.agents.forker.status === 'done', JSON.stringify(a.agents.forker));
  check('our version is committed into its own folder', commits.length === 2 && commits.every((c) => c.repo === 'hive/open' && c.path.startsWith(dir)) && commits[0].path === dir + 'index.html' && commits[0].text.includes('Scripted build'), JSON.stringify(commits.map((c) => [c.repo, c.path])));
  check('with a page crediting the original', commits[1]?.text.includes('github.com/ann/open') && commits[1].text.includes(`https://swarm.test/v${a.seq + 1}`));
  check('a project with no open licence is left alone', !by('bob/closed').fork && !forks.includes('bob/closed') && /no open licence/.test(by('bob/closed').agents.forker.note), JSON.stringify(by('bob/closed').agents.forker));
  check('its own repositories are never written to', !by('hive/own').fork && by('hive/own').agents.forker.status === 'failed' && by('hive/own').build);
  check('the request is worked into the original code, on its own branch', refs.length === 1 && refs[0].ref === `refs/heads/swarm/v${a.seq + 1}` && made[0].parents[0] === 'c0' && trees[0].base_tree === 't0' && trees[0].tree.find((f) => f.path === 'app.js').content.includes('const leaderboard') && trees[0].tree.some((f) => f.path === 'leaderboard.js'), JSON.stringify([refs, made, trees]));
  check('files that decide what gets installed are left alone', trees[0].tree.length === 2 && !trees[0].tree.some((f) => f.path === 'package.json'));
  check('the commit says it is untested and tags nobody', /not run or tested/.test(made[0].message) && !made[0].message.includes('@'), made[0].message);
  check('the site links to the changes', a.changes?.branch === `swarm/v${a.seq + 1}` && a.changes.base === 'main' && a.changes.files === 2);
  const { openCode } = await (async () => { process.env.GITHUB_API_BASE = env.GITHUB_API_BASE; process.env.GITHUB_TOKEN = env.GITHUB_TOKEN; process.env.FORK_ENABLED = '1'; return import('../server/code.js'); })();
  const code = await openCode('hive/open');
  const refused = [];
  for (const p of ['.github/workflows/x.yml', '../x.js', 'a/../../x', '.env', 'package-lock.json', 'web/package.json', 'install.sh', 'LICENSE', 'Dockerfile', '.npmrc', 'vite.config.ts', 'requirements.txt', 'Cargo.toml', '.husky/pre-commit', 'swarm/v1/index.html']) try { await code.handlers.code_write({ path: p, content: 'x' }); refused.push(p); } catch { /* as it should be */ }
  check('risky paths are all refused', refused.length === 0 && code.changed.size === 0, refused.join());
  await code.handlers.code_write({ path: 'new.js', content: 'const a = ;' });
  check('code that does not parse is caught', (await code.broken()).join() === 'new.js');
  check('a branch that is not ours is never written', await code.commit('main', 'x').then(() => false, () => true));
  const all = JSON.stringify(s) + JSON.stringify(await (await fetch(`${site}/api/tasks/${a.id}`)).json()) + out;
  check('the token never reaches the site or the logs', !all.includes('gh-test-token'));
} finally { server.kill(); gh.close(); }
console.log(fail ? `${fail} failed` : 'all passed');
process.exit(fail ? 1 : 0);
