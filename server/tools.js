// Tool definitions and handlers, assembled per role so each subagent only holds what its job needs.
import { readDraft, writeDraft } from './build.js';
import { brainSave, brainSearch, KINDS } from './store.js';
import * as github from './github.js';
import { xSearch, xSearchEnabled } from './x.js';

const str = (description) => ({ type: 'string', description });

const DEFS = {
  browser_open: {
    name: 'browser_open',
    description: 'Open a public web page in your live browser. Returns its title, visible text and links (repo, social and docs links first).',
    input_schema: { type: 'object', properties: { url: str('Full http(s) URL') }, required: ['url'] },
  },
  x_search: {
    name: 'x_search',
    description: 'Search recent public posts on X. Returns text, author handle, follower count, likes and reposts.',
    input_schema: { type: 'object', properties: { query: str('X search query') }, required: ['query'] },
  },
  github_search_repos: {
    name: 'github_search_repos',
    description: 'Search GitHub repositories by name or keywords.',
    input_schema: { type: 'object', properties: { query: str('Search query') }, required: ['query'] },
  },
  github_repo: {
    name: 'github_repo',
    description: 'Get a GitHub repository: description, licence, stars, whether it is a fork, creation and last-push dates, languages, recent commits, README.',
    input_schema: { type: 'object', properties: { repo: str('"owner/name"') }, required: ['repo'] },
  },
  github_list_dir: {
    name: 'github_list_dir',
    description: 'List files in a directory of a GitHub repository.',
    input_schema: { type: 'object', properties: { repo: str('"owner/name"'), path: str('Directory path; empty for the root') }, required: ['repo'] },
  },
  github_read_file: {
    name: 'github_read_file',
    description: 'Read one file from a GitHub repository (first 14,000 characters).',
    input_schema: { type: 'object', properties: { repo: str('"owner/name"'), path: str('File path') }, required: ['repo', 'path'] },
  },
  fork_write_file: {
    name: 'fork_write_file',
    description: "Create or replace one file in the swarm's fork of the target repository.",
    input_schema: {
      type: 'object',
      properties: { path: str('File path in the fork'), content: str('Full file content'), message: str('Commit message') },
      required: ['path', 'content'],
    },
  },
  publish_build: {
    name: 'publish_build',
    description: 'Publish a draft of the build as one complete HTML document with its CSS and JavaScript inside. It opens in your live browser and you get back pictures of it on a desktop and a phone, plus any script errors. It runs in a sealed sandbox: no network, no outside files, no storage, no forms that submit. Use this for the first draft or a full rewrite; use edit_build for changes.',
    input_schema: { type: 'object', properties: { title: str('Name of the build'), html: str('The complete HTML document, from <!doctype html> to </html>, under 120 KB') }, required: ['title', 'html'] },
  },
  edit_build: {
    name: 'edit_build',
    description: 'Change the current draft without rewriting it: each edit swaps one exact piece of text for another. It reopens in your browser and you get fresh pictures and any script errors. Batch all the changes from one review into one call.',
    input_schema: { type: 'object', properties: { edits: { type: 'array', items: { type: 'object', properties: { find: str('Exact text in the draft. It must appear exactly once, so include enough around it.'), replace: str('What to put there instead') }, required: ['find', 'replace'] } } }, required: ['edits'] },
  },
  try_build: {
    name: 'try_build',
    description: 'Use the current draft like a visitor would, then see what it looks like. Steps run in order in your browser. Returns a picture, the visible text and any script errors.',
    input_schema: {
      type: 'object',
      properties: {
        phone: { type: 'boolean', description: 'Try it at phone size' },
        steps: { type: 'array', items: { type: 'object', properties: { click: str('Visible text or CSS selector to click'), type: str('Text to type into the focused field'), press: str('Key to hold, such as ArrowLeft, Space or a'), ms: { type: 'number', description: 'How long to hold the key' }, wait: { type: 'number', description: 'Milliseconds to wait, up to 6000' } } } },
      },
      required: ['steps'],
    },
  },
  brain_search: {
    name: 'brain_search',
    description: "Search the swarm's shared brain: patterns and findings from every earlier run.",
    input_schema: { type: 'object', properties: { query: str('Keywords') }, required: ['query'] },
  },
  brain_save: {
    name: 'brain_save',
    description: 'Save one reusable pattern or finding to the shared brain so later runs can use it. Save things that generalise, not a copy of your report.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: KINDS, description: 'style: colour, type, spacing, motion. interface: layout, flows, components. prompting: how agents should be instructed or should work, including what failed this run. mechanics: rules, fees, incentives. code: architecture, libraries, licences.' },
        title: str('Short title that says the lesson itself'),
        content: str('The lesson, specific enough to act on'),
        role: str('For prompting lessons only: which agent it helps (scout, hunter, mapper, reader, builder, scribe)'),
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['kind', 'title', 'content'],
    },
  },
};

