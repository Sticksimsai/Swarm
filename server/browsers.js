// A pool of real headless Chromium pages. Each one is screencast live to the dashboard
// picture by picture, so what you see on the wall is the browser the agent is driving.
import { chromium } from 'playwright-core';
import { assertPublicUrl, hostAllowed } from './guard.js';
import { bus, emit, bump, isDesigned } from './store.js';
import { HEADERS, dress, fontFile } from './build.js';
import { startMemoryGuard, killBrowser, sleepBrowser, pinBrowser, MARK } from './memory.js';

const COUNT = Math.max(1, Math.min(6, Number(process.env.BROWSERS || 3)));
// LITE=1 trades some fidelity for memory, so one browser fits a 512 MB server. Two GB is enough for three.
const LITE = process.env.LITE === '1';
const VIEW = { width: 1440, height: 810 };

// Drafts are answered from memory at this made-up address, with the same seal visitors get.
const DRAFT_HOST = 'draft.swarm.invalid';

class Slot {
  constructor(index) {
    this.index = index;
    this.agent = null;
    this.agentId = null;
    this.taskId = null; // whose swarm is using it
    this.browser = null;
    this.boxes = [];
    this.url = '';
    this.title = '';
    this.frame = null;
    this.n = 0; // picture number, so the dashboard can match positions to pictures
    this.page = null;
    this.lastFrameAt = 0;
    this.scanned = false; // the picture and positions belong to the address shown
    this.draft = '';
    this.drafts = 0;
    this.faults = [];
  }

