// The internet link: a Cloudflare quick tunnel run by cloudflared, if it is installed. A quick tunnel
// needs no account; cloudflared connects out to Cloudflare and forwards requests for a random
// https://….trycloudflare.com address to the share server on this computer. It ends when the app
// stops sharing or quits. See docs/SHARING.md.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

const URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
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

export class Tunnel {
  state: 'starting' | 'ready' | 'failed' = 'starting';
  url: string | null = null;
  error: string | null = null;
  private child: ChildProcess | null;
  private log = '';
  private stopped = false;
  private timer: NodeJS.Timeout;

  constructor(bin: string, port: number, onChange: () => void) {
    this.child = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const fail = (message: string): void => {
      if (this.state === 'failed') return;
      this.state = 'failed';
      this.error = message;
      clearTimeout(this.timer);
      this.stop();
      onChange();
    };
    const read = (chunk: Buffer): void => {
      this.log = (this.log + chunk.toString()).slice(-8000);
      if (this.state !== 'starting') return;
      const url = tunnelUrl(this.log);
      if (url) {
        this.url = url;
        this.state = 'ready';
        clearTimeout(this.timer);
        onChange();
      }
    };
    this.child.stdout?.on('data', read);
    this.child.stderr?.on('data', read);
    this.child.on('error', (e) => fail(`Could not start cloudflared: ${e.message}`));
    this.child.on('exit', (code) => {
      this.child = null;
      if (this.state === 'failed' || this.stopped) return;
      const last = this.log
        .split(/\r?\n/)
        .filter((l) => /\bERR\b|error/i.test(l))
        .pop();
      fail(`The internet link stopped${code !== null ? ` (cloudflared exited with code ${code})` : ''}.${last ? ` ${last.trim()}` : ''}`);
    });
    this.timer = setTimeout(() => fail('Cloudflare did not give an address within a minute. Check the internet connection and try again.'), START_TIMEOUT_MS);
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    const c = this.child;
    this.child = null;
    if (c && c.exitCode === null) c.kill();
  }
}
