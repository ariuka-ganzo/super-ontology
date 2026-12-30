// The internet link: a Cloudflare quick tunnel run by cloudflared. A quick tunnel needs no account;
// cloudflared connects out to Cloudflare and forwards requests for a random
// https://….trycloudflare.com address to the share server on this computer. It ends when the app
// stops sharing or quits. The steps: get cloudflared, ask for an address, wait until the address
// works for someone outside, and only then show it. See docs/SHARING.md.
import { spawn, type ChildProcess, type ChildProcessByStdio } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Progress } from './cloudflared';
import { reachable, type Reach } from './reach';

// Not api.trycloudflare.com, where cloudflared asks for an address: its errors name it.
const URL_RE = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/i;
const START_TIMEOUT_MS = 60_000;

/** Where cloudflared is: the CLOUDFLARED_PATH variable, the PATH, then where its installers put it. */
export function findCloudflared(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const exe = platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const candidates: string[] = [];
  if (env['CLOUDFLARED_PATH']) candidates.push(env['CLOUDFLARED_PATH']);
  for (const dir of (env['PATH'] ?? env['Path'] ?? '').split(delimiter)) if (dir) candidates.push(join(dir, exe));
  if (platform === 'win32') {
    // winget and the MSI installer. An app started before the install does not see the new PATH.
    for (const v of ['ProgramFiles(x86)', 'ProgramFiles']) if (env[v]) candidates.push(join(env[v] as string, 'cloudflared', exe));
    if (env['LOCALAPPDATA']) candidates.push(join(env['LOCALAPPDATA'], 'Microsoft', 'WinGet', 'Links', exe));
  } else candidates.push('/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', '/usr/bin/cloudflared');
  return candidates.find((c) => existsSync(c)) ?? null;
}

/** The quick tunnel's address in cloudflared's output, if it is there. */
export function tunnelUrl(output: string): string | null {
  return URL_RE.exec(output)?.[0] ?? null;
}

/** Whether cloudflared's output says Cloudflare refused because of too many new tunnels. */
export function tooMany(output: string): boolean {
  return /status(?: code)?:? 429|too many requests/i.test(output);
}

function run(bin: string, port: number): ChildProcessByStdio<null, Readable, Readable> {
  return spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

export interface TunnelOptions {
  /** Finds cloudflared, or downloads it. */
  bin(signal: AbortSignal, onProgress: Progress): Promise<string>;
  port: number;
  /** A path on the share server and its answer, to see from outside that the link works. */
  probe: { path: string; answer: string };
  onChange(): void;
  /** Tests: another way to look, and shorter waits. */
  reach?: (url: string, expected: string, signal: AbortSignal) => Promise<Reach>;
  waits?: Partial<typeof WAITS>;
  /** Tests: another program in place of cloudflared. */
  spawn?: typeof run;
}

const WAITS = {
  /** Before asking again, when Cloudflare says too many tunnels are being made. */
  retry: [5_000, 15_000, 30_000],
  /** Between two looks at the address. */
  look: 3_000,
  /** When the app cannot look at all, how long before it shows the link anyway. */
  blind: 60_000,
  /** When to give up on the address. */
  giveUp: 20 * 60_000
};

export class Tunnel {
  state: 'downloading' | 'starting' | 'checking' | 'ready' | 'failed' = 'starting';
  /** The address, once it works. */
  url: string | null = null;
  error: string | null = null;
  download: { done: number; total: number } | null = null;
  /** The link is shown without having been looked at from outside. */
  unchecked = false;
  private child: ChildProcess | null = null;
  private readonly abort = new AbortController();
  private readonly waits: typeof WAITS;

  constructor(private readonly opts: TunnelOptions) {
    this.waits = { ...WAITS, ...opts.waits };
    void this.run().catch((e: Error) => this.fail(e.message));
  }

  private set(state: Tunnel['state']): void {
    if (this.abort.signal.aborted) return;
    this.state = state;
    this.opts.onChange();
  }

  private fail(message: string): void {
    if (this.abort.signal.aborted) return;
    this.error = message;
    this.url = null;
    this.set('failed');
    this.stop();
  }

  private async run(): Promise<void> {
    const signal = this.abort.signal;
    let shown = 0;
    const bin = await this.opts.bin(signal, (p) => {
      // A step of the progress bar at a time, not every block of the download.
      const step = Math.floor((p.done / p.total) * 50) + 1;
      this.download = p;
      if (step === shown) return;
      shown = step;
      this.set('downloading');
    });
    signal.throwIfAborted();
    this.download = null;
    this.set('starting');
    let url: string | null = null;
    for (let i = 0; !url; i++) {
      try {
        url = await this.launch(bin);
      } catch (e) {
        if (!(e instanceof Busy)) throw e;
        if (i >= this.waits.retry.length)
          throw new Error('Cloudflare is not giving out new addresses right now, because too many were asked for. Try again in a few minutes.');
        await sleep(this.waits.retry[i], undefined, { signal });
      }
    }
    this.set('checking');
    const start = Date.now();
    let lastAnswer = start;
    for (;;) {
      const r = await (this.opts.reach ?? reachable)(url + this.opts.probe.path, this.opts.probe.answer, signal);
      signal.throwIfAborted();
      if (r !== 'unknown') lastAnswer = Date.now();
      this.unchecked = r === 'unknown' && Date.now() - lastAnswer >= this.waits.blind;
      if (r === 'yes' || this.unchecked) break;
      if (Date.now() - start > this.waits.giveUp)
        throw new Error(
          'Cloudflare gave an address, but it did not start to work. This is a problem on Cloudflare’s side. Try again later, or share on your network instead.'
        );
      await sleep(this.waits.look, undefined, { signal });
    }
    this.url = url;
    this.set('ready');
  }

  /** Starts cloudflared and gives the address it gets. If cloudflared ends later, the link has failed. */
  private launch(bin: string): Promise<string> {
    return new Promise((ok, no) => {
      const child = (this.opts.spawn ?? run)(bin, this.opts.port);
      this.child = child;
      let log = '';
      let given = false;
      const timer = setTimeout(() => {
        child.kill();
        no(new Error('Cloudflare did not give an address within a minute. Check the internet connection and try again.'));
      }, START_TIMEOUT_MS);
      const read = (chunk: Buffer): void => {
        log = (log + chunk.toString()).slice(-8000);
        const url = given ? null : tunnelUrl(log);
        if (!url) return;
        given = true;
        clearTimeout(timer);
        ok(url);
      };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      child.on('error', (e) => {
        clearTimeout(timer);
        no(new Error(`Could not start Cloudflare’s program: ${e.message}`));
      });
      // Not "exit": the last lines of its output can come after that.
      child.on('close', (code) => {
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        if (!given && tooMany(log)) return no(new Busy());
        const last = log
          .split(/\r?\n/)
          .filter((l) => /\bERR\b|error|failed/i.test(l))
          .pop();
        const message = `The internet link stopped${code !== null ? ` (cloudflared exited with code ${code})` : ''}.${last ? ` ${last.trim()}` : ''}`;
        if (given) this.fail(message);
        else no(new Error(message));
      });
    });
  }

  stop(): void {
    this.abort.abort();
    const c = this.child;
    this.child = null;
    if (c && c.exitCode === null) c.kill();
  }
}

class Busy extends Error {}
