// Where the connection to Claude Desktop lives, and the entry this app adds to Claude Desktop's
// settings (claude_desktop_config.json) so Claude starts the bridge. See docs/CLAUDE-DESKTOP.md.
import { createHash } from 'node:crypto';
import { promises as fs, existsSync, readdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** The name of this app's entry under mcpServers. */
export const SERVER_KEY = 'super-ontology';

/**
 * The local socket the app listens on: a named pipe on Windows, a socket file elsewhere. It depends
 * on the settings folder, so two copies of the app with their own settings (such as tests) do not meet.
 */
export function socketPath(userData: string, platform = process.platform): string {
  const tag = createHash('sha256').update(userData.toLowerCase()).digest('hex').slice(0, 12);
  if (platform === 'win32') return `\\\\.\\pipe\\super-ontology-mcp-${tag}`;
  // Socket paths are limited to about 100 characters, so not in the settings folder.
  return join(tmpdir(), `super-ontology-mcp-${tag}.sock`);
}

/**
 * Claude Desktop's settings files. On Windows, Claude installed from the Microsoft Store may keep its
 * settings in its package folder instead, so that one is included when it exists.
 */
export function claudeConfigPaths(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string[] {
  if (platform === 'darwin') return [join(homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')];
  if (platform !== 'win32') return [join(env['XDG_CONFIG_HOME'] || join(homedir(), '.config'), 'Claude', 'claude_desktop_config.json')];
  const out = [join(env['APPDATA'] || join(homedir(), 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')];
  const packages = join(env['LOCALAPPDATA'] || join(homedir(), 'AppData', 'Local'), 'Packages');
  try {
    for (const d of readdirSync(packages)) {
      if (!/^(AnthropicPBC\.)?Claude_/i.test(d)) continue;
      const dir = join(packages, d, 'LocalCache', 'Roaming', 'Claude');
      if (existsSync(dir)) out.push(join(dir, 'claude_desktop_config.json'));
    }
  } catch {
    // No package folder: Claude is not a Store app here.
  }
  return out;
}

export interface ServerEntry {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/**
 * The entry Claude Desktop (or ChatGPT) runs: this app's own executable in Node mode, running the
 * bridge, which starts the app (with `launch`) when it is not running. `client` names the assistant in
 * the app's notes of what it did.
 */
export function serverEntry(execPath: string, bridgePath: string, socket: string, toolsFile: string, launch: string[], client?: string): ServerEntry {
  return {
    command: execPath,
    args: [bridgePath, '--socket', socket, '--tools', toolsFile, '--launch', JSON.stringify(launch), ...(client ? ['--client', client] : [])],
    env: { ELECTRON_RUN_AS_NODE: '1' }
  };
}

type Config = Record<string, unknown> & { mcpServers?: Record<string, unknown> };

async function readConfig(file: string): Promise<Config> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw e;
  }
  if (!text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`Claude Desktop's settings file is not valid JSON, so it was left as it is: ${file}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`Claude Desktop's settings file has an unexpected shape: ${file}`);
  return parsed as Config;
}

async function writeConfig(file: string, config: Config, before: string | null): Promise<void> {
  await fs.mkdir(dirname(file), { recursive: true });
  // Keep a copy of the settings as they were, once, in case anything goes wrong.
  if (before !== null && !existsSync(`${file}.before-super-ontology`)) await fs.writeFile(`${file}.before-super-ontology`, before);
  await fs.writeFile(`${file}.tmp`, `${JSON.stringify(config, null, 2)}\n`);
  await fs.rename(`${file}.tmp`, file);
}

async function readText(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/** Adds (or updates) this app's entry, keeping everything else in the file as it is. */
export async function addToClaude(file: string, entry: ServerEntry): Promise<void> {
  const before = await readText(file);
  const config = await readConfig(file);
  const servers = config.mcpServers && typeof config.mcpServers === 'object' && !Array.isArray(config.mcpServers) ? config.mcpServers : {};
  config.mcpServers = { ...servers, [SERVER_KEY]: entry };
  await writeConfig(file, config, before);
}

/** Removes this app's entry. Returns whether there was one. */
export async function removeFromClaude(file: string): Promise<boolean> {
  const before = await readText(file);
  if (before === null) return false;
  const config = await readConfig(file);
  if (!config.mcpServers || !(SERVER_KEY in config.mcpServers)) return false;
  const { [SERVER_KEY]: _gone, ...rest } = config.mcpServers;
  config.mcpServers = rest;
  await writeConfig(file, config, before);
  return true;
}

export async function isInClaude(file: string): Promise<boolean> {
  try {
    const config = await readConfig(file);
    return !!config.mcpServers && SERVER_KEY in config.mcpServers;
  } catch {
    return false;
  }
}
