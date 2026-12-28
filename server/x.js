// X (Twitter): someone tags the swarm's account under a post, a swarm starts on that post, and the
// account answers them once with a link. The account signs in once at /x/connect (OAuth 2.0); older
// X apps can use their four OAuth 1.0a keys instead.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, save, log, DATA_DIR } from './store.js';

const API = (process.env.X_API_BASE || 'https://api.x.com') + '/2';
const BEARER = process.env.X_BEARER_TOKEN || '';
const KEYS = {
  key: (process.env.X_API_KEY || '').trim(),
  secret: (process.env.X_API_SECRET || '').trim(),
  token: (process.env.X_ACCESS_TOKEN || '').trim(),
  tokenSecret: (process.env.X_ACCESS_SECRET || '').trim(),
};
const POLL_MS = Math.max(process.env.X_API_BASE ? 0.3 : 15, Number(process.env.X_POLL_SECONDS || 30)) * 1000;

export const xSearchEnabled = !!BEARER; // lets the Scout search X as well; optional
const CLIENT = { id: (process.env.X_CLIENT_ID || '').trim(), secret: (process.env.X_CLIENT_SECRET || '').trim() };
const oldKeys = Object.values(KEYS).every(Boolean);
export const xClientReady = !!CLIENT.id;
export const xEnabled = (oldKeys || xClientReady) && process.env.X_LISTEN !== '0';
export const xState = { handle: null, problem: null };

// ---- signing in once (OAuth 2.0 with PKCE) ----
// The account's tokens live in their own file on the disk, readable only by the server, and never
// go into the database, the dataset, the logs or the site.
const AUTH_FILE = path.join(DATA_DIR, 'x-auth.json');
let auth = null;
try { auth = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')); } catch { /* not connected yet */ }
if (auth && auth.client !== CLIENT.id) auth = null; // tokens from another app are no use
export const xConnected = () => oldKeys || !!auth;
function keepAuth(t) {
  // each refresh token works once, so the new one must be on disk before it is needed
  auth = { client: CLIENT.id, access: t.access_token, refresh: t.refresh_token || (auth && auth.refresh), until: Date.now() + (Number(t.expires_in) || 7200) * 1000 };
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = AUTH_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(auth), { mode: 0o600 });
  fs.renameSync(tmp, AUTH_FILE);
}
async function askToken(form) {
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (CLIENT.secret) headers.Authorization = 'Basic ' + Buffer.from(`${encodeURIComponent(CLIENT.id)}:${encodeURIComponent(CLIENT.secret)}`).toString('base64');
  const res = await fetch(API + '/oauth2/token', { method: 'POST', headers, body: new URLSearchParams({ client_id: CLIENT.id, ...form }), signal: AbortSignal.timeout(20_000) });
  const json = await res.json().catch(() => ({}));
  if (res.ok && json.access_token) return json;
  const e = new Error(`X would not sign in (${res.status}): ${json.error_description || json.error || json.detail || 'no reason given'}`.slice(0, 220));
  e.status = res.status;
  e.expired = json.error === 'invalid_grant' || json.error === 'invalid_request';
  throw e;
}
let refreshing = null;
function refresh() {
  return (refreshing ||= (async () => {
    try { keepAuth(await askToken({ grant_type: 'refresh_token', refresh_token: auth.refresh })); } catch (e) {
      if (!e.expired) throw e;
      auth = null;
      fs.rmSync(AUTH_FILE, { force: true });
      throw new Error('The X sign-in has run out. Open /x/connect and connect the account again');
    } finally { refreshing = null; }
  })());
}

