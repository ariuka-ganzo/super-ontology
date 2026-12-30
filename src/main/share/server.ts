// The share server: while the owner shares, the app serves its own interface and the shared project
// to browsers, and runs their queries on this computer's engine. Nothing is uploaded: the link works
// only while the app is running and sharing. See docs/SHARING.md.
//
// Every address starts with a random secret (/<token>/…). Requests without it get a plain 404, so the
// server reveals nothing to someone who only knows the address and port.
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import type { QueryRequest, ShareStatus } from '@shared/api';
import { z } from 'zod';
import { calcSchema, queryRequestSchema } from '@shared/schema';
import { dashboardFields, hiddenFields, ShareDenied, sharedProject, viewerModel, type ShareMode, type ShareScope } from '@shared/share/share';
import type { Project, QueryResult } from '@shared/types';
import { allowThroughFirewall, checkFirewall, type FirewallCheck } from './firewall';
import { ensureCloudflared, ownCopy } from './cloudflared';
import { findCloudflared, Tunnel, type TunnelOptions } from './tunnel';

export interface QueryEngine {
  query(req: QueryRequest): Promise<QueryResult>;
  cancel(requestId: string): Promise<void> | void;
}

export interface ShareServerOptions {
  engine: QueryEngine;
  /** The built interface: out/renderer. */
  rendererDir: string;
  /** Called whenever the status changes. */
  onChange?: () => void;
  /** Where the app keeps the cloudflared it downloads. */
  toolsDir?: string;
  /** Tests: where cloudflared is installed, or null for nowhere. Defaults to looking for it. */
  cloudflared?: () => string | null;
  /** Tests: another way to get cloudflared, and to see whether the link works. */
  tunnel?: Partial<Pick<TunnelOptions, 'bin' | 'reach' | 'waits' | 'spawn'>>;
  /** Tests: what the firewall does to the app. Defaults to asking Windows about this program. */
  firewall?: { check(): Promise<FirewallCheck | null>; allow(kinds: FirewallCheck['blocked']): Promise<void> };
}

const MAX_BODY = 4 * 1024 * 1024;
const MAX_IN_FLIGHT = 8;
const QUERY_TIMEOUT_MS = 120_000;
const VIEWER_WINDOW_MS = 120_000;
/** Wrong access codes let through in a minute, from one viewer and from all of them. */
const MAX_WRONG = 5;
const MAX_WRONG_ALL = 30;
const WRONG_WINDOW_MS = 60_000;
const READY = 'super-ontology-ready';

// Viewers' queries run on the owner's model (see viewerModel), so of theirs only the calculations are read.
const viewerQuerySchema = queryRequestSchema.extend({ model: z.object({ calcs: z.array(calcSchema).max(2000) }) });

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm'
};

// The same policy as the app window (src/renderer/index.html), and the page may not be framed.
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code = 'invalid'
  ) {
    super(message);
  }
}

/** This computer's addresses on its networks, for the links other devices use. */
export function lanAddresses(): { address: string; name: string }[] {
  const out: { address: string; name: string }[] = [];
  for (const [name, list] of Object.entries(networkInterfaces()))
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) out.push({ address: a.address, name });
  return out;
}

export class ShareServer {
  private server: Server | null = null;
  private token = '';
  private port = 0;
  private mode: ShareMode = 'local';
  private scope: ShareScope = { dashboardIds: [], explore: false };
  private owner: Project | null = null;
  private shared: Project | null = null;
  private allowed = new Set<string>();
  private version = 0;
  private dataVersion = 0;
  private inFlight = 0;
  private seen = new Map<string, number>();
  private tunnel: Tunnel | null = null;
  private error: string | null = null;
  private ended: string | null = null;
  private firewall: FirewallCheck | null = null;
  /** What viewers must type before they see anything, if the owner asked for that. */
  private code: string | null = null;
  /** The cookie of viewers who typed the code. */
  private pass = '';
  private wrong: { who: string; at: number }[] = [];
  /** The address that only says the link works; it reveals nothing. */
  private probe = '';
  private readonly fw: NonNullable<ShareServerOptions['firewall']>;

  constructor(private readonly opts: ShareServerOptions) {
    this.fw = opts.firewall ?? { check: () => checkFirewall(process.execPath), allow: (kinds) => allowThroughFirewall(process.execPath, kinds) };
  }

