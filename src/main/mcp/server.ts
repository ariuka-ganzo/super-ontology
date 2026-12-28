// The app's end of the connection to Claude Desktop (see docs/CLAUDE-DESKTOP.md). It listens on a local
// socket that only this user's programs can open, speaks MCP to the bridge Claude starts, and has
// the window carry out each tool, so every change shows on screen and can be undone.
import { app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { promises as fs, existsSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { z } from 'zod';
import { handleMessage, INSTRUCTIONS, LineReader, PARSE_ERROR, rpcError, SUPPORTED_VERSIONS } from '@shared/mcp/protocol';
import { toolDefs, type ToolName, type ToolResult } from '@shared/mcp/tools';
import { addToClaude, claudeConfigPaths, isInClaude, removeFromClaude, serverEntry, socketPath } from './claudeConfig';

/** A tool that has not answered by then has failed, for example because a dialog was left open. */
const CALL_TIMEOUT_MS = 10 * 60_000;

interface Pending {
  resolve: (r: ToolResult) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

const toolResultSchema = z.object({
  content: z.array(
    z.union([z.object({ type: z.literal('text'), text: z.string() }), z.object({ type: z.literal('image'), data: z.string(), mimeType: z.string() })])
  ),
  isError: z.boolean().optional()
});

export class ClaudeLink {
  private server: Server | null = null;
  private readonly sockets = new Set<Socket>();
  private readonly pending = new Map<number, Pending>();
  private nextCall = 1;
  /** The window that said it is ready to carry out tools. */
  private readyFor: number | null = null;
  private readyWaiters: (() => void)[] = [];

  constructor(
    private readonly userData: string,
    private readonly getWindow: () => BrowserWindow | null,
    private readonly showWindow: () => void
  ) {
    ipcMain.handle('mcp:ready', (e) => {
      if (!this.trusted(e)) return;
      this.readyFor = e.sender.id;
      for (const w of this.readyWaiters.splice(0)) w();
    });
    ipcMain.handle('mcp:reply', (e, payload: unknown) => {
      if (!this.trusted(e)) return;
      const p = z.object({ callId: z.number(), result: toolResultSchema.optional(), error: z.string().optional() }).safeParse(payload);
      if (!p.success) return;
      const call = this.pending.get(p.data.callId);
      if (!call) return;
      this.pending.delete(p.data.callId);
      clearTimeout(call.timer);
      if (p.data.result) call.resolve(p.data.result);
      else call.reject(new Error(p.data.error ?? 'The tool failed.'));
    });
  }

  get socket(): string {
    return socketPath(this.userData);
  }

  get toolsFile(): string {
    return join(this.userData, 'claude-tools.json');
  }

  get running(): boolean {
    return !!this.server?.listening;
  }

  private trusted(e: IpcMainInvokeEvent): boolean {
    const win = this.getWindow();
    return !!win && e.sender === win.webContents;
  }

  // ---- Settings -----------------------------------------------------------------------------

  private get settingsFile(): string {
    return join(this.userData, 'claude.json');
  }

  async enabled(): Promise<boolean> {
    try {
      return (JSON.parse(await fs.readFile(this.settingsFile, 'utf8')) as { enabled?: boolean }).enabled === true;
    } catch {
      return false;
    }
  }

  private async setEnabled(enabled: boolean): Promise<void> {
    await fs.mkdir(this.userData, { recursive: true });
    await fs.writeFile(this.settingsFile, JSON.stringify({ enabled }, null, 2));
  }

  /** The bridge script, outside the app archive so Node mode can run it. */
  bridgePath(): string {
    return join(__dirname, 'mcp-bridge.js').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  }

  /** How the bridge starts the app when it is not running. */
  private launchCommand(): string[] {
    return app.isPackaged ? [process.execPath] : [process.execPath, app.getAppPath()];
  }

  private entry(): ReturnType<typeof serverEntry> {
    return serverEntry(process.execPath, this.bridgePath(), this.socket, this.toolsFile, this.launchCommand());
  }

  /** Turns the connection on: adds the entry to Claude Desktop's settings and starts listening. */
  async connect(): Promise<string[]> {
    const files = claudeConfigPaths();
    for (const f of files) await addToClaude(f, this.entry());
    await this.setEnabled(true);
    await this.start();
    return files;
  }

  async disconnect(): Promise<void> {
    for (const f of claudeConfigPaths()) await removeFromClaude(f);
    await this.setEnabled(false);
    await this.stop();
  }

  /** Whether Claude Desktop's settings have this app's entry. */
  async inClaude(): Promise<boolean> {
    for (const f of claudeConfigPaths()) if (await isInClaude(f)) return true;
    return false;
  }

  /** At startup: listens when the connection is on, and keeps Claude's entry pointing at this copy of the app. */
  async startIfEnabled(): Promise<void> {
    if (!(await this.enabled())) return;
    for (const f of claudeConfigPaths()) if (await isInClaude(f)) await addToClaude(f, this.entry()).catch(() => undefined);
    await this.start();
  }

  // ---- The socket -----------------------------------------------------------------------------

  private async writeToolsFile(): Promise<void> {
    const saved = {
      // Where the app listens, for people and tests looking into a connection.
      socket: this.socket,
      versions: SUPPORTED_VERSIONS,
      initialize: {
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'super-ontology', title: 'Super Ontology', version: app.getVersion() },
        instructions: INSTRUCTIONS
      },
      tools: toolDefs()
    };
    await fs.mkdir(this.userData, { recursive: true });
    await fs.writeFile(this.toolsFile, JSON.stringify(saved));
  }

  async start(): Promise<void> {
    if (this.server) return;
    await this.writeToolsFile();
    const path = this.socket;
    // A socket file left by a copy that did not quit cleanly blocks listening.
    if (process.platform !== 'win32' && existsSync(path)) await fs.unlink(path).catch(() => undefined);
    const server = createServer((s) => this.serve(s));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => {
        server.off('error', reject);
        resolve();
      });
    });
    if (process.platform !== 'win32') await fs.chmod(path, 0o600).catch(() => undefined);
    server.on('error', () => undefined);
    this.server = server;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    if (server) await new Promise<void>((r) => server.close(() => r()));
  }

  private serve(s: Socket): void {
    this.sockets.add(s);
    s.setEncoding('utf8');
    const send = (msg: unknown): void => {
      if (!s.destroyed) s.write(`${JSON.stringify(msg)}\n`);
    };
    const reader = new LineReader(
      (msg) => {
        void handleMessage(msg, { version: app.getVersion(), callTool: (name, args) => this.callTool(name, args) }).then((r) => r && send(r));
      },
      () => send(rpcError(null, PARSE_ERROR, 'Each line must be one JSON-RPC message'))
    );
    s.on('data', (chunk: string) => reader.push(chunk));
    s.on('close', () => this.sockets.delete(s));
    s.on('error', () => undefined);
  }

  // ---- Tools ------------------------------------------------------------------------------------

  private async callTool(name: ToolName, args: Record<string, unknown>): Promise<ToolResult> {
    const win = await this.readyWindow();
    if (name === 'screenshot') return this.screenshot(win);
    const callId = this.nextCall++;
    return new Promise<ToolResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(callId);
        reject(new Error('Super Ontology did not finish in time. A dialog may be waiting for an answer in its window.'));
      }, CALL_TIMEOUT_MS);
      this.pending.set(callId, { resolve, reject, timer });
      win.webContents.send('mcp-call', { callId, name, args });
    });
  }

  /** The window, once it can carry out tools. Opens it when it was closed. */
  private async readyWindow(): Promise<BrowserWindow> {
    let win = this.getWindow();
    if (!win) {
      this.readyFor = null;
      this.showWindow();
      win = this.getWindow();
    }
    if (!win) throw new Error('Super Ontology is still starting. Try again in a moment.');
    if (this.readyFor !== win.webContents.id) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('The Super Ontology window did not get ready.')), 60_000);
        this.readyWaiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    return win;
  }

  private async screenshot(win: BrowserWindow): Promise<ToolResult> {
    if (win.isMinimized()) win.restore();
    // Let charts finish drawing after the last change.
    await new Promise((r) => setTimeout(r, 700));
    let img = await win.webContents.capturePage();
    if (img.isEmpty()) throw new Error('The window could not be captured. It may be hidden or minimized.');
    const { width } = img.getSize();
    if (width > 1400) img = img.resize({ width: 1400, quality: 'good' });
    return { content: [{ type: 'image', data: img.toPNG().toString('base64'), mimeType: 'image/png' }] };
  }
}
