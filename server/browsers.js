// A pool of real headless Chromium pages. Each one is screencast live to the dashboard
// picture by picture, so what you see on the wall is the browser the agent is driving.
import { chromium } from 'playwright-core';
import { assertPublicUrl, hostAllowed } from './guard.js';
import { emit, bump } from './store.js';
import { startMemoryGuard } from './memory.js';

const COUNT = Math.max(1, Math.min(6, Number(process.env.BROWSERS || 3)));
// LITE=1 trades some fidelity for memory, so one browser fits a 512 MB server.
const LITE = process.env.LITE === '1';
const VIEW = { width: 1120, height: 700 };

class Slot {
  constructor(index) {
    this.index = index;
    this.agent = null;
    this.agentId = null;
    this.boxes = [];
    this.url = '';
    this.title = '';
    this.frame = null;
    this.n = 0; // picture number, so the dashboard can match positions to pictures
    this.page = null;
    this.lastFrameAt = 0;
  }

  meta() {
    return { index: this.index, agent: this.agent, agentId: this.agentId, url: this.url, title: this.title, boxes: this.boxes, n: this.n, live: !!this.page };
  }

  announce() {
    emit('browser', this.meta());
  }

  async init(browser) {
    this.parked = false;
    const context = await browser.newContext({
      viewport: VIEW,
      acceptDownloads: false,
      userAgent:
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    });
    await context.route('**/*', async (route) => {
      try {
        const u = new URL(route.request().url());
        if (LITE && ['media', 'font'].includes(route.request().resourceType())) return route.abort('blockedbyclient');
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          if (!(await hostAllowed(u.hostname))) return route.abort('blockedbyclient');
          bump('requests');
        }
        return route.continue();
      } catch {
        return route.abort().catch(() => {});
      }
    });
    context.on('page', (p) => {
      if (this.page && p !== this.page) p.close().catch(() => {}); // no popups
    });
    this.page = await context.newPage();
    this.page.on('crash', () => {
      this.page = null;
      console.error(`[browsers] page ${this.index + 1} crashed; relaunching`);
      if (browser) browser.close().catch(() => {}); // the disconnect handler brings everything back
    });
    this.page.on('dialog', (d) => d.dismiss().catch(() => {}));
    const cdp = await context.newCDPSession(this.page);
    cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
      cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
      this.push(Buffer.from(data, 'base64'));
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 55, maxWidth: VIEW.width, maxHeight: VIEW.height, everyNthFrame: LITE ? 4 : 2 });
    await this.snap();
  }

  push(buf) {
    if (this.parked) return; // keep the last real picture on the wall
    const now = Date.now();
    if (now - this.lastFrameAt < 180) return; // ~5 fps is plenty
    this.lastFrameAt = now;
    this.frame = buf;
    this.n += 1;
    emit('shot', { index: this.index, n: this.n });
  }

  async snap() {
    try {
      const buf = await this.page.screenshot({ type: 'jpeg', quality: 55 });
      this.lastFrameAt = 0;
      this.push(buf);
    } catch {
      /* page busy */
    }
  }

  // Where the readable elements sit on screen, as fractions of the viewport.
  // The dashboard hooks the swarm onto these.
  async scan() {
    this.boxes = await this.page
      .evaluate(({ width, height }) => {
        const out = [];
        for (const n of document.querySelectorAll('a[href], button, input, h1, h2, h3')) {
          const r = n.getBoundingClientRect();
          if (r.width < 14 || r.height < 8 || r.top < 0 || r.left < 0 || r.bottom > height || r.right > width) continue;
          const tag = n.tagName.toLowerCase();
          const kind = tag === 'a' ? 'link' : tag[0] === 'h' ? 'heading' : 'control';
          const label = (n.innerText || n.getAttribute('aria-label') || n.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 28);
          out.push({ x: r.left / width, y: r.top / height, w: r.width / width, h: r.height / height, kind, label });
          if (out.length >= 36) break;
        }
        return out;
      }, VIEW)
      .catch(() => []);
    await this.snap(); // picture first, then the positions that belong to it
    this.announce();
  }

  // Navigate and hand back what a reader needs: title, text, links.
  async open(rawUrl) {
    this.tooHeavy = false;
    try {
      const result = await this.read(rawUrl);
      if (this.tooHeavy) throw new Error('page dropped');
      return result;
    } catch (e) {
      if (!this.tooHeavy) throw e;
      this.title = 'too heavy, skipped';
      this.boxes = [];
      this.announce();
      throw new Error('That page needs more memory than this server has, so it was skipped. Try a lighter page, such as the docs or the repository.');
    }
  }

  async read(rawUrl) {
    const url = await assertPublicUrl(rawUrl);
    if (!(await ready(this))) throw new Error('The browser is restarting; try again');
    this.parked = false;
    this.url = url;
    this.title = 'loading…';
    this.boxes = [];
    this.announce();
    let status = 0;
    try {
      const resp = await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      status = resp ? resp.status() : 0;
    } catch (e) {
      this.title = 'failed to load';
      this.announce();
      await this.snap();
      throw new Error(`Could not load ${url}: ${e.message.split('\n')[0]}`);
    }
    bump('pages');
    await this.scan();
    await this.page.waitForTimeout(1200);
    const data = await this.page
      .evaluate(() => {
        const text = (document.body && document.body.innerText) || '';
        const links = [...document.querySelectorAll('a[href]')]
          .map((a) => ({ t: (a.innerText || a.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 80), h: a.href }))
          .filter((l) => /^https?:/.test(l.h));
        return { text, links };
      })
      .catch(() => ({ text: '', links: [] }));
    this.url = this.page.url();
    this.title = (await this.page.title().catch(() => '')) || this.url;
    this.announce();
    // scroll so the wall shows the page being read, then return to the top
    for (let i = 0; i < 3; i++) {
      await this.page.evaluate(() => window.scrollBy({ top: 420, behavior: 'instant' })).catch(() => {});
      await this.scan();
      await this.page.waitForTimeout(700);
    }
    await this.page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' })).catch(() => {});
    await this.scan();
    const seen = new Set();
    const rank = (h) => (/github\.com|gitlab\.com/.test(h) ? 0 : /x\.com|twitter\.com|t\.me|discord/.test(h) ? 1 : /docs|whitepaper|gitbook/.test(h) ? 2 : 3);
    const links = data.links
      .filter((l) => !seen.has(l.h) && seen.add(l.h))
      .sort((a, b) => rank(a.h) - rank(b.h))
      .slice(0, 60);
    return {
      status,
      url: this.url,
      title: this.title,
      text: data.text.replace(/\n{3,}/g, '\n\n').slice(0, 7000),
      links,
    };
  }

  async claim(agentName, agentId) {
    this.agent = agentName;
    this.agentId = agentId;
    this.announce();
  }

  release() {
    if (LITE && this.page) {
      this.parked = true;
      this.page.goto('about:blank').catch(() => {}); // hand the page's memory back
    }
    this.agent = null;
    this.agentId = null;
    this.announce();
  }
}