  meta() {
    return { index: this.index, agent: this.agent, agentId: this.agentId, taskId: this.taskId, url: this.url, title: this.title, boxes: this.boxes, scanned: this.scanned, n: this.n, live: !!this.page };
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
        if (u.hostname === DRAFT_HOST) {
          const font = fontFile(u.pathname);
          if (font) return route.fulfill({ body: font, contentType: 'font/woff2', headers: { 'Access-Control-Allow-Origin': '*' } });
          return u.pathname === '/' ? route.fulfill({ body: dress(this.draft), contentType: 'text/html; charset=utf-8', headers: HEADERS }) : route.abort();
        }
        if ((LITE ? ['media', 'font'] : ['media']).includes(route.request().resourceType())) return route.abort('blockedbyclient');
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
      killBrowser(this.index); // the disconnect handler brings everything back
    });
    this.page.on('pageerror', (e) => this.faults.length < 8 && this.faults.push(e.message.split('\n')[0].slice(0, 200)));
    this.page.on('dialog', (d) => d.dismiss().catch(() => {}));
    const cdp = await context.newCDPSession(this.page);
    cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
      setTimeout(() => cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {}), 350); // the next one is only drawn after this
      this.push(Buffer.from(data, 'base64'));
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 62, maxWidth: VIEW.width, maxHeight: VIEW.height, everyNthFrame: 4 });
    await this.snap();
  }

  push(buf) {
    if (this.parked) return; // keep the last real picture on the wall
    const now = Date.now();
    if (now - this.lastFrameAt < 300) return; // about 3 a second is plenty
    this.lastFrameAt = now;
    this.frame = buf;
    this.n += 1;
    emit('shot', { index: this.index, n: this.n });
  }

  async snap() {
    try {
      const buf = await this.page.screenshot({ type: 'jpeg', quality: 62, timeout: 6000 });
      this.lastFrameAt = 0;
      this.push(buf);
      return true;
    } catch {
      return false; // page busy
    }
  }

  // Where the readable elements sit on screen, as fractions of the viewport.
  // The dashboard hooks the swarm onto these.
  async scan() {
    // Measure, photograph, measure again: if anything moved in between, take both again.
    let boxes = await this.measure();
    let still = false;
    for (let i = 0; i < 3 && !still; i++) {
      if (!(await this.snap())) break;
      const after = await this.measure();
      still = JSON.stringify(after) === JSON.stringify(boxes);
      boxes = after;
    }
    this.boxes = still ? boxes : []; // positions only ever go out with their own picture
    this.scanned = true;
    this.announce();
  }

  async measure() {
    // Let a scroll or a late change reach the screen first. Some pages, raw files among them, switch their
    // own scripts off, so the wait is ended from out here: in there it would never finish.
    await Promise.race([
      this.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))).catch(() => {}),
      new Promise((r) => setTimeout(r, 400)),
    ]);
    return this.page
      .evaluate(({ width, height }) => {
        const out = [];
        for (const n of document.querySelectorAll('a[href], button, input, h1, h2, h3')) {
          const r = n.getBoundingClientRect();
          if (r.width < 14 || r.height < 8 || r.top < 0 || r.left < 0 || r.bottom > height || r.right > width) continue;
          // only what can be seen: closed menus and covered things still have a place in the layout
          const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          if (!top || !(n.contains(top) || top.contains(n)) || (n.checkVisibility && !n.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) continue;
          const tag = n.tagName.toLowerCase();
          const kind = tag === 'a' ? 'link' : tag[0] === 'h' ? 'heading' : 'control';
          const label = (n.innerText || n.getAttribute('aria-label') || n.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 28);
          out.push({ x: r.left / width, y: r.top / height, w: r.width / width, h: r.height / height, kind, label, menu: tag[0] !== 'h' && !!n.closest('nav, header, footer, [role=navigation]') });
          if (out.length >= 160) break;
        }
        // the page's own content comes before its menus
        const pick = [...out.filter((b) => !b.menu), ...out.filter((b) => b.menu).slice(0, 8)].slice(0, 36);
        return pick.map(({ menu, ...b }) => b);
      }, VIEW)
      .catch(() => []);
  }

  // Measure how the page looks: colours by the area they cover, typefaces and sizes by the
  // amount of text set in them, and corner radii. Numbers from the page, not a model's opinion.
  async measureStyle() {
    return this.page
      .evaluate(() => {
        const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        c.canvas.width = c.canvas.height = 1;
        const seen = new Map();
        const hex = (css) => {
          if (seen.has(css)) return seen.get(css);
          c.clearRect(0, 0, 1, 1);
          c.fillStyle = css;
          c.fillRect(0, 0, 1, 1);
          const [r, g, b, a] = c.getImageData(0, 0, 1, 1).data;
          const v = a < 200 ? null : '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('');
          seen.set(css, v);
          return v;
        };
        const add = (m, k, n) => k && m.set(k, (m.get(k) || 0) + n);
        const back = new Map(), ink = new Map(), fonts = new Map(), sizes = new Map(), radii = new Map();
        const screen = innerWidth * innerHeight;
        const base = hex(getComputedStyle(document.body).backgroundColor) || hex(getComputedStyle(document.documentElement).backgroundColor) || '#ffffff';
        add(back, base, screen);
        let n = 0;
        for (const e of document.body.querySelectorAll('*')) {
          if (++n > 2500) break;
          const r = e.getBoundingClientRect();
          if (r.width < 2 || r.height < 2 || r.top > innerHeight * 3) continue;
          const s = getComputedStyle(e);
          if (s.visibility === 'hidden' || s.display === 'none') continue;
          const area = Math.min(r.width * r.height, screen);
          add(back, hex(s.backgroundColor), area);
          let text = 0;
          for (const t of e.childNodes) if (t.nodeType === 3) text += t.data.trim().length;
          if (text) {
            add(ink, hex(s.color), text);
            add(fonts, s.fontFamily.split(',')[0].replace(/["']/g, '').trim(), text);
            add(sizes, Math.round(parseFloat(s.fontSize)) + 'px', text);
          }
          const rad = parseFloat(s.borderTopLeftRadius);
          if (rad > 0 && area > 200) add(radii, rad > 99 ? 'pill' : Math.round(rad) + 'px', 1);
        }
        const top = (m, k) => {
          const all = [...m].sort((a, b) => b[1] - a[1]);
          const sum = all.reduce((x, y) => x + y[1], 0) || 1;
          return all.slice(0, k).map(([v, w]) => ({ v, share: Math.round((w / sum) * 1000) / 1000 }));
        };
        return { background: top(back, 6), text: top(ink, 5), fonts: top(fonts, 3), sizes: top(sizes, 6), radii: top(radii, 3) };
      })
      .catch(() => null);
  }

  // Navigate and hand back what a reader needs: title, text, links.
  async open(rawUrl) {
    return this.guarded(() => this.read(rawUrl), 90_000, 'That page needs more memory than this server has, so it was skipped. Try a lighter page, such as the docs or the repository.');
  }

  // Run something in the page, but never let it take the server down or hang the swarm.
  wake() {
    clearTimeout(this.nap);
    if (this.asleep) sleepBrowser(this.index, false);
    this.asleep = false;
  }
  rest(after = 1500) {
    clearTimeout(this.nap);
    this.nap = setTimeout(() => {
      if (!this.page || stopping) return;
      this.asleep = true;
      sleepBrowser(this.index, true);
    }, after);
  }

  async guarded(job, ms, heavy) {
    this.wake();
    this.tooHeavy = false;
    try {
      let timer;
      const limit = new Promise((_, no) => {
        timer = setTimeout(() => {
          killBrowser(this.index);
          no(new Error('That page took too long, so it was stopped'));
        }, ms);
      });
      const result = await Promise.race([job(), limit]).finally(() => clearTimeout(timer));
      if (this.tooHeavy) throw new Error('page dropped');
      return result;
    } catch (e) {
      if (!this.tooHeavy) throw e;
      this.title = 'too heavy, skipped';
      this.boxes = [];
      this.announce();
      throw new Error(heavy);
    } finally {
      this.rest();
    }
  }

  async openDraft(html, title) {
    if (!(await ready(this))) throw new Error('The browser is restarting; try again');
    this.parked = false;
    this.draft = html;
    this.faults = [];
    this.url = `swarm://draft/${++this.drafts}`;
    this.title = title;
    this.boxes = [];
    this.scanned = false;
    this.announce();
    await this.page.goto(`https://${DRAFT_HOST}/`, { waitUntil: 'load', timeout: 15_000 });
    await this.page.waitForTimeout(900);
  }
  shoot(options = {}) {
    return this.page.screenshot({ type: 'jpeg', quality: 72, ...options });
  }
  // Phone pictures stay off the wall, which is shaped for the desktop view.
  async onPhone(job) {
    this.parked = true;
    await this.page.setViewportSize({ width: 390, height: 844 });
    try {
      await this.page.waitForTimeout(500);
      return await job();
    } finally {
      await this.page.setViewportSize(VIEW).catch(() => {});
      this.parked = false;
    }
  }
  report() {
    return this.faults.length ? `Script errors:\n${this.faults.join('\n')}` : 'No script errors.';
  }

  // Open a draft and show the Builder what it made.
  preview(html, title) {
    return this.guarded(async () => {
      await this.openDraft(html, title);
      await this.scan();
      const pictures = [{ label: 'Desktop, 1440 by 810, first view:', data: await this.shoot() }];
      const tall = await this.page.evaluate(() => document.documentElement.scrollHeight);
      if (tall > VIEW.height * 1.25) pictures.push({ label: 'Desktop, further down the page:', data: await this.shoot({ fullPage: true, clip: { x: 0, y: VIEW.height, width: VIEW.width, height: Math.min(1600, tall - VIEW.height) } }) });
      const [small, wide] = await this.onPhone(async () => [await this.shoot(), await this.page.evaluate(() => document.documentElement.scrollWidth)]);
      pictures.push({ label: 'Phone, 390 by 844, first view:', data: small });
      return { text: `Draft ${this.drafts} is open. ${this.report()}${wide > 392 ? ` On a phone the page is ${wide}px wide, so it scrolls sideways.` : ''} Look at the pictures as a demanding art director would before deciding what to do next.`, pictures };
    }, 45_000, 'That draft needs more memory than the browser has. Make it lighter.');
  }

  // Use a draft the way a visitor would.
  tryOut(html, title, steps, phone) {
    return this.guarded(async () => {
      await this.openDraft(html, title);
      const run = async () => {
        const notes = [];
        for (const s of steps) {
          try {
            if (s.click) {
              const byCss = /^[.#\[]|^[a-z]+[.#\[]/.test(s.click) ? this.page.locator(s.click) : this.page.getByText(s.click);
              const spot = (await byCss.count()) ? byCss.first() : this.page.getByRole('button', { name: s.click }).first();
              await spot.click({ timeout: 2000 });
            }
            if (s.type) await this.page.keyboard.type(String(s.type).slice(0, 200));
            if (s.press) { await this.page.keyboard.down(s.press); await this.page.waitForTimeout(Math.min(4000, Number(s.ms) || 60)); await this.page.keyboard.up(s.press); }
            if (s.wait) await this.page.waitForTimeout(Math.min(6000, Number(s.wait) || 0));
            if (!phone) await this.scan();
          } catch (e) { notes.push(`Step ${JSON.stringify(s)} failed: ${e.message.split('\n')[0]}`); }
        }
        const text = await this.page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 1200));
        return { text: [...notes, this.report(), `Visible text: ${text}`].join('\n'), pictures: [{ label: 'After the last step:', data: await this.shoot() }] };
      };
      return phone ? this.onPhone(run) : run();
    }, 75_000, 'That draft needs more memory than the browser has. Make it lighter.');
  }

  async read(rawUrl) {
    const url = await assertPublicUrl(rawUrl);
    if (!(await ready(this))) throw new Error('The browser is restarting; try again');
    this.parked = false;
    this.url = url;
    this.title = 'loading…';
    this.scanned = false;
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
    if (this.taskId) bus.emit('page', this.taskId);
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
    const host = new URL(this.url).hostname.replace(/^www\./, '');
    if (status < 400 && !/duckduckgo|jina\.ai|github\.com|^api\./.test(host)) {
      const style = await this.measureStyle();
      if (style && isDesigned(style)) emit('style', { taskId: this.taskId, host, title: (await this.page.title().catch(() => '')).slice(0, 120), ...style });
    }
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

  async claim(agentName, agentId, taskId) {
    this.taskId = taskId;
    this.url = '';
    this.title = '';
    this.boxes = [];
    this.agent = agentName;
    this.scanned = false;
    this.drafts = 0;
    this.agentId = agentId;
    this.announce();
  }

  release() {
    if (this.page) {
      this.wake();
      this.rest(3000);
      this.parked = true;
      this.page.goto('about:blank').catch(() => {}); // hand the page's memory back
    }
    this.agent = null;
    this.agentId = null;
    this.announce();
    this.taskId = null;
  }
}

export const slots = Array.from({ length: COUNT }, (_, i) => new Slot(i));
let stopping = false;

async function ready(slot) {
  for (let i = 0; i < 40 && !slot.page; i++) await new Promise((r) => setTimeout(r, 500));
  return !!slot.page;
}
export let browserError = null;

startMemoryGuard((index) => { slots[index].tooHeavy = true; });

// Each slot has a browser of its own, so when one goes down the others carry on.
async function launch(slot) {
  if (stopping) return;
  let up = false;
  try {
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || undefined,
      args: [MARK + slot.index, '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--mute-audio', '--renderer-process-limit=1', '--disable-site-isolation-trials', '--disable-features=IsolateOrigins,site-per-process', '--disable-extensions', `--js-flags=--max-old-space-size=${LITE ? 160 : 384}`],
    });
    up = true;
    slot.browser = browser;
    browser.on('disconnected', () => {
      slot.page = null;
      slot.browser = null;
      slot.asleep = false;
      clearTimeout(slot.nap);
      if (stopping) return;
      console.error(`[browsers] browser ${slot.index + 1} exited; relaunching`);
      setTimeout(() => launch(slot), 1000);
    });
    pinBrowser(slot.index);
    await slot.init(browser);
    pinBrowser(slot.index);
    if (!slot.agent) slot.rest(3000);
    slot.failures = 0;
    browserError = null;
  } catch (e) {
    const why = e.message.split('\n')[0];
    console.error(`[browsers] browser ${slot.index + 1} could not start:`, why);
    slot.failures = (slot.failures || 0) + 1;
    if (!slots.some((s) => s.page)) browserError = why;
    if (stopping || slot.failures > 20) return;
    if (up && slot.browser) killBrowser(slot.index); // up but unusable: its disconnect handler relaunches
    else if (!up) setTimeout(() => launch(slot), 3000); // never came up, so nothing else will retry
  }
}
export async function startBrowsers() {
  for (const s of slots) await launch(s); // one after another, which is kinder to a small server
  console.log(`[browsers] ${slots.filter((s) => s.page).length} live`);
}

export async function stopBrowsers() {
  stopping = true;
  for (const s of slots) s.wake();
  await Promise.race([Promise.all(slots.map((s) => s.browser && s.browser.close().catch(() => {}))), new Promise((r) => setTimeout(r, 2000))]);
  for (const s of slots) killBrowser(s.index); // whatever is left
}