  /** Looks at the firewall for the network link, without holding up the start. */
  private async refreshFirewall(): Promise<void> {
    const server = this.server;
    const found = await this.fw.check().catch(() => null);
    if (this.server !== server || this.mode !== 'network') return;
    this.firewall = found;
    this.changed();
  }

  /** Adds the firewall rule the network link needs (Windows asks for permission), then looks again. */
  async allowFirewall(): Promise<ShareStatus> {
    if (!this.server || this.mode !== 'network') return this.status();
    const blocked = this.firewall?.blocked ?? [];
    if (blocked.length) await this.fw.allow(blocked);
    await this.refreshFirewall();
    return this.status();
  }

  get running(): boolean {
    return !!this.server;
  }

  /** Starts sharing, with a new secret link. Sharing that was already on stops first, so old links end. */
  async start(mode: ShareMode, scope: ShareScope, project: Project, askCode = false): Promise<ShareStatus> {
    await this.stop();
    try {
      await fs.access(join(this.opts.rendererDir, 'index.html'));
    } catch {
      throw new Error('Sharing needs the built app. Start Super Ontology with "npm start", or run "npm run build" once.');
    }
    this.mode = mode;
    this.token = randomBytes(18).toString('base64url');
    this.probe = randomBytes(18).toString('base64url');
    this.pass = randomBytes(18).toString('base64url');
    this.code = askCode ? String(randomInt(100_000_000)).padStart(8, '0') : null;
    this.wrong = [];
    this.error = null;
    this.ended = null;
    this.seen.clear();
    this.setScope(scope, project);
    const server = createServer((req, res) => void this.handle(req, res));
    // The internet link reaches the server through cloudflared on this computer, so only a network link listens beyond it.
    const host = mode === 'network' ? '0.0.0.0' : '127.0.0.1';
    // A free port from the operating system. A fixed one could sit on top of another program's server that
    // listens on all addresses (Windows allows that), and every share makes a new link anyway.
    this.port = await listen(server, host, 0);
    this.server = server;
    this.firewall = null;
    if (mode === 'internet')
      this.tunnel = new Tunnel({
        bin: (signal, onProgress) => this.findBin(signal, onProgress),
        ...this.opts.tunnel,
        port: this.port,
        probe: { path: `/${this.probe}`, answer: READY },
        onChange: () => this.changed()
      });
    if (mode === 'network') void this.refreshFirewall();
    this.changed();
    return this.status();
  }

  /** The cloudflared installed on this computer, or else the app's own copy, downloaded the first time. */
  private async findBin(signal: AbortSignal, onProgress: Parameters<TunnelOptions['bin']>[1]): Promise<string> {
    const installed = (this.opts.cloudflared ?? findCloudflared)();
    if (installed) return installed;
    if (!this.opts.toolsDir) throw new Error('The internet link needs cloudflared from Cloudflare.');
    return ensureCloudflared({ dir: this.opts.toolsDir, signal, onProgress });
  }

  /** Ends sharing. The reason, if any, is shown to the owner. */
  async stop(reason?: string): Promise<ShareStatus> {
    this.tunnel?.stop();
    this.tunnel = null;
    const s = this.server;
    this.server = null;
    this.owner = null;
    this.shared = null;
    if (s) {
      this.ended = reason ?? null;
      s.closeAllConnections();
      await new Promise<void>((r) => s.close(() => r()));
      this.changed();
    }
    return this.status();
  }

  /** The owner changed the project: viewers pick up the new copy at their next check. */
  setProject(project: Project): void {
    if (!this.server) return;
    this.setScope(this.scope, project);
  }

  /** A table's data changed: viewers run their queries again. */
  dataChanged(): void {
    if (this.server) this.dataVersion++;
  }

  urls(): string[] {
    const s = this.status();
    return [s.localUrl, ...s.networkUrls, s.internetUrl].filter((u): u is string => !!u);
  }

