// GitHub API helpers. Reading works without a token (low rate limit); forking and
// writing need GITHUB_TOKEN and FORK_ENABLED=1.
const TOKEN = (process.env.GITHUB_TOKEN || '').trim();
const API = process.env.GITHUB_API_BASE || 'https://api.github.com';
export const forkEnabled = !!TOKEN && process.env.FORK_ENABLED === '1';
const FORK_ORG = process.env.GITHUB_FORK_ORG || '';

// Licences that allow modifying and redistributing the code.
export const OPEN_LICENCES = new Set([
  'mit', 'mit-0', 'zlib', 'bsl-1.0', 'wtfpl', 'epl-2.0', 'eupl-1.2', 'artistic-2.0', 'bsd-3-clause-clear', 'bsd-4-clause', 'ncsa', 'postgresql', 'apache-2.0', 'bsd-2-clause', 'bsd-3-clause', 'isc', 'mpl-2.0', 'unlicense', '0bsd', 'cc0-1.0',
  'gpl-2.0', 'gpl-3.0', 'agpl-3.0', 'lgpl-2.1', 'lgpl-3.0',
]);

const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
export function cleanRepo(input) {
  if (!input) return null;
  let s = String(input).trim().replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/\.git$/, '').replace(/\/+$/, '');
  s = s.split('/').slice(0, 2).join('/');
  return REPO_RE.test(s) ? s : null;
}

export async function gh(path, { method = 'GET', body } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'swarm-agents',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON */
  }
  if (!res.ok) {
    const err = new Error(`GitHub ${res.status}: ${(json && json.message) || text.slice(0, 120)}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

const enc = (p) => String(p || '').split('/').filter(Boolean).map(encodeURIComponent).join('/');

export async function repoInfo(repo) {
  const r = await gh(`/repos/${repo}`);
  const [langs, commits, readme] = await Promise.all([
    gh(`/repos/${repo}/languages`).catch(() => ({})),
    gh(`/repos/${repo}/commits?per_page=5`).catch(() => []),
    gh(`/repos/${repo}/readme`).catch(() => null),
  ]);
  return {
    full_name: r.full_name,
    description: r.description,
    homepage: r.homepage,
    licence: r.license ? r.license.spdx_id || r.license.key : null,
    licence_key: r.license ? r.license.key : null,
    open_licence: !!(r.license && OPEN_LICENCES.has(r.license.key)),
    stars: r.stargazers_count,
    forks: r.forks_count,
    is_fork: r.fork,
    forked_from: r.parent ? r.parent.full_name : null,
    archived: r.archived,
    created_at: r.created_at,
    pushed_at: r.pushed_at,
    default_branch: r.default_branch,
    owner_type: r.owner && r.owner.type,
    languages: Object.keys(langs).slice(0, 8),
    recent_commits: (Array.isArray(commits) ? commits : []).map((c) => ({
      date: c.commit && c.commit.author && c.commit.author.date,
      message: ((c.commit && c.commit.message) || '').split('\n')[0].slice(0, 100),
    })),
    readme: readme && readme.content ? Buffer.from(readme.content, 'base64').toString('utf8').slice(0, 5000) : null,
  };
}

export async function searchRepos(query) {
  const r = await gh(`/search/repositories?q=${encodeURIComponent(query)}&per_page=8`);
  return (r.items || []).map((i) => ({
    full_name: i.full_name,
    description: i.description,
    stars: i.stargazers_count,
    pushed_at: i.pushed_at,
    created_at: i.created_at,
    is_fork: i.fork,
    homepage: i.homepage,
    licence: i.license ? i.license.spdx_id : null,
  }));
}

export async function listDir(repo, path = '') {
  const r = await gh(`/repos/${repo}/contents/${enc(path)}`);
  if (!Array.isArray(r)) return [{ name: r.name, type: r.type, size: r.size }];
  return r.slice(0, 150).map((f) => ({ name: f.name, type: f.type, size: f.size }));
}

export async function readFile(repo, path) {
  const r = await gh(`/repos/${repo}/contents/${enc(path)}`);
  if (Array.isArray(r)) throw new Error('That path is a directory; use github_list_dir');
  if (r.size > 400_000) return `[file is ${r.size} bytes, too large to read whole]`;
  return Buffer.from(r.content || '', 'base64').toString('utf8').slice(0, 14_000);
}

// Said once at the start, so a wrong or expired token shows up before a swarm needs it.
export async function whoForks() {
  if (!forkEnabled) return console.log(process.env.FORK_ENABLED === '1' ? '[github] forking waits for GITHUB_TOKEN' : '[github] forking is off');
  try { console.log(`[github] forks go to ${FORK_ORG || (await gh('/user')).login}`); } catch (e) { console.error('[github] the token does not work:', e.message); }
}

export async function forkRepo(repo) {
  if (!forkEnabled) throw new Error('Forking is switched off (needs GITHUB_TOKEN and FORK_ENABLED=1)');
  const info = await gh(`/repos/${repo}`);
  if (!info.license || !OPEN_LICENCES.has(info.license.key)) {
    throw new Error(`Not forking: ${repo} has no open licence (${info.license ? info.license.spdx_id : 'none found'})`);
  }
  const fork = await gh(`/repos/${repo}/forks`, { method: 'POST', body: { default_branch_only: true, ...(FORK_ORG ? { organization: FORK_ORG } : {}) } });
  // GitHub hands back the repository itself when it already belongs to this account; never write to that
  if (!fork.fork || fork.full_name.toLowerCase() === info.full_name.toLowerCase()) throw new Error(`Not forking: ${repo} already belongs to the swarm's own GitHub account`);
  return { full_name: fork.full_name, url: fork.html_url, default_branch: fork.default_branch || info.default_branch };
}

// Write one file into a fork the swarm made. Forks appear asynchronously, so retry briefly.
export async function writeFile(fork, path, content, message) {
  if (!forkEnabled) throw new Error('Writing is switched off (needs GITHUB_TOKEN and FORK_ENABLED=1)');
  const clean = String(path || '').replace(/^\/+/, '');
  if (!clean || clean.includes('..')) throw new Error('Bad path');
  if (/^\.github\//i.test(clean)) throw new Error('The swarm does not write workflow or .github files');
  if (Buffer.byteLength(content) > 400_000) throw new Error('File too large');
  let lastErr = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      let sha;
      try {
        const existing = await gh(`/repos/${fork}/contents/${enc(clean)}`);
        if (!Array.isArray(existing)) sha = existing.sha;
      } catch (e) {
        if (e.status !== 404) throw e;
      }
      const r = await gh(`/repos/${fork}/contents/${enc(clean)}`, {
        method: 'PUT',
        body: { message: String(message || `swarm: update ${clean}`).slice(0, 200), content: Buffer.from(content).toString('base64'), ...(sha ? { sha } : {}) },
      });
      return { path: clean, url: r.content && r.content.html_url };
    } catch (e) {
      lastErr = e;
      if (e.status !== 404 && e.status !== 409) break;
      await new Promise((r) => setTimeout(r, process.env.GITHUB_API_BASE ? 200 : 4000 * (attempt + 1))); // a big fork takes a while to appear
    }
  }
  throw lastErr;
}

