// Memory guard for small servers. Adds up the memory of this process and its browser that the system
// cannot reclaim (program files mapped from disk can be, so they are left out), and when
// that nears the limit stops the browser (it comes straight back), so one heavy page cannot take the server down.
import fs from 'node:fs';

const LIMIT_MB = Number(process.env.MEMORY_LIMIT_MB || (process.env.LITE === '1' ? 360 : 0));

function family() {
  const kids = new Map();
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${d}/stat`, 'utf8');
      const ppid = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1];
      if (!kids.has(ppid)) kids.set(ppid, []);
      kids.get(ppid).push(d);
    } catch { /* already gone */ }
  }
  const out = [String(process.pid)];
  for (let i = 0; i < out.length; i++) out.push(...(kids.get(out[i]) || []));
  return out;
}

// Asking a stuck browser to close can wait for ever, so take it down outright. The pool relaunches it.
export function killBrowser() {
  let pids = [];
  try { pids = family().slice(1); } catch { return; }
  for (const p of pids) {
    try {
      process.kill(Number(p), 'SIGKILL');
    } catch { /* already gone */ }
  }
}

export function startMemoryGuard(onTrip) {
  if (!LIMIT_MB || !fs.existsSync('/proc/self/smaps_rollup')) return;
  let restUntil = 0;
  setInterval(() => {
    if (Date.now() < restUntil) return;
    const pids = family();
    let kb = 0;
    for (const p of pids) {
      try {
        const text = fs.readFileSync(`/proc/${p}/smaps_rollup`, 'utf8');
        for (const m of text.matchAll(/^Pss_(?:Anon|Shmem):\s+(\d+)/gm)) kb += Number(m[1]);
      } catch { /* already gone */ }
    }
    if (kb / 1024 < LIMIT_MB) return;
    restUntil = Date.now() + 3000;
    console.error(`[memory] ${Math.round(kb / 1024)} MB in use, limit ${LIMIT_MB}; dropping the open page`);
    onTrip();
    killBrowser();
  }, 100).unref();
}
