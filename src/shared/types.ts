// Core data types shared by the main process and the renderer.
// This folder must stay pure TypeScript: no Electron, Node or DuckDB imports.

export type DataType = 'string' | 'integer' | 'number' | 'boolean' | 'date' | 'datetime';

export type Scalar = string | number | boolean | null;

export type FileFormat = 'csv' | 'tsv' | 'parquet' | 'json' | 'excel' | 'sqlite';
/** Database servers: data is copied in on import and on Reload. */
export type ServerFormat = 'postgres' | 'mysql';
export type SourceFormat = FileFormat | ServerFormat;

export function isServerFormat(f: SourceFormat): f is ServerFormat {
  return f === 'postgres' || f === 'mysql';
}

/** Where a database server is. The password is never stored here; see main/credentials.ts. */
export interface ServerConnection {
  /** Stable id that saved passwords are filed under. */
  id: string;
  host: string;
  port: number;
  database: string;
  user: string;
}

export interface TableSource {
  /**
   * Files (including SQLite): absolute path at runtime, stored relative to the project file where possible.
   * Servers: a description such as postgres://user@host:5432/db, for display only.
   */
  path: string;
  format: SourceFormat;
  /** Excel only: sheet name. The first sheet is used when missing. */
  sheet?: string;
  /** Databases: the table to import, unless `query` is set. */
  table?: { schema?: string; name: string };
  /** PostgreSQL and MySQL: a SELECT query run on the server instead of reading a table. */
  query?: string;
  /** PostgreSQL and MySQL. */
  connection?: ServerConnection;
  /**
   * CSV, TSV, Parquet, JSON and Excel: `path` is a folder, and every file of that format directly in
   * it is read as one table, with a column naming the file each row came from. For Excel, `sheet`
   * names the sheet to read from each workbook that has it; others are read from their first sheet.
   */
  folder?: boolean;
}

/** Folder sources: the column that names the file each row came from. */
export const SOURCE_FILE_COLUMN = 'source_file';

/** Formats a folder source can read. */
export const FOLDER_FORMATS = ['csv', 'tsv', 'parquet', 'json', 'excel'] as const;

/** A format's name for people. */
export function formatName(format: TableSource['format']): string {
  return format === 'excel'
    ? 'Excel'
    : format === 'postgres'
      ? 'PostgreSQL'
      : format === 'mysql'
        ? 'MySQL'
        : format === 'sqlite'
          ? 'SQLite'
          : format.toUpperCase();
}

/** How often a table refreshes from its source by itself. */
export interface RefreshSetting {
  /** Files and folders: reload once they change and have stayed unchanged for a moment. */
  onChange?: boolean;
  /** Reload every this many minutes. Used for databases on a server. */
  everyMinutes?: number;
}

export const REFRESH_MINUTES = [1, 5, 15, 60] as const;

export interface ColumnDef {
  /** Column name in the source file and in the engine table. */
  name: string;
  /** Type as the engine imported it, for example BIGINT or VARCHAR. */
  sourceType: string;
  /** Type inferred from the source type. */
  type: DataType;
  /** Manual type override chosen by the user. */
  override?: DataType;
}

export interface TableDef {
  /** Stable id. The engine stores the data in a table named after it. */
  id: string;
  /** Display name. */
  name: string;
  source: TableSource;
  columns: ColumnDef[];
  rowCount: number;
  /** Data source filters, applied before anything else. */
  filters?: FilterDef[];
  /** Cleaning steps, applied in order to the imported data. `columns` describes the result. */
  steps?: PrepStep[];
  /** Keeps the table up to date with its source. Off when missing. */
  refresh?: RefreshSetting;
  /** Quality checks run on the data after every load (format 7). See src/shared/quality/checks.ts. */
  checks?: QualityCheck[];
}

interface CheckBase {
  id: string;
  /** When the check fails on a reload, keep the data from the last load instead of the new data. */
  block?: boolean;
}