export function buildTools({ names, slot, task }) {
  const handlers = {
    browser_open: async ({ url }) => slot.open(url),
    x_search: async ({ query }) => xSearch(query),
    github_search_repos: async ({ query }) => github.searchRepos(String(query).slice(0, 200)),
    github_repo: async ({ repo }) => github.repoInfo(need(repo)),
    github_list_dir: async ({ repo, path }) => github.listDir(need(repo), path || ''),
    github_read_file: async ({ repo, path }) => github.readFile(need(repo), path),
    fork_write_file: async ({ path, content, message }) => {
      if (!task.fork) throw new Error('There is no fork for this task');
      return github.writeFile(task.fork, path, String(content), message);
    },
    publish_build: async ({ title, html }) => {
      writeDraft(task.id, String(html || ''));
      task.draft = String(title || 'Untitled build').slice(0, 100);
      return slot.preview(String(html), task.draft);
    },
    edit_build: async ({ edits }) => {
      let html = readDraft(task.id);
      if (!html) throw new Error('There is no draft yet. Use publish_build first.');
      const missed = [];
      for (const [i, e] of (Array.isArray(edits) ? edits : []).entries()) {
        const n = e && e.find ? html.split(e.find).length - 1 : 0;
        if (n === 1) html = html.replace(e.find, () => String(e.replace ?? ''));
        else missed.push(`edit ${i + 1} was not made: its text appears ${n} times`);
      }
      writeDraft(task.id, html);
      const out = await slot.preview(html, task.draft);
      if (missed.length) out.text = missed.join('. ') + '.\n' + out.text;
      return out;
    },
    try_build: async ({ steps, phone }) => {
      const html = readDraft(task.id);
      if (!html) throw new Error('There is no draft yet. Use publish_build first.');
      return slot.tryOut(html, task.draft, Array.isArray(steps) ? steps.slice(0, 14) : [], !!phone);
    },
    brain_search: async ({ query }) => {
      const hits = brainSearch(query);
      if (task.agents.builder && task.agents.builder.status === 'working') task.used = [...new Set([...(task.used || []), ...hits.filter((h) => h.kind !== 'dossier').map((h) => h.id)])];
      return hits.length ? hits.map((h) => ({ title: h.title, content: h.content, tags: h.tags })) : 'Nothing in the brain on that yet.';
    },
    brain_save: async ({ kind, title, content, tags, role }) => {
      brainSave({ taskId: task.id, kind: KINDS.includes(kind) ? kind : 'interface', title, content, tags, role: typeof role === 'string' ? role.toLowerCase() : null });
      task.lessons = (task.lessons || 0) + 1;
      return 'saved';
    },
  };
  const usable = names.filter((n) => {
    if (n === 'x_search') return xSearchEnabled;
    if (n.startsWith('browser_') || n.endsWith('_build')) return !!(slot && slot.page);
    if (n === 'fork_write_file') return !!task.fork;
    return true;
  });
  return { tools: usable.map((n) => DEFS[n]), handlers };
}

function need(repo) {
  const clean = github.cleanRepo(repo);
  if (!clean) throw new Error('repo must look like "owner/name"');
  return clean;
}
