// The bridge Claude Desktop or ChatGPT starts (see docs/CLAUDE-DESKTOP.md). It runs in Node mode of the app's own
// executable and passes messages between Claude (stdin and stdout) and the running app (a local
// socket). When the app is not running it starts it and waits for it. It must not import anything
// but Node's own modules: it is built as a file of its own.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const socketPath = arg('--socket');
/** Which assistant started the bridge, told to the app so its notes name it. */
const client = arg('--client');
let launch: string[] = [];
try {
  launch = JSON.parse(arg('--launch') ?? '[]') as string[];
} catch {
  launch = [];
}

/** The first message to the app when `client` is set (the app's server reads it too). */
const CLIENT_NOTICE = 'notifications/super-ontology/client';

/** Waits this long for the app to start and open its socket. */
const START_TIMEOUT_MS = 60_000;

function log(text: string): void {
  // stderr ends up in Claude Desktop's log for this server.
  process.stderr.write(`[super-ontology bridge] ${text}\n`);
}

let socket: Socket | null = null;
let connecting: Promise<Socket> | null = null;
/** Lines from Claude not yet sent to the app. */
const queue: string[] = [];
/** Ids of requests sent to the app and not yet answered, to fail them if the app goes away. */
const pending = new Map<string, unknown>();

function tryConnect(): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = connect(socketPath!);
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function connectOrStart(): Promise<Socket> {
  try {
    return await tryConnect();
  } catch {
    // Not running (or its connection to Claude is off): start it.
  }
  if (launch.length) {
    log(`starting ${launch[0]}`);
    const env = { ...process.env };
    delete env['ELECTRON_RUN_AS_NODE'];
    const child = spawn(launch[0], launch.slice(1), { detached: true, stdio: 'ignore', env });
    child.on('error', (e) => log(`could not start the app: ${e.message}`));
    child.unref();
  }
  const until = Date.now() + START_TIMEOUT_MS;
  for (;;) {
    await sleep(500);
    try {
      return await tryConnect();
    } catch (e) {
      if (Date.now() > until)
        throw new Error(
          `Super Ontology did not answer (${(e as Error).message}). Open Super Ontology and check that Help > Connect to ${client === 'ChatGPT' ? 'ChatGPT' : 'Claude Desktop'} is on.`
        );
    }
  }
}

function reply(line: string): void {
  process.stdout.write(`${line}\n`);
}

function failPending(message: string): void {
  for (const id of pending.values()) reply(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message } }));
  pending.clear();
}

function track(line: string): void {
  try {
    const msg = JSON.parse(line) as { id?: unknown; method?: unknown };
    if (msg.id !== undefined && msg.id !== null && typeof msg.method === 'string') pending.set(JSON.stringify(msg.id), msg.id);
  } catch {
    // The app answers lines that are not JSON itself.
  }
}

function untrack(line: string): void {
  try {
    const msg = JSON.parse(line) as { id?: unknown };
    if (msg.id !== undefined) pending.delete(JSON.stringify(msg.id));
  } catch {
    // Not JSON: nothing to match.
  }
}

async function ensureSocket(): Promise<void> {
  if (socket || connecting) return;
  connecting = connectOrStart();
  try {
    const s = await connecting;
    socket = s;
    let buf = '';
    s.setEncoding('utf8');
    s.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        untrack(line);
        reply(line);
      }
    });
    s.on('close', () => {
      socket = null;
      // The app quit: fail what it did not answer. The next message from Claude starts it again.
      failPending('Super Ontology closed before it answered.');
    });
    s.on('error', (e) => log(`connection: ${e.message}`));
    if (client) s.write(`${JSON.stringify({ jsonrpc: '2.0', method: CLIENT_NOTICE, params: { name: client } })}\n`);
    flush();
  } catch (e) {
    log((e as Error).message);
    for (const line of queue.splice(0)) track(line);
    failPending((e as Error).message);
  } finally {
    connecting = null;
  }
}

function flush(): void {
  if (!socket) return;
  for (const line of queue.splice(0)) {
    track(line);
    socket.write(`${line}\n`);
  }
}

/** What the app saved about itself (see writeToolsFile), so Claude can start without the app. */
interface Saved {
  versions: string[];
  initialize: Record<string, unknown>;
  tools: unknown[];
}

function readSaved(): Saved | null {
  const file = arg('--tools');
  if (!file) return null;
  try {
    const s = JSON.parse(readFileSync(file, 'utf8')) as Saved;
    return Array.isArray(s.versions) && Array.isArray(s.tools) && s.initialize ? s : null;
  } catch {
    return null;
  }
}

/**
 * While the app is not connected, answers what does not need it: starting up, listing the tools and
 * pings. So opening Claude does not open Super Ontology; using one of its tools does. Returns false
 * for messages that need the app.
 */
function answerLocally(line: string, saved: Saved): boolean {
  let msg: { id?: unknown; method?: unknown; params?: { protocolVersion?: unknown } };
  try {
    msg = JSON.parse(line) as typeof msg;
  } catch {
    return false;
  }
  if (typeof msg.method !== 'string') return false;
  if (msg.id === undefined || msg.id === null) return msg.method.startsWith('notifications/');
  const ok = (result: unknown): true => {
    reply(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    return true;
  };
  if (msg.method === 'initialize') {
    const asked = msg.params?.protocolVersion;
    return ok({ ...saved.initialize, protocolVersion: typeof asked === 'string' && saved.versions.includes(asked) ? asked : saved.versions[0] });
  }
  if (msg.method === 'tools/list') return ok({ tools: saved.tools });
  if (msg.method === 'ping') return ok({});
  return false;
}

function main(): void {
  if (!socketPath) {
    log('missing --socket');
    process.exit(2);
  }
  const saved = readSaved();
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, '');
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      if (!socket && !connecting && !queue.length && saved && answerLocally(line, saved)) continue;
      queue.push(line);
    }
    if (!queue.length) return;
    if (socket) flush();
    else void ensureSocket();
  });
  // Claude closed the connection: done.
  process.stdin.on('end', () => {
    socket?.end();
    process.exit(0);
  });
}

main();