/**
 * A rule the data of one table must meet. Column names refer to the table after its cleaning steps.
 * - required: the column has a value in every row.
 * - unique: no two rows share the same values of these columns.
 * - foundIn: every value of the column is found in a column of another table (no orphan ids).
 * - range: values are between min and max (numbers, or dates as YYYY-MM-DD).
 * - order: where both are filled, `column` is not later (or larger) than `later`, such as hire before exit.
 * - rows: the table has at least `min` (and at most `max`) rows.
 * - fresh: the latest date in the column is at most `days` days old.
 */
export type QualityCheck =
  | (CheckBase & { kind: 'required'; column: string })
  | (CheckBase & { kind: 'unique'; columns: string[] })
  | (CheckBase & { kind: 'foundIn'; column: string; table: string; toColumn: string })
  | (CheckBase & { kind: 'range'; column: string; min?: Scalar; max?: Scalar })
  | (CheckBase & { kind: 'order'; column: string; later: string })
  | (CheckBase & { kind: 'rows'; min?: number; max?: number })
  | (CheckBase & { kind: 'fresh'; column: string; days: number });

export type QualityCheckKind = QualityCheck['kind'];

/** Fields that hold personal or sensitive data (format 7). */
export interface PrivacySettings {
  /** Columns as "tableId.column". Shared links hide them unless the share allows them. */
  sensitive?: string[];
}

export type PrepFilterOp = '=' | '!=' | '>' | '>=' | '<' | '<=' | 'contains' | 'notContains' | 'startsWith' | 'blank' | 'notBlank';

/**
 * One data cleaning step. Column names refer to the columns as they are after the previous steps.
 * Steps are compiled to SQL in src/shared/prep/prep.ts.
 */
export type PrepStep =
  | { id: string; kind: 'rename'; column: string; to: string }
  | { id: string; kind: 'remove'; columns: string[] }
  | { id: string; kind: 'keep'; columns: string[] }
  | { id: string; kind: 'changeType'; column: string; to: DataType }
  | { id: string; kind: 'filter'; column: string; op: PrepFilterOp; value?: Scalar }
  | { id: string; kind: 'replace'; column: string; find: string; with: string; whole?: boolean }
  | { id: string; kind: 'text'; column: string; op: 'trim' | 'upper' | 'lower' }
  | { id: string; kind: 'fillBlank'; column: string; value: Scalar }
  | { id: string; kind: 'split'; column: string; separator: string; into: string[] }
  | { id: string; kind: 'merge'; columns: string[]; separator: string; to: string }
  | { id: string; kind: 'dedupe'; columns?: string[] }
  | { id: string; kind: 'removeBlankRows' }
  | { id: string; kind: 'keepTop'; n: number }
  | { id: string; kind: 'append'; tableId: string };

export type PrepStepKind = PrepStep['kind'];

/** Cardinality seen from the `from` side: many-to-one means many `from` rows match one `to` row. */
export type Cardinality = 'one-to-one' | 'one-to-many' | 'many-to-one' | 'many-to-many';

export interface Relationship {
  id: string;
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  cardinality: Cardinality;
}

export interface CalcDef {
  id: string;
  name: string;
  formula: string;
}

export interface Model {
  tables: TableDef[];
  relationships: Relationship[];
  calcs: CalcDef[];
}

export type FieldRef = { kind: 'column'; table: string; column: string } | { kind: 'calc'; id: string };

export const AGG_FNS = ['SUM', 'AVG', 'MIN', 'MAX', 'COUNT', 'COUNTD', 'MEDIAN'] as const;
export type AggFn = (typeof AGG_FNS)[number];

export const DATE_LEVELS = ['year', 'quarter', 'month', 'week', 'day'] as const;
export type DateLevel = (typeof DATE_LEVELS)[number];

export interface NumberFormat {
  style: 'auto' | 'number' | 'percent' | 'currency' | 'compact';
  decimals?: number;
  /** ISO 4217 code for the currency style, for example USD or EUR. */
  currency?: string;
}

export interface ShelfItem {
  id: string;
  field: FieldRef;
  role: 'dimension' | 'measure';
  /** Aggregation applied when a row-level field is used as a measure. */
  agg?: AggFn;
  /** Truncation level for date dimensions. Undefined means the exact value. */
  dateLevel?: DateLevel;
  format?: NumberFormat;
}

export type CompareOp = '>' | '>=' | '<' | '<=' | '=' | '!=';

