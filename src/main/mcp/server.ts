// The app's end of the connection to Claude Desktop and ChatGPT (see docs/CLAUDE-DESKTOP.md and
// docs/CHATGPT.md). It listens on a local socket that only this user's programs can open, speaks MCP
// to the bridge the assistant starts, and has the window carry out each tool, so every change shows
// on screen and can be undone.
import { app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { promises as fs, existsSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { z } from 'zod';
import { handleMessage, INSTRUCTIONS, LineReader, PARSE_ERROR, rpcError, SUPPORTED_VERSIONS } from '@shared/mcp/protocol';
import { toolDefs, type ToolName, type ToolResult } from '@shared/mcp/tools';
import { addToChatGPT, chatgptConfigPath, isInChatGPT, removeFromChatGPT } from './chatgptConfig';
import { addToClaude, claudeConfigPaths, isInClaude, removeFromClaude, serverEntry, socketPath } from './claudeConfig';

/** A tool that has not answered by then has failed, for example because a dialog was left open. */
const CALL_TIMEOUT_MS = 10 * 60_000;

/** The assistants that can connect. */
export type Client = 'claude' | 'chatgpt';
const CLIENTS: Client[] = ['claude', 'chatgpt'];

/** The bridge's first message when it knows which assistant started it (see bridge.ts). */
const CLIENT_NOTICE = 'notifications/super-ontology/client';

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

  /** Whether each assistant's connection is on: `enabled` is Claude Desktop's (the first one), `chatgpt` ChatGPT's. */
  private get settingsFile(): string {
    return join(this.userData, 'claude.json');
  }

  private async settings(): Promise<{ enabled?: boolean; chatgpt?: boolean }> {
    try {
      return JSON.parse(await fs.readFile(this.settingsFile, 'utf8')) as { enabled?: boolean; chatgpt?: boolean };
    } catch {
      return {};
    }
  }

  async enabled(client: Client = 'claude'): Promise<boolean> {
    const s = await this.settings();
    return (client === 'claude' ? s.enabled : s.chatgpt) === true;
  }

  private async setEnabled(client: Client, on: boolean): Promise<void> {
    const s = await this.settings();
    if (client === 'claude') s.enabled = on;
    else s.chatgpt = on;
    await fs.mkdir(this.userData, { recursive: true });
    await fs.writeFile(this.settingsFile, JSON.stringify(s, null, 2));
  }

  /** The bridge script, outside the app archive so Node mode can run it. */
  bridgePath(): string {
    return join(__dirname, 'mcp-bridge.js').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  }

  /** How the bridge starts the app when it is not running. */
  private launchCommand(): string[] {
    return app.isPackaged ? [process.execPath] : [process.execPath, app.getAppPath()];
  }

  private entry(client: Client): ReturnType<typeof serverEntry> {
    return serverEntry(process.execPath, this.bridgePath(), this.socket, this.toolsFile, this.launchCommand(), client === 'chatgpt' ? 'ChatGPT' : undefined);
  }

  /** The assistant's settings files, and how to add, remove and look for this app's entry in one. */
  private files(client: Client): {
    paths: string[];
    add: (f: string) => Promise<void>;
    remove: (f: string) => Promise<boolean>;
    has: (f: string) => Promise<boolean>;
  } {
    if (client === 'chatgpt')
      return { paths: [chatgptConfigPath()], add: (f) => addToChatGPT(f, this.entry(client)), remove: removeFromChatGPT, has: isInChatGPT };
    return { paths: claudeConfigPaths(), add: (f) => addToClaude(f, this.entry(client)), remove: removeFromClaude, has: isInClaude };
  }

  /** Turns an assistant's connection on: adds the entry to its settings and starts listening. */
  async connect(client: Client = 'claude'): Promise<string[]> {
    const { paths, add } = this.files(client);
    for (const f of paths) await add(f);
    await this.setEnabled(client, true);
    await this.start();
    return paths;
  }

  /** Turns an assistant's connection off; the app stops listening when no assistant is left. */
  async disconnect(client: Client = 'claude'): Promise<void> {
    const { paths, remove } = this.files(client);
    for (const f of paths) await remove(f);
    await this.setEnabled(client, false);
    if (!(await this.enabled('claude')) && !(await this.enabled('chatgpt'))) await this.stop();
  }

  /** Whether the assistant's settings have this app's entry. */
  async inClient(client: Client = 'claude'): Promise<boolean> {
    const { paths, has } = this.files(client);
    for (const f of paths) if (await has(f)) return true;
    return false;
  }

  /** At startup: listens when a connection is on, and keeps each entry pointing at this copy of the app. */
  async startIfEnabled(): Promise<void> {
    let any = false;
    for (const client of CLIENTS) {
      if (!(await this.enabled(client))) continue;
      any = true;
      const { paths, add, has } = this.files(client);
      for (const f of paths) if (await has(f)) await add(f).catch(() => undefined);
    }
    if (any) await this.start();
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
    // Who is on the other end, for the notes the window shows. Bridges started without a name are Claude's.
    let client = 'Claude';
    const reader = new LineReader(
      (msg) => {
        const m = msg as { method?: unknown; params?: { name?: unknown } } | null;
        if (m?.method === CLIENT_NOTICE) {
          if (typeof m.params?.name === 'string' && m.params.name.trim()) client = m.params.name.trim().slice(0, 40);
          return;
        }
        void handleMessage(msg, { version: app.getVersion(), callTool: (name, args) => this.callTool(name, args, client) }).then((r) => r && send(r));
      },
      () => send(rpcError(null, PARSE_ERROR, 'Each line must be one JSON-RPC message'))
    );
    s.on('data', (chunk: string) => reader.push(chunk));
    s.on('close', () => this.sockets.delete(s));
    s.on('error', () => undefined);
  }

  // ---- Tools ------------------------------------------------------------------------------------

  private async callTool(name: ToolName, args: Record<string, unknown>, client: string): Promise<ToolResult> {
    const win = await this.readyWindow();
    if (name === 'screenshot') return this.screenshot(win);
    const callId = this.nextCall++;
    return new Promise<ToolResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(callId);
        reject(new Error('Super Ontology did not finish in time. A dialog may be waiting for an answer in its window.'));
      }, CALL_TIMEOUT_MS);
      this.pending.set(callId, { resolve, reject, timer });
      win.webContents.send('mcp-call', { callId, name, args, client });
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
