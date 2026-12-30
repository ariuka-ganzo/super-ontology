// The typed API the preload script exposes to the renderer as `window.ontology`.
import type { ShareMode, ShareScope } from './share/share';
import type { ColumnDef, FilterDef, Model, PrepStep, Project, QueryResult, Relationship, Scalar, TableDef, TableSource, VizSpec } from './types';
import type { Discovery } from './model/discover';
import type { TableHealth } from './quality/checks';
import type { ToolResult } from './mcp/tools';

export interface PasswordInput {
  password: string;
  remember: boolean;
}

export interface DbTable {
  schema?: string;
  name: string;
}

/** A table after its cleaning steps were applied. */
export interface PrepareResult {
  columns: ColumnDef[];
  rowCount: number;
  /** The first step that could not be applied. The table reflects the steps before it. */
  stepError?: { stepId: string; message: string };
}

export interface ImportResult extends PrepareResult {
  elapsedMs: number;
  /** Files and folders: the source's stamp just before it was read (see sourceStamps). Null for servers. */
  stamp: string | null;
  /** The table's quality checks on the new data, when the import was given the model. */
  health?: TableHealth;
  /** Changes whenever the data changes (row count and a hash of every row). */
  fingerprint?: string | null;
}

/**
 * Passed with an import to run the table's quality checks (from the model) on the new data. When a
 * blocking check fails and there was data before, the table keeps that data.
 */
export interface ImportGuard {
  model: Model;
}

/** One load of a table, kept in its load history. */
export interface LoadEntry {
  tableId: string;
  /** When (ms since 1970). */
  at: number;
  /** What started it. */
  trigger: 'open' | 'import' | 'reload' | 'refresh';
  ok: boolean;
  rows?: number;
  columns?: string[];
  added?: string[];
  removed?: string[];
  fingerprint?: string | null;
  /** Checks passed and failed; `blocked` when a blocking check kept the previous data. */
  checks?: { passed: number; failed: number; errors: number; blocked?: boolean };
  error?: string;
}

export interface PreviewResult {
  columns: string[];
  rows: Scalar[][];
  total: number;
}

export interface ColumnProfile {
  column: string;
  total: number;
  nulls: number;
  distinct: number;
  min: Scalar;
  max: Scalar;
  /** Numeric and date columns: equal-width bins. Text and boolean columns: the most common values. */
  histogram: { label: string; count: number }[];
  histogramKind: 'bins' | 'top';
}

export interface CardinalityResult {
  cardinality: Relationship['cardinality'];
  fromUnique: boolean;
  toUnique: boolean;
  /** Share of non-null `from` keys that have a match on the `to` side. */
  matchRate: number;
}

export interface OpenProjectResult {
  project: Project;
  path: string | null;
  /** Tables that could not be loaded, with a plain-language reason. */
  tableErrors: { tableId: string; message: string }[];
  /** Tables whose columns changed since the project was saved. */
  changed: { tableId: string; added: string[]; removed: string[] }[];
  /** Cleaning steps that could not be applied. */
  stepErrors: { tableId: string; stepId: string; message: string }[];
  /** Per loaded table, the stamp of its source when it was read. */
  stamps: Record<string, string | null>;
  /** Per table with quality checks, how they went once every table was loaded. */
  health: Record<string, TableHealth>;
  /** Per loaded table, the fingerprint of its data. */
  fingerprints: Record<string, string | null>;
}

export interface StartupInfo {
  firstRun: boolean;
  /** A project file the app was launched with, for example by double-clicking it. */
  openPath: string | null;
  platform: string;
  version: string;
}

export type MenuAction =
  | 'new'
  | 'open'
  | 'save'
  | 'saveAs'
  | 'import'
  | 'importFolder'
  | 'refreshAll'
  | 'undo'
  | 'redo'
  | 'openSample'
  | 'openRecruitingSample'
  | 'openWorkforceSample'
  | 'toggleTheme'
  | 'about';

export type { ShareMode, ShareScope } from './share/share';

export interface ShareStatus {
  running: boolean;
  mode?: ShareMode;
  scope?: ShareScope;
  /** The link on this computer. */
  localUrl?: string;
  /** Links for other devices on the same network, one per network address of this computer. */
  networkUrls: string[];
  /** The network of each of those links ("Wi-Fi", "Ethernet", "Tailscale"…), in the same order. */
  networkNames?: string[];
  /** The internet link, once it works. */
  internetUrl?: string;
  /**
   * Where the internet link is: getting Cloudflare's program, asking for an address, waiting until the
   * address works, working, or given up on.
   */
  tunnel?: 'downloading' | 'starting' | 'checking' | 'ready' | 'failed';
  /** Bytes of Cloudflare's program downloaded so far. */
  download?: { done: number; total: number };
  /** The internet link is shown although this network did not let the app see whether it works. */
  unchecked?: boolean;
  /** The code viewers must type, when the link asks for one. */
  code?: string;
  /** Why the tunnel or server failed. */
  error?: string;
  /** Browsers that used the link in the last two minutes. */
  viewers: number;
  /** Whether cloudflared, which the internet link needs, is on this computer. If not, the app downloads it. */
  cloudflared: boolean;
  /** Why sharing ended, when the app ended it. */
  ended?: string;
  /** The network link on Windows: the kinds of network this computer is on, and where the firewall blocks the app. */
  firewall?: { networks: ('Public' | 'Private' | 'Domain')[]; blocked: ('Public' | 'Private' | 'Domain')[] };
}