interface FilterBase {
  id: string;
  field: FieldRef;
  /** Context filters run before FIXED expressions. */
  context?: boolean;
}

export type FilterDef =
  | (FilterBase & { kind: 'values'; dateLevel?: DateLevel; values: Scalar[]; exclude?: boolean })
  | (FilterBase & { kind: 'range'; dateLevel?: DateLevel; min?: Scalar; max?: Scalar })
  | (FilterBase & { kind: 'measure'; agg?: AggFn; op: CompareOp; value: number })
  | (FilterBase & {
      kind: 'topN';
      dateLevel?: DateLevel;
      n: number;
      by: { field: FieldRef; agg?: AggFn };
      direction: 'top' | 'bottom';
    });

export const CHART_TYPES = [
  'bar',
  'stackedBar',
  'line',
  'area',
  'scatter',
  'pie',
  'donut',
  'heatmap',
  'table',
  'pivot',
  'kpi',
  // Templates (v0.10): see docs/TEMPLATES.md.
  'percentBar',
  'combo',
  'lollipop',
  'waterfall',
  'bump',
  'stream',
  'race',
  'calendar',
  'treemap',
  'sunburst',
  'sankey',
  'funnel',
  'radar',
  'radialBar',
  'gauge'
] as const;
export type ChartType = (typeof CHART_TYPES)[number];

export interface SortSpec {
  itemId: string;
  dir: 'asc' | 'desc';
}

export interface VizSpec {
  chartType: ChartType | 'auto';
  columns: ShelfItem[];
  rows: ShelfItem[];
  color?: ShelfItem;
  size?: ShelfItem;
  label?: ShelfItem;
  tooltip: ShelfItem[];
  filters: FilterDef[];
  sort?: SortSpec;
  /**
   * Id of the dimension item that table calculations run along. The other dimensions partition
   * them. Undefined, or an item no longer in the view, means the first dimension on Columns,
   * then Rows, then Color.
   */
  calcAlong?: string;
  /** Bar charts and tables: add a grand total bar or row. Older versions ignore it. See src/shared/totals.ts. */
  showTotal?: boolean;
}

export interface Worksheet {
  id: string;
  name: string;
  spec: VizSpec;
}

