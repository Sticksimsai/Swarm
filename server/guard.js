// Keeps the swarm's browsers on the public internet. Agents read untrusted pages,
// so a page must never be able to steer a browser at this server's own network.
import dns from 'node:dns/promises';
import net from 'node:net';

const ALLOW_LOCAL = process.env.ALLOW_LOCAL === '1'; // tests only

const blocked = new net.BlockList();
for (const [addr, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15],
]) blocked.addSubnet(addr, bits, 'ipv4');
blocked.addSubnet('::', 127, 'ipv6'); // :: and ::1
blocked.addSubnet('fc00::', 7, 'ipv6');
blocked.addSubnet('fe80::', 10, 'ipv6');

function isPrivate(address) {
  let a = address;
  if (a.startsWith('::ffff:')) a = a.slice(7);
  const family = net.isIP(a);
  if (!family) return true;
  return blocked.check(a, family === 4 ? 'ipv4' : 'ipv6');
}

const cache = new Map();

export async function hostAllowed(hostname) {
  if (ALLOW_LOCAL) return true;
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) return false;
  if (net.isIP(host)) return !isPrivate(host);
  const hit = cache.get(host);
  if (hit && hit.until > Date.now()) return hit.ok;
  let ok = false;
  try {
    const addrs = await dns.lookup(host, { all: true });
    ok = addrs.length > 0 && addrs.every((a) => !isPrivate(a.address));
  } catch {
    ok = false;
  }
  cache.set(host, { ok, until: Date.now() + 5 * 60_000 });
  if (cache.size > 5000) cache.clear();
  return ok;
}

export async function assertPublicUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('Not a valid URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http and https URLs can be opened');
  if (u.username || u.password) throw new Error('URLs with credentials are not allowed');
  if (!(await hostAllowed(u.hostname))) throw new Error('That address is not on the public internet');
  return u.toString();
}