  status(): ShareStatus {
    const now = Date.now();
    for (const [k, t] of this.seen) if (now - t > VIEWER_WINDOW_MS) this.seen.delete(k);
    const cloudflared = !!(this.opts.cloudflared ?? findCloudflared)() || (!!this.opts.toolsDir && existsSync(ownCopy(this.opts.toolsDir)));
    if (!this.server) return { running: false, networkUrls: [], viewers: 0, cloudflared, ended: this.ended ?? undefined };
    const path = `/${this.token}/`;
    const lan = this.mode === 'network' ? lanAddresses() : [];
    return {
      running: true,
      mode: this.mode,
      scope: this.scope,
      localUrl: `http://127.0.0.1:${this.port}${path}`,
      networkUrls: lan.map((a) => `http://${a.address}:${this.port}${path}`),
      networkNames: lan.map((a) => a.name),
      internetUrl: this.tunnel?.url ? `${this.tunnel.url}${path}` : undefined,
      tunnel: this.tunnel?.state,
      ...(this.tunnel?.download ? { download: this.tunnel.download } : {}),
      ...(this.tunnel?.unchecked ? { unchecked: true } : {}),
      ...(this.code ? { code: this.code } : {}),
      error: this.tunnel?.error ?? this.error ?? undefined,
      viewers: this.seen.size,
      cloudflared,
      ...(this.mode === 'network' && this.firewall ? { firewall: this.firewall } : {})
    };
  }

  private setScope(scope: ShareScope, project: Project): void {
    const next = sharedProject(project, scope);
    if (this.shared && JSON.stringify(next) === JSON.stringify(this.shared)) {
      this.owner = project;
      return;
    }
    this.scope = scope;
    this.owner = project;
    this.shared = next;
    this.allowed = dashboardFields(project, scope);
    this.version++;
  }

  private changed(): void {
    this.opts.onChange?.();
  }

  private tokenOk(candidate: string | undefined): boolean {
    return same(candidate, this.token);
  }

  /** Whether this viewer may see the data: always, unless the link asks for a code they have not typed. */
  private unlocked(req: IncomingMessage): boolean {
    if (!this.code) return true;
    const cookies = (req.headers.cookie ?? '').split(';').map((c) => c.trim());
    return cookies.some((c) => c.startsWith(`${COOKIE}=`) && same(c.slice(COOKIE.length + 1), this.pass));
  }