export interface TileLayout {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type SlicerType = 'list' | 'dateRange' | 'numericRange';

export interface SlicerState {
  values?: Scalar[];
  min?: Scalar;
  max?: Scalar;
}

export type Tile =
  | { id: string; kind: 'worksheet'; worksheetId: string; layout: TileLayout; title?: string }
  | { id: string; kind: 'text'; text: string; layout: TileLayout }
  | {
      id: string;
      kind: 'slicer';
      field: FieldRef;
      slicerType: SlicerType;
      layout: TileLayout;
      title?: string;
      state?: SlicerState;
    };

export interface DashboardPage {
  id: string;
  name: string;
  tiles: Tile[];
}

export interface Dashboard {
  id: string;
  name: string;
  pages: DashboardPage[];
}

/**
 * One slide of a story. A chart slide keeps its own copy of a worksheet's view, captured when it was
 * added, so later slides can show the same chart in other states. See docs/STORIES.md.
 */
export interface StorySlide {
  id: string;
  kind: 'chart' | 'text';
  title?: string;
  /** The caption, or a text slide's text. A blank line starts a paragraph; **bold** is bold. */
  text?: string;
  /** Chart slides: the worksheet the view was captured from. */
  worksheetId?: string;
  /** Chart slides: the view as captured, with this slide's chart type. */
  spec?: VizSpec;
  /** Values of the chart's first dimension to highlight; the others are dimmed. */
  highlight?: Scalar[];
  /** Where a chart slide's title and caption go. */
  captionAt?: 'side' | 'below';
}

/** A story: slides presented one after another. Format 8. */
export interface Story {
  id: string;
  name: string;
  slides: StorySlide[];
  /** Seconds per slide when playing by itself; missing or 0 for manual. */
  autoplay?: number;
  /** Start again after the last slide when playing by itself. */
  loop?: boolean;
}

export type ThemeName = 'light' | 'dark';

/** A saved Explore graph: see docs/EXPLORE.md. */
export interface Exploration {
  id: string;
  name: string;
  /** The fields whose values become nodes. 1 to 6. */
  fields: FieldRef[];
  /** Sizes nodes and weights links. */
  measure: { field: FieldRef; agg: AggFn };
  /** A date field for the timeline. Without it there is no timeline and no change over time. */
  time?: FieldRef;
  /** Values shown per field, largest first. */
  topN: number;
  /** Which links to draw. */
  links: 'surprising' | 'strongest' | 'both';
  colorBy: 'field' | 'change';
  /** Values pulled in around a node ("search around"), format 4. */
  expansions?: Expansion[];
  /** A what-if scenario: changes to the rows of some values, format 4. */
  whatIf?: Lever[];
}

/**
 * Settings of Explore's records view, where each row of a table is a record and the model's
 * relationships are the links between them. Everything is optional: the view guesses sensible
 * defaults from the model. See docs/EXPLORE.md.
 */
export interface OntologySettings {
  /**
   * Per table id: the column that identifies a record and the one that names it; whether its rows are
   * records, a weekly series shown inside the records it points at, or hidden; and which columns hold
   * the dates and hours the HR measures use (see src/shared/ontology/workforce.ts; empty for none).
   */
  types?: Record<string, { key?: string; label?: string; show?: 'records' | 'series' | 'hidden'; roles?: Record<string, string> }>;
  /** Per link id (see src/shared/ontology/ontology.ts): followed or not, overriding the default. */
  links?: Record<string, boolean>;
  /** Text columns whose shared values become nodes of their own ("same city"), as "tableId.column". */
  valueLinks?: string[];
  /** Per table id: filters on its records. */
  filters?: Record<string, FilterDef[]>;
}

/** One value of one field: identifies a node in an Explore graph. */
export interface ValueRef {
  field: FieldRef;
  value: Scalar;
}

/** The top values of `field` among the rows of `from`, drawn as nodes linked to it. */
export interface Expansion {
  id: string;
  from: ValueRef;
  field: FieldRef;
  /** How many values to pull in, largest first. */
  limit: number;
}

/** What if every row of `target` changed by `change` (a fraction: 0.1 is +10%, -1 removes it)? */
export interface Lever {
  target: ValueRef;
  change: number;
}

/**
 * Project file format. 2 added data cleaning steps (TableDef.steps); 3 added Explore graphs
 * (Project.explorations); 4 added expansions and what-if scenarios to them; 5 added folder sources
 * (TableSource.folder) and automatic refresh (TableDef.refresh); 6 added the records view's settings
 * (Project.ontology); 7 added quality checks (TableDef.checks) and sensitive fields (Project.privacy);
 * 8 added template chart types (VizSpec.chartType) and stories (Project.stories). Older files open unchanged.
 * Older app versions refuse newer files instead of silently ignoring what they do not understand.
 */
export const FORMAT_VERSION = 8;

export interface Project {
  formatVersion: number;
  name: string;
  model: Model;
  worksheets: Worksheet[];
  dashboards: Dashboard[];
  /** Explore graphs (format 3; expansions and what-if in format 4). */
  explorations?: Exploration[];
  /** Explore's records view: how tables read as types of records, and which links it follows (format 6). */
  ontology?: OntologySettings;
  /** Sensitive fields (format 7). */
  privacy?: PrivacySettings;
  /** Stories: slides of charts and text to present (format 8). */
  stories?: Story[];
  theme?: ThemeName;
}

export interface OutputColumn {
  /** Shelf item id this column was produced for. */
  key: string;
  /** Column alias in the result. */
  alias: string;
  role: 'dimension' | 'measure';
  type: DataType;
  label: string;
  dateLevel?: DateLevel;
}

export interface QueryResult {
  columns: OutputColumn[];
  rows: Scalar[][];
  /** True when more rows matched than the row limit; only the first `limit` are returned. */
  truncated: boolean;
  limit: number;
  warnings: string[];
  elapsedMs: number;
  /**
   * The grand total, when the view shows one: rows laid out like `rows`, with null for the dimensions
   * it adds up over. One row, or one per value of a dimension on Color.
   */
  total?: Scalar[][];
}