export interface QueryRequest {
  requestId: string;
  model: Model;
  spec: VizSpec;
  externalFilters?: FilterDef[];
  maxRows?: number;
}

export interface OntologyApi {
  chooseDataFiles(): Promise<string[]>;
  /** Null when cancelled. */
  chooseFolder(): Promise<string | null>;
  pathForFile(file: File): string;
  /**
   * The current stamp of each source: text that changes whenever a file or folder changes. Null for
   * database servers and for files that cannot be read.
   */
  sourceStamps(sources: TableSource[]): Promise<(string | null)[]>;
  sourceFromPath(path: string): Promise<TableSource & { sheets?: string[] }>;
  /**
   * Imports a file or database table. For a server, `password` is used instead of the saved one,
   * and saved first when `remember` is true (or the saved one is forgotten when it is false).
   */
  importTable(tableId: string, source: TableSource, steps?: PrepStep[], password?: PasswordInput, guard?: ImportGuard): Promise<ImportResult>;
  /** Runs a table's quality checks on the data loaded now. */
  runChecks(model: Model, tableId: string): Promise<TableHealth>;
  /** The load history saved for a project file. */
  loadHistory(projectPath: string): Promise<LoadEntry[]>;
  /** Adds loads to a project file's history. */
  addHistory(projectPath: string, entries: LoadEntry[]): Promise<void>;
  /** Tables in a SQLite file or on a server. */
  listDbTables(source: TableSource, password?: PasswordInput): Promise<DbTable[]>;
  /** False when the operating system offers no secure storage (Linux without a keyring). */
  canSavePasswords(): Promise<boolean>;
  /** Re-applies a table's cleaning steps to its already imported data. */
  applySteps(tableId: string, steps: PrepStep[]): Promise<PrepareResult>;
  dropTable(tableId: string): Promise<void>;
  /** With `uptoStep`, the data as it is right after that cleaning step. */
  preview(table: TableDef, limit: number, offset: number, uptoStep?: string): Promise<PreviewResult>;
  profile(table: TableDef, column: string): Promise<ColumnProfile>;
  cardinality(model: Model, rel: Omit<Relationship, 'id' | 'cardinality'>): Promise<CardinalityResult>;
  /** Finds the links between the model's tables from their data. */
  discoverLinks(model: Model): Promise<Discovery>;
  query(req: QueryRequest): Promise<QueryResult>;
  cancel(requestId: string): Promise<void>;
  openProject(path?: string): Promise<OpenProjectResult | null>;
  /** The sales sample, the recruiting sample (candidates, job orders, applications and clients) or the workforce sample. */
  openSample(which?: 'sales' | 'recruiting' | 'workforce'): Promise<OpenProjectResult>;
  saveProject(project: Project, path: string | null, saveAs: boolean): Promise<string | null>;
  exportPng(dataUrl: string, name: string): Promise<string | null>;
  exportCsv(req: QueryRequest, name: string): Promise<string | null>;
  exportPdf(name: string): Promise<string | null>;
  startup(): Promise<StartupInfo>;
  setTitle(title: string, dirty: boolean): Promise<void>;
  onMenu(cb: (action: MenuAction) => void): () => void;
  /** A project file was opened from the operating system while the app is running. */
  onOpenPath(cb: (path: string) => void): () => void;
  /** Sharing: the app serves the shared dashboards and Explore to browsers while it runs. See docs/SHARING.md. */
  shareStatus(): Promise<ShareStatus>;
  /** With `code`, viewers must type an access code first; the status has it. */
  shareStart(mode: ShareMode, scope: ShareScope, project: Project, code: boolean): Promise<ShareStatus>;
  shareStop(): Promise<ShareStatus>;
  /** Lets the app through Windows Firewall for the network link; Windows asks for permission. */
  shareAllowFirewall(): Promise<ShareStatus>;
  /** Puts the app's window in full screen or takes it out (a story's presentation); says whether it is. */
  setFullScreen(on: boolean): Promise<boolean>;
  /** The project changed while it is shared. */
  shareProject(project: Project): Promise<void>;
  /** The data of a table changed while the project is shared, so viewers reload it. */
  shareData(): Promise<void>;
  /** Opens one of the share links in the default browser. */
  shareOpen(url: string): Promise<void>;
  copyText(text: string): Promise<void>;
  onShareStatus(cb: (status: ShareStatus) => void): () => void;
  /** Claude Desktop: tools to carry out in the window (see docs/CLAUDE-DESKTOP.md). Says the window is ready for them. */
  onMcpCall(cb: (call: McpCall) => void): () => void;
  mcpReply(callId: number, outcome: { result: ToolResult } | { error: string }): Promise<void>;
}

export interface McpCall {
  callId: number;
  name: string;
  args: Record<string, unknown>;
  /** The assistant that called it, such as "Claude" or "ChatGPT", for the note of what it did. */
  client?: string;
}
