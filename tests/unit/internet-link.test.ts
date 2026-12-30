import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BUILDS, ensureCloudflared, ownCopy, type Build } from '../../src/main/share/cloudflared';
import type { Reach } from '../../src/main/share/reach';
import { ShareServer } from '../../src/main/share/server';
import { tooMany, Tunnel, type TunnelOptions } from '../../src/main/share/tunnel';
import type { ShareStatus } from '@shared/api';
import type { Project } from '@shared/types';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'link-'));
  mkdirSync(join(dir, 'renderer'));
  writeFileSync(join(dir, 'renderer', 'index.html'), '<!doctype html><title>app</title>');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const until = async (what: () => boolean): Promise<void> => {
  for (let i = 0; i < 400 && !what(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(what()).toBe(true);
};
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

describe('getting cloudflared', () => {
  const program = 'the real program';
  const build: Build = { asset: 'cloudflared-test', size: program.length, sha256: sha(program) };
  const answers = (body: string, status = 200): { fetch: typeof fetch; asked: string[] } => {
    const asked: string[] = [];
    return { asked, fetch: (async (url: string) => (asked.push(url), new Response(body, { status }))) as unknown as typeof fetch };
  };
  const signal = new AbortController().signal;

  it('has an exact file for every system the app runs on', () => {
    for (const k of ['win32-x64', 'win32-arm64', 'darwin-x64', 'darwin-arm64', 'linux-x64', 'linux-arm64']) {
      expect(BUILDS[k].sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(!!BUILDS[k].binary).toBe(k.startsWith('darwin'));
    }
  });

  it('downloads it once, and removes the version before', async () => {
    const tools = join(dir, 'once');
    mkdirSync(tools);
    writeFileSync(join(tools, 'cloudflared-2020.1.1.exe'), 'old');
    const a = answers(program);
    const seen: number[] = [];
    const opts = { dir: tools, signal, fetch: a.fetch, platform: 'win32' as const, build };
    const bin = await ensureCloudflared({ ...opts, onProgress: (p) => seen.push(p.done / p.total) });
    expect(bin).toBe(ownCopy(tools, 'win32'));
    expect(readFileSync(bin, 'utf8')).toBe(program);
    expect(seen.at(-1)).toBe(1);
    expect(a.asked[0]).toMatch(/^https:\/\/github\.com\/cloudflare\/cloudflared\/releases\/download\/[\d.]+\/cloudflared-test$/);
    expect(await ensureCloudflared(opts)).toBe(bin);
    expect(a.asked.length).toBe(1);
    expect(readdirSync(tools).length).toBe(1);
    // A copy that was changed is replaced, never run.
    writeFileSync(bin, 'something else');
    await ensureCloudflared(opts);
    expect(a.asked.length).toBe(2);
    expect(readFileSync(bin, 'utf8')).toBe(program);
  });

  it('refuses a file that is not the genuine one, and leaves nothing behind', async () => {
    for (const body of ['the evil program', 'x'.repeat(100), 'short']) {
      const tools = join(dir, `bad-${body.length}`);
      await expect(ensureCloudflared({ dir: tools, signal, fetch: answers(body).fetch, platform: 'win32', build })).rejects.toThrow(
        /not the file it should be/
      );
      expect(readdirSync(tools)).toEqual([]);
    }
  });

  it('says what to do when the download fails', async () => {
    const tools = join(dir, 'down');
    await expect(ensureCloudflared({ dir: tools, signal, fetch: answers('', 503).fetch, platform: 'win32', build })).rejects.toThrow(/503.*try again/);
    expect(existsSync(ownCopy(tools, 'win32'))).toBe(false);
  });
});

describe('the internet link', () => {
  const says = (text: string, thenExit = false): NonNullable<TunnelOptions['spawn']> => {
    const script = `console.error(${JSON.stringify(text)}); ${thenExit ? 'process.exitCode = 1' : 'setInterval(() => {}, 1000)'}`;
    return () => spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  };
  const address = 'INF |  https://brave-otter.trycloudflare.com  |';
  const start = (o: Partial<TunnelOptions>): { t: Tunnel; states: string[] } => {
    const states: string[] = [];
    const t: Tunnel = new Tunnel({
      bin: async () => 'cloudflared',
      port: 1,
      probe: { path: '/p', answer: 'ok' },
      onChange: () => states.push(t.state),
      spawn: says(address),
      waits: { look: 5, retry: [5, 5] },
      ...o
    });
    return { t, states };
  };

  it('shows the link only once it works from outside', async () => {
    const looks: Reach[] = ['no', 'unknown', 'no', 'yes'];
    const asked: string[] = [];
    const urls: (string | null)[] = [];
    const { t, states } = start({
      reach: async (url) => {
        asked.push(url);
        urls.push(t.url);
        return looks.shift() ?? 'yes';
      }
    });
    await until(() => t.state === 'ready');
    expect(states).toEqual(['starting', 'checking', 'ready']);
    expect(urls).toEqual([null, null, null, null]);
    expect(asked[0]).toBe('https://brave-otter.trycloudflare.com/p');
    expect(t).toMatchObject({ url: 'https://brave-otter.trycloudflare.com', unchecked: false });
    t.stop();
  });

  it('gives up on an address that never works, and says so', async () => {
    const { t } = start({ reach: async () => 'no', waits: { look: 5, giveUp: 40 } });
    await until(() => t.state === 'failed');
    expect(t.url).toBeNull();
    expect(t.error).toMatch(/did not start to work/);
  });

  it('shows the link with a warning when the network does not let the app look', async () => {
    const { t } = start({ reach: async () => 'unknown', waits: { look: 5, blind: 30 } });
    await until(() => t.state === 'ready');
    expect(t.unchecked).toBe(true);
    t.stop();
  });

  it('asks again when Cloudflare is busy, then stops asking', async () => {
    const busy = 'quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed';
    expect(tooMany(busy)).toBe(true);
    expect(tooMany(address)).toBe(false);
    let n = 0;
    const { t } = start({ spawn: (...a) => (++n === 1 ? says(busy, true) : says(address))(...a), reach: async () => 'yes' });
    await until(() => t.state === 'ready');
    expect(n).toBe(2);
    t.stop();
    const never = start({ spawn: says(busy, true) }).t;
    await until(() => never.state === 'failed');
    expect(never.error).toMatch(/too many/);
  });

  it('fails when cloudflared stops later, and never speaks up after sharing ended', async () => {
    let child: ReturnType<typeof spawn> | null = null;
    const { t } = start({ spawn: (...a) => (child = says(address)(...a)) as ReturnType<NonNullable<TunnelOptions['spawn']>>, reach: async () => 'yes' });
    await until(() => t.state === 'ready');
    (child as ReturnType<typeof spawn> | null)?.kill();
    await until(() => t.state === 'failed');
    expect(t.url).toBeNull();

    const other = start({ bin: (signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason))) });
    other.t.stop();
    await new Promise((r) => setTimeout(r, 20));
    expect(other.states).toEqual([]);
  });
});

describe('the access code', () => {
  const project = { name: 'P', model: { tables: [], relationships: [], calcs: [] }, worksheets: [], dashboards: [] } as unknown as Project;
  const scope = { dashboardIds: [], explore: true };
  let server: ShareServer;
  let s: ShareStatus;
  let base: string;
  beforeAll(async () => {
    server = new ShareServer({
      engine: { query: async () => ({}) as never, cancel: () => undefined },
      rendererDir: join(dir, 'renderer'),
      cloudflared: () => null,
      tunnel: { bin: async () => Promise.reject(new Error('not in this test')) }
    });
    s = await server.start('internet', scope, project, true);
    base = s.localUrl ?? '';
  });
  afterAll(() => server.stop());

  /** With `ip`, as Cloudflare passes a viewer's request on. */
  const unlock = (code: unknown, ip?: string): Promise<Response> =>
    fetch(`${base}api/unlock`, {
      method: 'POST',
      body: JSON.stringify({ code }),
      headers: ip ? { 'cf-connecting-ip': ip, 'x-forwarded-proto': 'https' } : {}
    });

  it('keeps everything about the project back until the code is typed', async () => {
    expect(s.code).toMatch(/^\d{8}$/);
    // The page itself is only the app's own interface; it has to load to ask for the code.
    expect((await fetch(base)).status).toBe(200);
    for (const path of ['shared', 'version', 'nonsense']) {
      const r = await fetch(`${base}api/${path}`);
      expect(r.status).toBe(401);
      expect(await r.json()).toEqual({ error: 'This link asks for an access code.', code: 'locked' });
    }
    expect((await fetch(`${base}api/query`, { method: 'POST', body: '{}' })).status).toBe(401);
    expect((await fetch(`${base}api/shared`, { headers: { cookie: 'super-ontology-share=guess' } })).status).toBe(401);
    expect(server.status().viewers).toBe(0);

    expect((await unlock('00')).status).toBe(403);
    expect((await unlock({ toString: 'x' })).status).toBe(403);
    const ok = await unlock(`${s.code?.slice(0, 4)} ${s.code?.slice(4)}`);
    expect(ok.status).toBe(200);
    const cookie = ok.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/HttpOnly; SameSite=Strict$/);
    expect(cookie).toContain(`Path=${new URL(base).pathname};`);
    expect((await fetch(`${base}api/shared`, { headers: { cookie: `a=b; ${cookie.split(';')[0]}` } })).status).toBe(200);
    expect(server.status().viewers).toBe(1);
  });

  it('marks the cookie for HTTPS only over the internet', async () => {
    expect((await unlock(s.code, '203.0.113.9')).headers.get('set-cookie')).toMatch(/; Secure$/);
  });

  it('limits guesses, for one viewer and for all of them together', async () => {
    const guesses = await Promise.all(Array.from({ length: 12 }, () => unlock('11', '198.51.100.1')));
    expect(guesses.filter((r) => r.status === 403).length).toBe(5);
    // Not even the right code gets through now, but another viewer is not held up.
    expect((await unlock(s.code, '198.51.100.1')).status).toBe(429);
    expect((await unlock(s.code, '198.51.100.2')).status).toBe(200);
    for (let i = 0; i < 40; i++) await unlock('11', `192.0.2.${i}`);
    expect((await unlock(s.code, '198.51.100.3')).status).toBe(429);
  });

  it('ends with the share: the next one has another code and another cookie', async () => {
    const first = s.code;
    const cookie = 'super-ontology-share=';
    const again = await server.start('local', scope, project);
    expect(again.code).toBeUndefined();
    expect((await fetch(`${again.localUrl}api/version`)).status).toBe(200);
    const third = await server.start('internet', scope, project, true);
    expect(third.code).not.toBe(first);
    expect((await fetch(`${third.localUrl}api/version`, { headers: { cookie } })).status).toBe(401);
  });

  it('answers the check from outside without giving anything away', async () => {
    const probes: string[] = [];
    const x = new ShareServer({
      engine: { query: async () => ({}) as never, cancel: () => undefined },
      rendererDir: join(dir, 'renderer'),
      tunnel: {
        bin: async () => 'x',
        spawn: () =>
          spawn(process.execPath, ['-e', "console.log('https://a-b.trycloudflare.com'); setInterval(() => {}, 1000)"], {
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true
          }),
        reach: async (url, expected) => (probes.push(new URL(url).pathname, expected), 'yes')
      }
    });
    try {
      const st = await x.start('internet', scope, project);
      expect(st.internetUrl).toBeUndefined();
      await until(() => x.status().tunnel === 'ready');
      const secret = new URL(st.localUrl ?? '').pathname;
      expect(x.status().internetUrl).toBe(`https://a-b.trycloudflare.com${secret}`);
      expect(probes[0]).not.toContain(secret.replaceAll('/', ''));
      const body = await new Promise<string>((ok, no) =>
        request(new URL(probes[0], st.localUrl), (r) => r.setEncoding('utf8').on('data', ok))
          .on('error', no)
          .end()
      );
      expect(body).toBe(probes[1]);
    } finally {
      await x.stop();
    }
  });
});
