// Gets Cloudflare's cloudflared program for the internet link, so nobody has to install it by hand.
// One exact version is downloaded from Cloudflare's GitHub releases, only when the owner starts an
// internet link and has no cloudflared yet. It runs only if its SHA-256 is the one written here,
// which is checked again before every use. See docs/SHARING.md.
//
// To move to a newer version: change VERSION and every hash and size below. The hashes of the
// downloads are on the release page; `binary` is the hash of the program inside a Mac archive.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, promises as fs } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

export const VERSION = '2026.12.2';
const BASE = `https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/`;
/** Without a byte for this long, the download has stalled. */
const STALL_MS = 30_000;

export interface Build {
  /** The file on the release page. A .tgz holds the program as "cloudflared". */
  asset: string;
  /** Its size in bytes, for the progress. */
  size: number;
  sha256: string;
  /** The program's own SHA-256, when the download is an archive. */
  binary?: string;
}

export const BUILDS: Record<string, Build> = {
  'win32-x64': {
    asset: 'cloudflared-windows-amd64.exe',
    size: 56_006_800,
    sha256: '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264'
  },
  'darwin-x64': {
    asset: 'cloudflared-darwin-amd64.tgz',
    size: 22_082_726,
    sha256: 'f64432dc7b116f78f70853900cc2bb2fd8bc2d9b38acd704b23dcdce2cacfa97',
    binary: '9baf2bba0c2d8e7cf4e78e7a452cd69a045d4c02d4b46e2267d2bb8e5230bbe7'
  },
  'darwin-arm64': {
    asset: 'cloudflared-darwin-arm64.tgz',
    size: 20_120_113,
    sha256: '9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3',
    binary: 'fc141a98e7ea45a691b9c5b72fde614b1e5f17bf4ae3e499084a8da6d6595082'
  },
  'linux-x64': {
    asset: 'cloudflared-linux-amd64',
    size: 40_733_367,
    sha256: '758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2'
  },
  'linux-arm64': {
    asset: 'cloudflared-linux-arm64',
    size: 38_129_246,
    sha256: '4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947'
  }
};
// Cloudflare makes no Windows on Arm build; Windows runs the x64 one there.
BUILDS['win32-arm64'] = BUILDS['win32-x64'];

export type Progress = (p: { done: number; total: number }) => void;

export interface EnsureOptions {
  /** The app's own folder for the program. */
  dir: string;
  signal: AbortSignal;
  onProgress?: Progress;
  /** Tests: another download, system or build. */
  fetch?: typeof fetch;
  platform?: NodeJS.Platform;
  build?: Build;
}

/** Where the app keeps its own copy of this version. */
export function ownCopy(dir: string, platform: NodeJS.Platform = process.platform): string {
  return join(dir, `cloudflared-${VERSION}${platform === 'win32' ? '.exe' : ''}`);
}

async function hashOf(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/** The app's own cloudflared, downloaded first if it is not there or is not the file it should be. */
export async function ensureCloudflared(opts: EnsureOptions): Promise<string> {
  const platform = opts.platform ?? process.platform;
  const build = opts.build ?? BUILDS[`${platform}-${process.arch}`];
  if (!build) throw new Error('The internet link does not work on this kind of computer: Cloudflare has no cloudflared program for it.');
  const bin = ownCopy(opts.dir, platform);
  if (existsSync(bin) && (await hashOf(bin)) === (build.binary ?? build.sha256)) return bin;

  await fs.mkdir(opts.dir, { recursive: true });
  // Its own folder, so a download that was cut off never looks like the program.
  const tmp = await fs.mkdtemp(join(opts.dir, 'download-'));
  try {
    const file = join(tmp, build.binary ? 'cloudflared.tgz' : 'program');
    await download(build, file, opts);
    let program = file;
    if (build.binary) {
      // macOS comes with tar.
      await promisify(execFile)('tar', ['-xzf', file, '-C', tmp, 'cloudflared'], { windowsHide: true });
      program = join(tmp, 'cloudflared');
      if ((await hashOf(program)) !== build.binary) throw new Error(MISMATCH);
    }
    opts.signal.throwIfAborted();
    if (platform !== 'win32') await fs.chmod(program, 0o755);
    await fs.rm(bin, { force: true });
    // On Windows the virus scanner can hold a new program for a moment.
    for (let i = 0; ; i++) {
      try {
        await fs.rename(program, bin);
        break;
      } catch (e) {
        if (i >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes((e as { code?: string }).code ?? '')) throw e;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
  // Earlier versions the app downloaded are of no more use.
  for (const name of await fs.readdir(opts.dir).catch(() => [] as string[]))
    if (/^cloudflared-\d/.test(name) && join(opts.dir, name) !== bin) await fs.rm(join(opts.dir, name), { force: true }).catch(() => undefined);
  return bin;
}

const MISMATCH = 'The downloaded Cloudflare program is not the file it should be, so it was deleted and not run. Try again.';

async function download(build: Build, to: string, opts: EnsureOptions): Promise<void> {
  const stalled = new AbortController();
  let timer = setTimeout(() => stalled.abort(), STALL_MS);
  const signal = AbortSignal.any([opts.signal, stalled.signal]);
  const out = await fs.open(to, 'wx');
  try {
    const res = await (opts.fetch ?? fetch)(BASE + build.asset, { signal });
    if (!res.ok || !res.body) throw new Error(`the download answered ${res.status}`);
    const hash = createHash('sha256');
    let done = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      clearTimeout(timer);
      timer = setTimeout(() => stalled.abort(), STALL_MS);
      done += chunk.length;
      if (done > build.size) throw new Error(MISMATCH);
      hash.update(chunk);
      await out.write(chunk);
      opts.onProgress?.({ done, total: build.size });
    }
    if (hash.digest('hex') !== build.sha256) throw new Error(MISMATCH);
  } catch (e) {
    if (opts.signal.aborted) throw opts.signal.reason;
    const message = (e as Error).message;
    if (message === MISMATCH) throw e;
    throw new Error(
      `Could not download Cloudflare's program (${stalled.signal.aborted ? 'the download stalled' : message}). Check the internet connection and try again.`
    );
  } finally {
    clearTimeout(timer);
    await out.close();
  }
}
