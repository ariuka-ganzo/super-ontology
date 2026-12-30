// Whether an internet link works yet. Cloudflare gives a quick tunnel's address at once, but the
// address can take from seconds to about 15 minutes to exist (cloudflare/cloudflared issue 1835).
// Someone who opens the link too early gets an error, and their computer remembers for a while that
// the address does not exist. So the app looks first, the way a viewer outside would, and shows the
// link only once it opens. It asks Cloudflare's own name servers, not this computer's DNS, so the
// check itself does not make this computer remember a "no".
import { promises as dns } from 'node:dns';
import { request } from 'node:https';

/** `unknown`: this network does not let the app look. */
export type Reach = 'yes' | 'no' | 'unknown';

const ZONE = 'trycloudflare.com';
let nameServers: string[] | null = null;

async function zoneServers(): Promise<string[]> {
  if (!nameServers) {
    const names = await dns.resolveNs(ZONE);
    nameServers = (await Promise.all(names.slice(0, 2).map((n) => dns.resolve4(n)))).map((a) => a[0]);
  }
  return nameServers;
}

/** The address behind a host name: null when it does not exist yet, undefined when nobody would say. */
async function addressOf(host: string, signal: AbortSignal): Promise<string | null | undefined> {
  try {
    const r = new dns.Resolver({ timeout: 3000, tries: 1 });
    r.setServers(await zoneServers());
    return (await r.resolve4(host))[0] ?? null;
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === 'ENOTFOUND' || code === 'ENODATA') return null;
  }
  // Networks that block other DNS servers usually let HTTPS through.
  try {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`, {
      headers: { accept: 'application/dns-json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)])
    });
    const answer = (await res.json()) as { Status?: number; Answer?: { type: number; data: string }[] };
    if (answer.Status !== 0 && answer.Status !== 3) return undefined;
    return answer.Answer?.find((a) => a.type === 1)?.data ?? null;
  } catch {
    return undefined;
  }
}

/** Opens `url` from the outside and looks for `expected` in the answer. */
export async function reachable(url: string, expected: string, signal: AbortSignal): Promise<Reach> {
  const { hostname, pathname } = new URL(url);
  const address = await addressOf(hostname, signal);
  if (address === undefined) return 'unknown';
  if (address === null) return 'no';
  return new Promise((done) => {
    const req = request({ host: address, servername: hostname, path: pathname, headers: { Host: hostname }, timeout: 8000, signal }, (res) => {
      let body = '';
      res.on('data', (d: Buffer) => {
        if (body.length < 1000) body += d.toString();
      });
      res.on('end', () => done(res.statusCode === 200 && body === expected ? 'yes' : 'no'));
      res.on('error', () => done('unknown'));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => done('unknown'));
    req.end();
  });
}