const pending = new Map(); // sign-ins under way
export function beginConnect(redirect) {
  for (const [k, v] of pending) if (Date.now() - v.at > 10 * 60_000) pending.delete(k);
  const state = crypto.randomBytes(24).toString('base64url');
  const verifier = crypto.randomBytes(48).toString('base64url');
  pending.set(state, { verifier, redirect, at: Date.now() });
  const q = new URLSearchParams({ response_type: 'code', client_id: CLIENT.id, redirect_uri: redirect, scope: 'tweet.read tweet.write users.read offline.access', state, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
  return { state, url: `https://x.com/i/oauth2/authorize?${q}` };
}
export async function finishConnect(state, code) {
  const p = pending.get(state);
  pending.delete(state);
  if (!p || Date.now() - p.at > 10 * 60_000) throw new Error('That sign-in took too long. Start again');
  keepAuth(await askToken({ grant_type: 'authorization_code', code, redirect_uri: p.redirect, code_verifier: p.verifier }));
  me = null;
  resumeAt = 0;
  db.meta.xSince = fromNow(); // tags from before it was connected are not summons
  save();
  await whoami();
  xState.problem = null;
  return me.username;
}
const fromNow = () => String((BigInt(Date.now()) - 1288834974657n) << 22n);
let me = null;
async function whoami() {
  const d = (await call('GET', '/users/me')).data;
  me = { id: d.id, username: d.username };
  xState.handle = d.username;
  console.log(`[x] listening for tags of @${d.username}`);
}

// ---- signing (OAuth 1.0a) ----
const pct = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
export function sign(method, url, params, keys = KEYS, fixed = {}) {
  const p = {
    oauth_consumer_key: keys.key,
    oauth_nonce: crypto.randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_token: keys.token,
    oauth_version: '1.0',
    ...fixed,
  };
  const all = Object.entries({ ...params, ...p }).map(([k, v]) => [pct(k), pct(v)]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((x) => x.join('=')).join('&');
  p.oauth_signature = crypto.createHmac('sha1', `${pct(keys.secret)}&${pct(keys.tokenSecret)}`).update([method, pct(url), pct(all)].join('&')).digest('base64');
  return 'OAuth ' + Object.keys(p).sort().map((k) => `${pct(k)}="${pct(p[k])}"`).join(', ');
}

let resumeAt = 0;
async function call(method, path, params = {}, body = null, again = true) {
  if (!oldKeys && auth && Date.now() > auth.until - 300_000) await refresh();
  if (!xConnected()) throw new Error('No X account is connected');
  const url = API + path;
  const query = Object.entries(params).map(([k, v]) => `${pct(k)}=${pct(v)}`).join('&');
  const res = await fetch(query ? `${url}?${query}` : url, {
    method,
    headers: { Authorization: oldKeys ? sign(method, url, params) : `Bearer ${auth.access}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const json = await res.json().catch(() => ({}));
  if (res.ok) return json;
  if (res.status === 401 && !oldKeys && again) { await refresh(); return call(method, path, params, body, false); }
  if (res.status === 429) resumeAt = Math.min(Date.now() + 16 * 60_000, Math.max(Date.now() + 60_000, Number(res.headers.get('x-rate-limit-reset') || 0) * 1000));
  const e = new Error(`X answered ${res.status}: ${json.detail || json.title || 'request refused'}`.slice(0, 220));
  e.status = res.status;
  throw e;
}

async function xGet(path) {
  const res = await fetch(API + path, { headers: { Authorization: `Bearer ${BEARER}` }, signal: AbortSignal.timeout(20_000) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`X ${res.status}: ${json.title || json.detail || 'request failed'}`);
  return json;
}

export async function xSearch(query) {
  if (!BEARER) throw new Error('X search is not configured');
  const q = encodeURIComponent(`${String(query).slice(0, 300)} -is:retweet`);
  const r = await xGet(`/tweets/search/recent?query=${q}&max_results=25&tweet.fields=public_metrics,created_at,author_id&expansions=author_id&user.fields=username,public_metrics,verified`);
  const users = new Map(((r.includes && r.includes.users) || []).map((u) => [u.id, u]));
  return (r.data || []).map((t) => {
    const u = users.get(t.author_id) || {};
    return {
      author: u.username ? '@' + u.username : t.author_id,
      followers: u.public_metrics ? u.public_metrics.followers_count : null,
      at: t.created_at,
      likes: t.public_metrics ? t.public_metrics.like_count : null,
      reposts: t.public_metrics ? t.public_metrics.retweet_count : null,
      text: t.text,
      url: `https://x.com/i/status/${t.id}`,
    };
  });
}

// ---- reading a tag ----
const WEB = /^https?:\/\/(?!(?:[a-z]+\.)?(?:x|twitter)\.com\/|pic\.|t\.co\/)/i;
const linksIn = (post) => ((post && post.entities && post.entities.urls) || []).map((u) => u.unwound_url || u.expanded_url).filter((u) => u && WEB.test(u));
const textOf = (post) => (post && ((post.note_tweet && post.note_tweet.text) || post.text)) || '';

// "fork this but make a better UI" asks for a better UI; "fork this please" asks for nothing extra.
export function wishOf(note) {
  const rest = String(note || '').trim()
    .replace(/^(?:hey|hi|yo|ok|pls|please|can you|could you|go|now|and|swarm|[\s,:.!-])+/i, '')
    .replace(/^(?:(?:fork|clone|copy|rebuild|recreate|remake|build|swarm|do|try|take)\s+(?:this|that|it|these)(?:\s+(?:repo|project|app|site|website|one|thing|page))?|fork)\b/i, '')
    .replace(/^(?:for me|pls|please|now|thanks|but|and|then|with it|[\s,:;.!?-])+/i, '')
    .trim();
  return /[\p{L}\p{N}]{3}/u.test(rest) && !/^(?:thanks|thank you|please|pls|for me|now)[\s.!]*$/i.test(rest) ? rest : '';
}

// What a post that mentions the account is asking for. X copies every earlier tag into the start of
// each reply, so somebody just chatting further down the thread mentions us without meaning to.
export function readTag(post, parent, me) {
  if (post.author_id === me.id) return null;
  const text = textOf(post);
  const words = text.replace(/^(?:\s*@\w+)+/, '').trim();
  const ours = new RegExp(`@${me.username}\\b`, 'i');
  const plain = words.replace(/@\w+/g, '').replace(/https?:\/\/\S+/g, '').trim();
  if (/^(?:stop|opt out|unsubscribe)[.!]?$/i.test(plain)) return { stop: true };
  const inherited = !!parent && (parent.author_id === me.id || ours.test(textOf(parent)));
  // X puts one copy there by itself, so a second one was typed by the person
  const lead = (text.match(/^(?:\s*@\w+)+/) || [''])[0];
  const named = ours.test(words) || (lead.match(new RegExp(ours.source, 'gi')) || []).length > 1;
  if (inherited && !named && !/\bswarm\b/i.test(plain)) return null;
  const note = plain.replace(/^\s*swarm\b[\s,:.!-]*/i, '').trim();
  const own = linksIn(post);
  if (own.length) return { target: own[0], context: textOf(parent) ? `Post it was shared under: "${textOf(parent)}"` : '', note };
  if (!parent || parent.author_id === me.id) {
    // no post to look at, so the request has to say what to make: "@us build a better X"
    if (!wishOf(note) || (parent && !named) || (!parent && (post.referenced_tweets || post.referenced_posts || []).length)) return null;
    return { target: `https://x.com/i/status/${post.id}`, context: 'There is no product post to look at. The target is only the tag itself, and THE REQUEST below is the whole job: work out which product or idea it names, research that, and build what it asks for.', note, own: true };
  }
  const links = linksIn(parent);
  return { target: `https://x.com/i/status/${parent.id}`, context: `Post being looked at: "${textOf(parent)}"${links.length ? `\nLinks in that post: ${links.join(', ')}` : ''}`, note };
}

// ---- listening ----
let names = 'tweet'; // X is renaming its fields from tweet to post; follow whichever it accepts
const fields = (more) => {
  const p = { ...more, [`${names}.fields`]: 'author_id,created_at,entities,note_tweet,text,' + (names === 'tweet' ? 'referenced_tweets' : 'referenced_posts'), expansions: names === 'tweet' ? 'author_id,referenced_tweets.id' : 'author_id,referenced_posts', 'user.fields': 'username' };
  return p;
};
async function mentions(me, page) {
  const ask = () => call('GET', `/users/${me.id}/mentions`, fields({ max_results: '50', since_id: db.meta.xSince, ...(page ? { pagination_token: page } : {}) }));
  try { return await ask(); } catch (e) {
    if (e.status !== 400) throw e;
    names = names === 'tweet' ? 'post' : 'tweet';
    return ask();
  }
}

// Replies wait here until X has taken them, so a hiccup or a restart never loses one.
export function queueReply(to, text) {
  (db.meta.xOutbox ||= []).push({ to, text: String(text).slice(0, 270), tries: 0 });
  save();
}
async function sendReplies() {
  const box = (db.meta.xOutbox ||= []);
  while (box.length && Date.now() >= resumeAt) {
    const r = box[0];
    try {
      await call('POST', '/tweets', {}, { text: r.text, reply: { in_reply_to_tweet_id: r.to } });
      log('system', 'info', 'Answered on X with the link');
    } catch (e) {
      r.tries++;
      const again = (!e.status || e.status === 429 || e.status >= 500 || e.status === 402) && r.tries < 20;
      console.error('[x] reply failed:', e.message);
      if (again) { save(); return; }
      log('system', 'error', `The reply on X was not accepted: ${e.message}`);
    }
    box.shift();
    save();
  }
}

export async function startListener(onSummon) {
  if (!xEnabled) return;
  // the first time round, start from now: old tags are not summons
  db.meta.xSince ||= fromNow();
  db.meta.xStopped ||= [];
  save();
  const newer = (a, b) => (BigInt(a) > BigInt(b) ? a : b);
  const look = async () => {
    if (!me) await whoami();
    const posts = [], parents = new Map(), users = new Map();
    let page = null;
    for (let i = 0; i < 5; i++) {
      const r = await mentions(me, page);
      const inc = r.includes || {};
      for (const p of inc.tweets || inc.posts || []) parents.set(p.id, p);
      for (const u of inc.users || []) users.set(u.id, u.username);
      posts.push(...(r.data || []));
      page = r.meta && r.meta.next_token;
      if (!page) break;
    }
    posts.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    for (const post of posts) {
      await take(post, parents, users);
      db.meta.xSince = newer(post.id, db.meta.xSince);
      save();
    }
  };
  const take = async (post, parents, users) => {
      const ref = (post.referenced_tweets || post.referenced_posts || []).find((x) => x.type === 'replied_to' || x.type === 'quoted');
      const parent = ref ? parents.get(ref.id) || null : null;
      const tag = readTag(post, parent, me);
      if (tag && tag.stop) { if (!db.meta.xStopped.includes(post.author_id)) db.meta.xStopped.push(post.author_id); }
      else if (tag && !db.meta.xStopped.includes(post.author_id) && Date.now() - Date.parse(post.created_at || new Date()) < 24 * 3600_000) {
        const who = users.get(post.author_id);
        try { await onSummon({ ...tag, tweetId: post.id, authorId: post.author_id, summoner: who ? '@' + who : null }); } catch (e) {
          // out of credit, or a hiccup: keep the tag and try again later rather than lose it
          console.error('[x] summon put off:', e.message);
          if (!db.meta.xHeld.includes(post.id)) db.meta.xHeld.push(post.id);
          return false;
        }
      }
      return true;
  };
  // tags to go back to: ones put off above, and any named in X_RETRY, once each
  db.meta.xHeld ||= [];
  db.meta.xRetried ||= [];
  for (const id of (process.env.X_RETRY || '').split(/[\s,]+/).filter((x) => /^\d{5,25}$/.test(x))) {
    if (!db.meta.xRetried.includes(id)) { db.meta.xRetried.push(id); db.meta.xHeld.push(id); }
  }
  let heldAt = 0;
  const lookBack = async () => {
    if (!db.meta.xHeld.length || Date.now() < heldAt) return;
    heldAt = Date.now() + (process.env.X_API_BASE ? 1000 : 5 * 60_000);
    for (const id of [...db.meta.xHeld]) {
      let done = true;
      try {
        const r = await call('GET', `/tweets/${id}`, fields({}));
        const inc = r.includes || {};
        if (r.data) done = await take(r.data, new Map((inc.tweets || inc.posts || []).map((p) => [p.id, p])), new Map((inc.users || []).map((u) => [u.id, u.username])));
      } catch (e) {
        console.error('[x] could not go back to a tag:', e.message);
        done = e.status === 404 || e.status === 403;
      }
      if (done) db.meta.xHeld = db.meta.xHeld.filter((x) => x !== id);
      save();
      if (!done) break;
    }
  };
  const tick = async () => {
    try {
      if (xConnected() && Date.now() >= resumeAt) {
        await look();
        await lookBack();
        await sendReplies();
        xState.problem = null;
      }
    } catch (e) {
      if (xState.problem !== e.message) console.error('[x]', e.message);
      xState.problem = e.message;
      if (!xConnected()) xState.handle = null;
    }
    setTimeout(tick, xState.problem ? Math.max(POLL_MS, process.env.X_API_BASE ? 0 : 60_000) : POLL_MS).unref();
  };
  tick();
}
