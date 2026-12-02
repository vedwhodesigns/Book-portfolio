// Links fetched on someone's say-so (imports, link previews) may only reach the public internet, never this PC's own
// network (router admin pages, other devices, the PC itself). Redirects are followed by hand and checked the same way.
import dns from 'node:dns/promises';
import net from 'node:net';
import { HttpError, fetchT } from './core.js';

function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return privateIp(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}

export async function assertPublicUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new HttpError(400, 'That is not a valid link.'); }
  if (!/^https?:$/.test(u.protocol)) throw new HttpError(400, 'Only http(s) links are allowed.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map((x) => x.address);
  // (a name that doesn't resolve can't reach anything either; fetch will report it)
  if (addrs.some(privateIp)) throw new HttpError(400, 'That link points inside your own network, which Postroom does not open.');
  return u;
}

/** fetch() for outside links: public addresses only, redirects checked one by one (at most 5). */
export async function fetchPublic(url, init = {}, timeoutMs = 60000) {
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    const u = await assertPublicUrl(current);
    const r = await fetchT(u.href, { ...init, redirect: 'manual' }, timeoutMs);
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      current = new URL(r.headers.get('location'), u).href;
      continue;
    }
    return r;
  }
  throw new HttpError(400, 'That link redirects too many times.');
}

export { privateIp as _privateIp };