export const slots = Array.from({ length: COUNT }, (_, i) => new Slot(i));
let browser = null;
let stopping = false;

async function ready(slot) {
  for (let i = 0; i < 40 && !slot.page; i++) await new Promise((r) => setTimeout(r, 500));
  return !!slot.page;
}
export let browserError = null;

startMemoryGuard(() => {
  for (const s of slots) s.tooHeavy = true;
});

export async function startBrowsers() {
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || undefined,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--mute-audio', ...(LITE ? ['--renderer-process-limit=1', '--disable-site-isolation-trials', '--disable-features=IsolateOrigins,site-per-process', '--disable-extensions', '--js-flags=--max-old-space-size=160'] : [])],
    });
    browser.on('disconnected', () => {
      for (const s of slots) s.page = null;
      if (stopping) return;
      browserError = 'restarting';
      console.error('[browsers] chromium exited; relaunching');
      setTimeout(startBrowsers, 1000);
    });
    for (const s of slots) await s.init(browser);
    browserError = null;
    console.log(`[browsers] ${slots.length} live`);
  } catch (e) {
    browserError = e.message.split('\n')[0];
    console.error('[browsers] could not start:', browserError);
  }
}

export async function stopBrowsers() {
  stopping = true;
  if (browser) await browser.close().catch(() => {});
}
