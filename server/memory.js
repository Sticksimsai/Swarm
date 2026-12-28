// Memory guard for small servers. Every browser runs as its own family of processes, marked with its
// number on the command line, so a heavy page costs only the swarm that opened it. Memory the system can
// reclaim (program files mapped from disk) is left out of the sums.
import fs from 'node:fs';
import { execFile } from 'node:child_process';

const LITE = process.env.LITE === '1';
const TOTAL_MB = Number(process.env.MEMORY_LIMIT_MB || (LITE ? 360 : 0)); // this process and every browser
const EACH_MB = Number(process.env.BROWSER_LIMIT_MB || 0); // any one browser
const EVERY_MS = LITE ? 100 : 400;
export const MARK = '--swarm-slot=';

// The processes under this one: { own: [pid], 0: [pids of browser 0], 1: ... }
function families() {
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
  const out = { own: [String(process.pid)] };
  const walk = (pid, slot) => {
    for (const k of kids.get(pid) || []) {
      let mine = slot;
      if (mine == null) try { mine = (new RegExp(MARK + '(\\d+)').exec(fs.readFileSync(`/proc/${k}/cmdline`, 'utf8')) || [])[1]; } catch { /* already gone */ }
      if (mine != null) (out[mine] ||= []).push(k);
      walk(k, mine ?? null);
    }
  };
  walk(String(process.pid), null);
  return out;
}

// A page goes on animating while its agent thinks, which can be most of a run, so between steps the whole
// browser is put to sleep. It keeps its place and its memory and uses no processor at all.
export function sleepBrowser(slot, asleep) {
  let pids = [];
  try { pids = families()[slot] || []; } catch { return; }
  for (const p of pids) {
    try { process.kill(Number(p), asleep ? 'SIGSTOP' : 'SIGCONT'); } catch { /* already gone */ }
  }
}

// All browsers share one processor core, so however hard a page works the site itself still gets its turn.
let core = null;
try {
  const list = /Cpus_allowed_list:\s*(\S+)/.exec(fs.readFileSync('/proc/self/status', 'utf8'))[1].split(',').flatMap((r) => { const [a, b = a] = r.split('-').map(Number); return Array.from({ length: b - a + 1 }, (_, i) => a + i); });
  if (list.length > 1) core = list[Math.floor(Math.random() * list.length)];
} catch { /* not Linux */ }
export function pinBrowser(slot) {
  if (core == null) return;
  let pids = [];
  try { pids = families()[slot] || []; } catch { return; }
  for (const p of pids) execFile('taskset', ['-acp', String(core), p], () => {}); // later processes inherit it
}

// Asking a stuck browser to close can wait for ever, so take it down outright. The pool relaunches it.
export function killBrowser(slot) {
  let pids = [];
  try { pids = families()[slot] || []; } catch { return; }
  for (const p of pids) {
    try { process.kill(Number(p), 'SIGKILL'); } catch { /* already gone */ }
  }
}

export function startMemoryGuard(onTrip) {
  if (!(TOTAL_MB || EACH_MB) || !fs.existsSync('/proc/self/smaps_rollup')) return;
  let restUntil = 0;
  setInterval(() => {
    if (Date.now() < restUntil) return;
    let total = 0;
    const use = [];
    for (const [slot, pids] of Object.entries(families())) {
      let kb = 0;
      // a quick reading first; the exact one costs far more and only matters near a limit
      let rough = 0;
      for (const p of pids) try { const [, all, shared] = fs.readFileSync(`/proc/${p}/statm`, 'utf8').split(' ').map(Number); rough += ((all - shared) * 4) / 1024; } catch { /* already gone */ }
      if (!LITE && rough < (EACH_MB || TOTAL_MB) * 0.5) { total += rough; if (slot !== 'own') use.push({ slot: Number(slot), mb: rough }); continue; }
      for (const p of pids) {
        try {
          const text = fs.readFileSync(`/proc/${p}/smaps_rollup`, 'utf8');
          for (const m of text.matchAll(/^Pss_(?:Anon|Shmem):\s+(\d+)/gm)) kb += Number(m[1]);
        } catch { /* already gone */ }
      }
      total += kb / 1024;
      if (slot !== 'own') use.push({ slot: Number(slot), mb: kb / 1024 });
    }
    use.sort((a, b) => b.mb - a.mb);
    const worst = use[0];
    if (!worst || !((TOTAL_MB && total >= TOTAL_MB) || (EACH_MB && worst.mb >= EACH_MB))) return;
    restUntil = Date.now() + 1500;
    console.error(`[memory] ${Math.round(total)} MB in use, ${Math.round(worst.mb)} of it by browser ${worst.slot + 1}; dropping its page`);
    onTrip(worst.slot);
    killBrowser(worst.slot);
  }, EVERY_MS).unref();
}