  private async unlock(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let typed: unknown;
    try {
      typed = (JSON.parse(await readBody(req)) as { code?: unknown } | null)?.code;
    } catch (e) {
      throw e instanceof HttpError ? e : new HttpError(400, 'The request is not valid JSON.');
    }
    // Counted after the body came in, so requests sent side by side cannot slip under the limit.
    const who = this.viewerOf(req);
    const now = Date.now();
    this.wrong = this.wrong.filter((w) => now - w.at < WRONG_WINDOW_MS);
    if (this.wrong.length >= MAX_WRONG_ALL || this.wrong.filter((w) => w.who === who).length >= MAX_WRONG)
      throw new HttpError(429, 'Too many wrong codes. Wait a minute, then try again.', 'tooMany');
    // People type the code with the space it is shown with.
    if (this.code && !same(typeof typed === 'string' ? typed.replace(/[\s-]/g, '') : '', this.code)) {
      this.wrong.push({ who, at: now });
      throw new HttpError(403, 'That is not the code. Check it with the person who shared this.', 'wrongCode');
    }
    // Over the internet the viewer's side is HTTPS, where the cookie must never travel without it.
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `${COOKIE}=${this.pass}; Path=/${this.token}/; HttpOnly; SameSite=Strict${secure}`);
    json(res, 200, { ok: true });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // The secret is in the address, so it must not leak to other sites as a referrer.
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    try {
      const url = new URL(req.url ?? '/', 'http://share.invalid');
      const parts = url.pathname.split('/');
      if (parts.length === 2 && this.mode === 'internet' && same(parts[1], this.probe)) {
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end(READY);
        return;
      }
      if (!this.tokenOk(parts[1])) throw new HttpError(404, 'Not found', 'notFound');
      if (parts.length === 2) {
        res.writeHead(302, { Location: `/${this.token}/` }).end();
        return;
      }
      const rest = parts.slice(2).join('/');
      if (rest.startsWith('api/')) return await this.api(rest.slice(4), req, res);
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      await this.file(rest, req, res);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : e instanceof ShareDenied ? 403 : 500;
      const code = e instanceof HttpError ? e.code : e instanceof ShareDenied ? 'denied' : ((e as { code?: string }).code ?? 'failed');
      if (!res.headersSent) json(res, status === 500 && code !== 'failed' ? 400 : status, { error: (e as Error).message, code });
      else res.end();
    }
  }

  private async api(path: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (path === 'unlock' && req.method === 'POST') return this.unlock(req, res);
    if (!this.unlocked(req)) throw new HttpError(401, 'This link asks for an access code.', 'locked');
    this.touch(req);
    if (path === 'version' && req.method === 'GET') return json(res, 200, { version: this.version, dataVersion: this.dataVersion });
    if (path === 'shared' && req.method === 'GET')
      return json(res, 200, { project: this.shared, scope: this.scope, version: this.version, dataVersion: this.dataVersion });
    if (path === 'query' && req.method === 'POST') return json(res, 200, await this.query(req, res));
    throw new HttpError(404, 'Not found', 'notFound');
  }

  private async query(req: IncomingMessage, res: ServerResponse): Promise<QueryResult> {
    const owner = this.owner;
    if (!owner) throw new HttpError(404, 'Not found', 'notFound');
    let body: unknown;
    try {
      body = JSON.parse(await readBody(req));
    } catch (e) {
      throw e instanceof HttpError ? e : new HttpError(400, 'The request is not valid JSON.');
    }
    const parsed = viewerQuerySchema.safeParse(body);
    if (!parsed.success) throw new HttpError(400, 'The query is not valid.');
    if (this.inFlight >= MAX_IN_FLIGHT) throw new HttpError(429, 'Too many queries at once. Try again in a moment.', 'busy');
    const r = parsed.data as Omit<QueryRequest, 'model'> & { model: Pick<QueryRequest['model'], 'calcs'> };
    const model = viewerModel(owner.model, this.scope, this.allowed, r, hiddenFields(owner, this.scope));
    // Viewers' request ids are their own; the engine gets one that cannot clash with the app's.
    const requestId = `share-${randomBytes(8).toString('hex')}`;
    let done = false;
    const cancel = (): void => {
      if (!done) void this.opts.engine.cancel(requestId);
    };
    // A viewer that navigates away or cancels closes its request, which cancels the query.
    res.on('close', cancel);
    const timer = setTimeout(cancel, QUERY_TIMEOUT_MS);
    this.inFlight++;
    try {
      return await this.opts.engine.query({ requestId, model, spec: r.spec, externalFilters: r.externalFilters, maxRows: r.maxRows });
    } finally {
      done = true;
      this.inFlight--;
      clearTimeout(timer);
      res.off('close', cancel);
    }
  }

  private async file(rest: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const root = resolve(this.opts.rendererDir);
    let name: string;
    try {
      name = decodeURIComponent(rest) || 'index.html';
    } catch {
      throw new HttpError(400, 'Bad address');
    }
    const full = resolve(root, name);
    if (full !== root && !full.startsWith(root + sep)) throw new HttpError(404, 'Not found', 'notFound');
    let data: Buffer;
    try {
      data = await fs.readFile(full);
    } catch {
      throw new HttpError(404, 'Not found', 'notFound');
    }
    const type = TYPES[extname(full).toLowerCase()] ?? 'application/octet-stream';
    const isPage = type.startsWith('text/html');
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': data.length,
      'Cache-Control': isPage ? 'no-store' : 'private, max-age=3600',
      ...(isPage ? { 'Content-Security-Policy': CSP } : {})
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  private viewerOf(req: IncomingMessage): string {
    // Through the tunnel every request comes from cloudflared on this computer; Cloudflare names the viewer.
    const via = this.mode === 'internet' ? req.headers['cf-connecting-ip'] : undefined;
    return (Array.isArray(via) ? via[0] : via) ?? req.socket.remoteAddress ?? '?';
  }

  private touch(req: IncomingMessage): void {
    const who = this.viewerOf(req);
    const isNew = !this.seen.has(who);
    this.seen.set(who, Date.now());
    if (isNew) this.changed();
  }
}

const COOKIE = 'super-ontology-share';

/** Compares a secret without telling, by the time it takes, how much of it was right. */
function same(candidate: string | undefined, secret: string): boolean {
  if (!candidate || !secret) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

function listen(server: Server, host: string, port: number): Promise<number> {
  return new Promise((ok, fail) => {
    const onError = (e: Error): void => fail(e);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      const addr = server.address();
      ok(typeof addr === 'object' && addr ? addr.port : port);
    });
  });
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        fail(new HttpError(413, 'The request is too large.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
    req.on('error', fail);
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}
