// The entry this app adds to the ChatGPT desktop app's settings so ChatGPT starts the bridge, as
// Claude Desktop does. ChatGPT keeps its MCP servers in config.toml, shared with Codex: one
// [mcp_servers.<name>] table each. See docs/CHATGPT.md.
import { promises as fs, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { SERVER_KEY, type ServerEntry } from './claudeConfig';

/** ChatGPT's settings file: config.toml in CODEX_HOME, which is ~/.codex unless set. */
export function chatgptConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env['CODEX_HOME'] || join(homedir(), '.codex'), 'config.toml');
}

/** ChatGPT gives up on starting a server after 10 seconds and on a tool after 60 unless told otherwise. */
const STARTUP_TIMEOUT_SEC = 60;
/** As long as the app waits for its window to carry out a tool (CALL_TIMEOUT_MS). */
const TOOL_TIMEOUT_SEC = 600;

/** A TOML basic string. */
function str(s: string): string {
  let out = '';
  for (const c of s) {
    const code = c.charCodeAt(0);
    if (c === '\\') out += '\\\\';
    else if (c === '"') out += '\\"';
    else if (c === '\n') out += '\\n';
    else if (c === '\t') out += '\\t';
    else if (c === '\r') out += '\\r';
    else if (code < 0x20 || code === 0x7f) out += `\\u${code.toString(16).padStart(4, '0')}`;
    else out += c;
  }
  return `"${out}"`;
}

/** A table header: [mcp_servers.super-ontology], quoted or not, or one of its sub-tables. */
const OWN_HEADER = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*(?:${SERVER_KEY}|"${SERVER_KEY}"|'${SERVER_KEY}')\\s*(?:\\.[^\\]]*)?\\]\\s*(?:#.*)?$`);
const ANY_HEADER = /^\s*\[/;
/** This app's server written another way (dotted keys, an inline table): too risky to edit. */
const OTHER_FORM = new RegExp(
  `(?:^\\s*["']?${SERVER_KEY}["']?\\s*[.=])|(?:mcp_servers\\s*\\.\\s*["']?${SERVER_KEY}["']?\\s*[.=])|(?:[{,]\\s*["']?${SERVER_KEY}["']?\\s*=)`,
  'm'
);

/**
 * Settings ChatGPT itself writes into the entry (turning the server off, choosing its tools): kept
 * when the app updates the entry, when they fit on one line.
 */
const CHATGPT_OWN = /^\s*(?:enabled\s*=\s*(?:true|false)|(?:enabled_tools|disabled_tools)\s*=\s*\[.*\])\s*(?:#.*)?$/;

/** The tables this app writes for its entry, with the lines of ChatGPT's own settings to keep. */
export function tomlBlock(entry: ServerEntry, eol = '\n', kept: string[] = []): string {
  const lines = [
    `[mcp_servers.${SERVER_KEY}]`,
    '# Added by Super Ontology (Help > Connect to ChatGPT), which keeps it up to date.',
    `command = ${str(entry.command)}`,
    `args = [${entry.args.map(str).join(', ')}]`,
    `startup_timeout_sec = ${STARTUP_TIMEOUT_SEC}`,
    `tool_timeout_sec = ${TOOL_TIMEOUT_SEC}`,
    ...kept.map((l) => l.trim()),
    '',
    `[mcp_servers.${SERVER_KEY}.env]`,
    ...Object.entries(entry.env).map(([k, v]) => `${k} = ${str(v)}`)
  ];
  return lines.join(eol) + eol;
}

interface Parts {
  /** The file without this app's tables. */
  rest: string[];
  /** ChatGPT's own settings in this app's main table (see CHATGPT_OWN). */
  kept: string[];
  found: boolean;
  eol: string;
  bom: string;
}

function split(text: string): Parts {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = text.slice(bom.length);
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const rest: string[] = [];
  const kept: string[] = [];
  let ours = false;
  let main = false;
  let found = false;
  for (const line of body.split(/\r?\n/)) {
    if (ANY_HEADER.test(line)) {
      ours = OWN_HEADER.test(line);
      // The main table, not .env: no dot after the name.
      main = ours && !/super-ontology["']?\s*\./.test(line);
      found ||= ours;
    } else if (main && CHATGPT_OWN.test(line)) kept.push(line);
    if (!ours) rest.push(line);
  }
  // Drop the blank lines left where this app's tables were, at the end.
  while (rest.length && !rest[rest.length - 1].trim()) rest.pop();
  return { rest, kept, found, eol, bom };
}

async function readText(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

async function write(file: string, text: string, before: string | null): Promise<void> {
  await fs.mkdir(dirname(file), { recursive: true });
  // Keep a copy of the settings as they were, once, in case anything goes wrong.
  if (before !== null && !existsSync(`${file}.before-super-ontology`)) await fs.writeFile(`${file}.before-super-ontology`, before);
  await fs.writeFile(`${file}.tmp`, text);
  await fs.rename(`${file}.tmp`, file);
}

/** Adds (or updates) this app's entry at the end of the file, keeping everything else as it is. */
export async function addToChatGPT(file: string, entry: ServerEntry): Promise<void> {
  const before = await readText(file);
  const { rest, kept, eol, bom } = split(before ?? '');
  if (OTHER_FORM.test(rest.join('\n')))
    throw new Error(`ChatGPT's settings already list ${SERVER_KEY} in a form this app does not change, so the file was left as it is: ${file}`);
  const head = rest.length ? rest.join(eol) + eol + eol : '';
  const text = bom + head + tomlBlock(entry, eol, kept);
  // Each start of the app checks the entry: leave the file alone when nothing changed.
  if (text !== before) await write(file, text, before);
}

/** Removes this app's entry. Returns whether there was one. */
export async function removeFromChatGPT(file: string): Promise<boolean> {
  const before = await readText(file);
  if (before === null) return false;
  const { rest, found, eol, bom } = split(before);
  if (!found) return false;
  await write(file, bom + (rest.length ? rest.join(eol) + eol : ''), before);
  return true;
}

export async function isInChatGPT(file: string): Promise<boolean> {
  try {
    const text = await readText(file);
    return text !== null && split(text).found;
  } catch {
    return false;
  }
}
