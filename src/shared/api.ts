// The typed API the preload script exposes to the renderer as `window.ontology`.
import type { ShareMode, ShareScope } from './share/share';
import type { ColumnDef, FilterDef, Model, PrepStep, Project, QueryResult, Relationship, Scalar, TableDef, TableSource, VizSpec } from './types';
import type { Discovery } from './model/discover';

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
  /** The internet link, once the Cloudflare tunnel is ready. */
  internetUrl?: string;
  tunnel?: 'starting' | 'ready' | 'failed';
  /** Why the tunnel or server failed. */
  error?: string;
  /** Browsers that used the link in the last two minutes. */
  viewers: number;
  /** Whether cloudflared, which the internet link needs, was found on this computer. */
  cloudflared: boolean;
  /** Why sharing ended, when the app ended it. */
  ended?: string;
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
  importTable(tableId: string, source: TableSource, steps?: PrepStep[], password?: PasswordInput): Promise<ImportResult>;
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
  shareStart(mode: ShareMode, scope: ShareScope, project: Project): Promise<ShareStatus>;
  shareStop(): Promise<ShareStatus>;
  /** The project changed while it is shared. */
  shareProject(project: Project): Promise<void>;
  /** The data of a table changed while the project is shared, so viewers reload it. */
  shareData(): Promise<void>;
  /** Opens one of the share links in the default browser. */
  shareOpen(url: string): Promise<void>;
  copyText(text: string): Promise<void>;
  onShareStatus(cb: (status: ShareStatus) => void): () => void;
}