// ---- a whole change to a fork, as one commit on a branch of its own ----
export async function forkHead(fork) {
  let last = null;
  for (let attempt = 0; attempt < 7; attempt++) { // a new fork takes a while to fill up
    try {
      const { default_branch: branch } = await gh(`/repos/${fork}`);
      // an older fork is brought up to date first; if it cannot be, work from what it has
      if (attempt === 0) await gh(`/repos/${fork}/merge-upstream`, { method: 'POST', body: { branch } }).catch(() => {});
      const sha = (await gh(`/repos/${fork}/git/ref/heads/${enc(branch)}`)).object.sha;
      const commit = await gh(`/repos/${fork}/git/commits/${sha}`);
      const tree = await gh(`/repos/${fork}/git/trees/${commit.tree.sha}?recursive=1`);
      return { branch, sha, tree: commit.tree.sha, files: tree.tree.filter((f) => f.type === 'blob').map((f) => ({ path: f.path, sha: f.sha, size: f.size || 0, mode: f.mode })) };
    } catch (e) {
      last = e;
      if (e.status !== 404 && e.status !== 409) break;
      await new Promise((r) => setTimeout(r, process.env.GITHUB_API_BASE ? 200 : 4000 * (attempt + 1)));
    }
  }
  throw last;
}
export const blob = async (repo, sha) => Buffer.from((await gh(`/repos/${repo}/git/blobs/${sha}`)).content || '', 'base64').toString('utf8');

export async function commitAll(fork, base, branch, message, files) {
  if (!forkEnabled) throw new Error('Writing is switched off (needs GITHUB_TOKEN and FORK_ENABLED=1)');
  if (!/^swarm\/v\d+$/.test(branch) || branch === base.branch) throw new Error('The swarm only writes to its own branches');
  const tree = await gh(`/repos/${fork}/git/trees`, { method: 'POST', body: { base_tree: base.tree, tree: files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.content })) } });
  const commit = await gh(`/repos/${fork}/git/commits`, { method: 'POST', body: { message, tree: tree.sha, parents: [base.sha] } });
  try { await gh(`/repos/${fork}/git/refs`, { method: 'POST', body: { ref: `refs/heads/${branch}`, sha: commit.sha } }); } catch (e) {
    if (e.status !== 422) throw e; // it is there already, from an earlier go at the same swarm
    await gh(`/repos/${fork}/git/refs/heads/${enc(branch)}`, { method: 'PATCH', body: { sha: commit.sha, force: true } });
  }
  return { branch, from: base.branch };
}

// Fresh, fast-rising repos for scout mode.
export async function trending() {
  const since = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const r = await gh(`/search/repositories?q=${encodeURIComponent(`created:>${since} stars:>50`)}&sort=stars&order=desc&per_page=20`);
  return (r.items || []).map((i) => ({ full_name: i.full_name, url: i.html_url, description: i.description }));
}
