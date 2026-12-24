// X (Twitter) integration: listen for "swarm" summons, search posts, reply with the dossier.
// Everything here is off until the matching keys are set.
import crypto from 'node:crypto';
import { db, save, log } from './store.js';

const BEARER = process.env.X_BEARER_TOKEN || '';
const HANDLE = (process.env.X_HANDLE || '').replace(/^@/, '');
const POLL_MS = Math.max(20, Number(process.env.X_POLL_SECONDS || 60)) * 1000;
const QUERY = process.env.X_QUERY || (HANDLE ? `@${HANDLE} swarm is:reply -is:retweet -from:${HANDLE}` : '');
const OAUTH = {
  key: process.env.X_API_KEY || '',
  secret: process.env.X_API_SECRET || '',
  token: process.env.X_ACCESS_TOKEN || '',
  tokenSecret: process.env.X_ACCESS_SECRET || '',
};

export const xSearchEnabled = !!BEARER;
export const xListening = !!BEARER && !!QUERY;
export const xReplyEnabled = process.env.X_AUTO_REPLY === '1' && Object.values(OAUTH).every(Boolean);
export const xHandle = HANDLE;

const API = 'https://api.x.com/2';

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

// Poll for summons. A summon is a reply that tags the swarm account and says "swarm";
// the post being replied to is the target.
export function startListener(onSummon) {
  if (!xListening) return;
  const poll = async () => {
    try {
      const since = db.meta.xSinceId ? `&since_id=${db.meta.xSinceId}` : '';
      const r = await xGet(
        `/tweets/search/recent?query=${encodeURIComponent(QUERY)}&max_results=20${since}` +
          '&tweet.fields=author_id,referenced_tweets,entities,created_at&expansions=referenced_tweets.id,author_id&user.fields=username',
      );
      const tweets = r.data || [];
      if (r.meta && r.meta.newest_id) {
        db.meta.xSinceId = r.meta.newest_id;
        save();
      }
      const parents = new Map(((r.includes && r.includes.tweets) || []).map((t) => [t.id, t]));
      const users = new Map(((r.includes && r.includes.users) || []).map((u) => [u.id, u]));
      for (const t of tweets.reverse()) {
        const ref = (t.referenced_tweets || []).find((x) => x.type === 'replied_to');
        if (!ref) continue;
        const parent = parents.get(ref.id);
        const links = ((parent && parent.entities && parent.entities.urls) || [])
          .map((u) => u.expanded_url)
          .filter((u) => u && !/^https?:\/\/(x|twitter)\.com\//.test(u));
        const user = users.get(t.author_id);
        const note = t.text.replace(/@\w+/g, '').replace(/\bswarm\b/gi, '').trim();
        onSummon({
          source: 'x',
          target: `https://x.com/i/status/${ref.id}`,
          context: parent ? `Post being replied to: "${parent.text}"${links.length ? `\nLinks in that post: ${links.join(', ')}` : ''}` : '',
          note,
          summoner: user ? '@' + user.username : null,
          tweetId: t.id,
        });
      }
    } catch (e) {
      log('system', 'error', `X listener: ${e.message}`);
    }
  };
  poll();
  setInterval(poll, POLL_MS).unref();
}

// ---- replying (OAuth 1.0a user context) ----
const pct = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

function oauthHeader(method, url) {
  const p = {
    oauth_consumer_key: OAUTH.key,
    oauth_nonce: crypto.randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_token: OAUTH.token,
    oauth_version: '1.0',
  };
  const params = Object.keys(p).sort().map((k) => `${pct(k)}=${pct(p[k])}`).join('&');
  const base = [method, pct(url), pct(params)].join('&');
  const key = `${pct(OAUTH.secret)}&${pct(OAUTH.tokenSecret)}`;
  p.oauth_signature = crypto.createHmac('sha1', key).update(base).digest('base64');
  return 'OAuth ' + Object.keys(p).sort().map((k) => `${pct(k)}="${pct(p[k])}"`).join(', ');
}

export async function xReply(tweetId, text) {
  if (!xReplyEnabled) return false;
  const url = `${API}/tweets`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: oauthHeader('POST', url), 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: String(text).slice(0, 270), reply: { in_reply_to_tweet_id: tweetId } }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(`X reply ${res.status}: ${j.title || j.detail || 'failed'}`);
  }
  return true;
}
