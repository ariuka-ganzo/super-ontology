// Windows Firewall and the network link. Other devices reach the share server only if the firewall
// lets this program accept connections on the network this computer is on. Windows asks the first
// time, but often for private networks only, and not at all when its notifications are off; on a
// network marked Public (Windows' default for new Wi-Fi) the link then just never loads on the other
// device. So when the network link starts, the app checks, and offers to add the rule. See docs/SHARING.md.
import { execFile } from 'node:child_process';

export type NetworkKind = 'Public' | 'Private' | 'Domain';

export interface FirewallCheck {
  /** The kinds of network this computer is on now. */
  networks: NetworkKind[];
  /** The ones where the firewall keeps other devices from reaching the app. */
  blocked: NetworkKind[];
}

export interface FirewallRule {
  action: string;
  /** Windows' own text: "Any", "Public", "Private, Public"… */
  profile: string;
}

const KINDS: NetworkKind[] = ['Public', 'Private', 'Domain'];

/** Windows' network category, as a firewall profile. */
export function kindOf(category: string): NetworkKind | null {
  const c = category.toLowerCase();
  if (c.startsWith('domain')) return 'Domain';
  if (c === 'private') return 'Private';
  if (c === 'public') return 'Public';
  return null;
}

function covers(profile: string, kind: NetworkKind): boolean {
  const p = profile.toLowerCase();
  return p === 'any' || p.split(/\s*,\s*/).includes(kind.toLowerCase());
}

/**
 * Where the firewall blocks the app: on each network it is on, when that network's firewall is on and
 * no enabled rule for the program allows it, or a rule blocks it (a block wins, as in Windows).
 */
export function blockedOn(networks: NetworkKind[], firewallOn: NetworkKind[], rules: FirewallRule[]): NetworkKind[] {
  return networks.filter((k) => {
    if (!firewallOn.includes(k)) return false;
    const here = rules.filter((r) => covers(r.profile, k));
    if (here.some((r) => r.action.toLowerCase() === 'block')) return true;
    return !here.some((r) => r.action.toLowerCase() === 'allow');
  });
}

const quote = (s: string): string => `'${s.replace(/'/g, "''")}'`;

function powershell(script: string, timeoutMs: number): Promise<string> {
  // UTF-16LE base64, so no quoting of the script can go wrong.
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((ok, fail) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => (err ? fail(new Error(stderr.trim() || err.message)) : ok(stdout))
    );
  });
}

/** What the firewall does to `exe` on this computer's networks. Null off Windows, or when it cannot tell. */
export async function checkFirewall(exe: string, platform: NodeJS.Platform = process.platform): Promise<FirewallCheck | null> {
  if (platform !== 'win32') return null;
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
$nets = @(Get-NetConnectionProfile | ForEach-Object { "$($_.NetworkCategory)" })
$on = @(Get-NetFirewallProfile | Where-Object { "$($_.Enabled)" -eq 'True' } | ForEach-Object { "$($_.Name)" })
$rules = @(Get-NetFirewallApplicationFilter -Program ${quote(exe)} | Get-NetFirewallRule |
  Where-Object { "$($_.Enabled)" -eq 'True' -and "$($_.Direction)" -eq 'Inbound' } |
  ForEach-Object { @{ action = "$($_.Action)"; profile = "$($_.Profile)" } })
@{ networks = $nets; on = $on; rules = $rules } | ConvertTo-Json -Compress -Depth 4`;
  try {
    const out = JSON.parse((await powershell(script, 20_000)).trim() || '{}') as { networks?: unknown; on?: unknown; rules?: unknown };
    const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v ? [v] : []);
    const networks = [...new Set(list(out.networks).map((c) => kindOf(String(c))))].filter((k): k is NetworkKind => !!k);
    const on = list(out.on)
      .map((n) => KINDS.find((k) => k.toLowerCase() === String(n).toLowerCase()))
      .filter((k): k is NetworkKind => !!k);
    const rules = list(out.rules).map((r) => ({ action: String((r as FirewallRule).action ?? ''), profile: String((r as FirewallRule).profile ?? '') }));
    return { networks, blocked: blockedOn(networks, on, rules) };
  } catch {
    return null;
  }
}

/**
 * Lets `exe` accept connections on the given kinds of network: turns off the program's block rules and
 * adds an allow rule. Windows asks the user for permission first (an administrator prompt).
 */
export async function allowThroughFirewall(exe: string, kinds: NetworkKind[]): Promise<void> {
  if (!kinds.length) return;
  const inner = `
$exe = ${quote(exe)}
Get-NetFirewallApplicationFilter -Program $exe -ErrorAction SilentlyContinue | Get-NetFirewallRule |
  Where-Object { "$($_.Direction)" -eq 'Inbound' -and "$($_.Action)" -eq 'Block' } | Disable-NetFirewallRule
New-NetFirewallRule -DisplayName 'Super Ontology sharing' -Description 'Lets other devices open the links Super Ontology shares on this network.' -Direction Inbound -Action Allow -Program $exe -Protocol TCP -Profile ${kinds.join(',')} | Out-Null`;
  const encoded = Buffer.from(inner, 'utf16le').toString('base64');
  const outer = `
try {
  $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${encoded}'
  exit $p.ExitCode
} catch { exit 1223 }`;
  try {
    await powershell(outer, 180_000);
  } catch (e) {
    const code = (e as { code?: number }).code;
    throw new Error(
      code === 1223 || /1223|cancel/i.test((e as Error).message)
        ? 'Windows did not get permission to change the firewall.'
        : `Could not change the firewall: ${(e as Error).message}`
    );
  }
}
