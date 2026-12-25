/**
 * The DuckDB engine. It runs in the main process and uses two DuckDB instances:
 *
 * - The query instance holds the imported tables and runs every query the compiler produces.
 *   It is created with `enable_external_access = false`, so it cannot read or write files or
 *   install extensions, whatever SQL reaches it.
 * - The reader instance only ever runs the fixed import statements in this file, with the path of a
 *   file the user chose bound as a parameter. Rows are streamed from it into the query instance
 *   as DuckDB data chunks.
 *
 * Neither instance auto-installs or auto-loads extensions. Parquet and JSON readers are built in.
 */
import { DuckDBInstance, LIST, listValue, VARCHAR, type DuckDBConnection, type DuckDBResult, type DuckDBType, type DuckDBValue } from '@duckdb/node-api';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import type { CardinalityResult, ColumnProfile, ImportGuard, ImportResult, PrepareResult, PreviewResult, QueryRequest } from '@shared/api';
import { compileViz, type CompiledQuery } from '@shared/compiler/compile';
import { resolveChartType } from '@shared/recommend/recommend';
import { alignTotal, totalSkipsFilters, totalSpec } from '@shared/totals';
import { duckTypeToDataType, engineTableName, quoteIdent as q, sqlType } from '@shared/compiler/sql';
import { classifyCardinality } from '@shared/model/relationships';
import { candidates, judge, measurable, type ColumnStats, type Discovery, type Measured } from '@shared/model/discover';
import { effectiveType } from '@shared/formula/check';
import { blocks, CheckError, compileCheck, describeOutcome, type CheckResult, type CheckSource, type TableHealth } from '@shared/quality/checks';
import { appendSources, compilePrep, type PrepColumn, type PrepSource } from '@shared/prep/prep';
import {
  FOLDER_FORMATS,
  formatName,
  isServerFormat,
  SOURCE_FILE_COLUMN,
  type ColumnDef,
  type DataType,
  type FileFormat,
  type Model,
  type PrepStep,
  type QueryResult,
  type Relationship,
  type Scalar,
  type TableDef,
  type TableSource
} from '@shared/types';
import { Connector, ConnectorError, isScalarType, type DbTable } from './connector';
import { readExcelFilesToCsv, readExcelToCsv } from './excel';
import { folderFiles, MAX_FOLDER_FILES, sourceStamp } from './files';
import { toScalar } from './values';

const LOCKED = {
  autoinstall_known_extensions: 'false',
  autoload_known_extensions: 'false',
  allow_community_extensions: 'false'
};

/** File extensions the engine will read for each file format. Anything else is refused. */
export const FORMAT_EXTENSIONS: Record<FileFormat, string[]> = {
  csv: ['.csv', '.txt'],
  tsv: ['.tsv', '.tab', '.txt'],
  parquet: ['.parquet', '.pq'],
  json: ['.json', '.jsonl', '.ndjson'],
  excel: ['.xlsx'],
  sqlite: ['.db', '.sqlite', '.sqlite3', '.db3']
};

export class EngineError extends Error {
  constructor(
    message: string,
    public readonly code: 'missing' | 'cancelled' | 'invalid' | 'failed' | 'password' | 'unavailable' = 'failed'
  ) {
    super(message);
    this.name = 'EngineError';
  }
}

export class Engine {
  private readonly running = new Map<string, DuckDBConnection>();
  private readonly cancelled = new Set<string>();

  private constructor(
    private readonly query_: DuckDBInstance,
    private readonly reader: DuckDBInstance,
    readonly connector: Connector
  ) {}

  /** `extensionsDir` holds DuckDB's database connectors; without them, database imports report that they are unavailable. */
  static async create(opts: { extensionsDir?: string } = {}): Promise<Engine> {
    const query = await DuckDBInstance.create(':memory:', { ...LOCKED, enable_external_access: 'false' });
    const reader = await DuckDBInstance.create(':memory:', LOCKED);
    // Lock the query instance's configuration so later SQL cannot turn file access back on.
    const c = await query.connect();
    await c.run('SET lock_configuration = true');
    c.closeSync();
    return new Engine(query, reader, new Connector(opts.extensionsDir ?? ''));
  }

  /** The tables in a database. Servers need the password. */
  async listDbTables(source: TableSource, password?: string): Promise<DbTable[]> {
    if (source.format === 'sqlite') await checkFile(source);
    try {
      return await this.connector.listTables(source, password);
    } catch (e) {
      throw asEngineError(e);
    }
  }

  private async withQuery<T>(fn: (c: DuckDBConnection) => Promise<T>): Promise<T> {
    const c = await this.query_.connect();
    try {
      return await fn(c);
    } finally {
      c.closeSync();
    }
  }

  // ------------------------------------------------------------------ import

  /**
   * Imports a file for `tableId`, replacing any previous data, then applies the table's cleaning steps.
   * The file's rows are kept unchanged in a raw table, so steps can be edited without reading the file again.
   */
  async importTable(tableId: string, source: TableSource, steps: PrepStep[] = [], password?: string, guard?: ImportGuard): Promise<ImportResult> {
    const started = Date.now();
    // Taken before reading, so a change made while the source is read is noticed afterwards.
    const stamp = await sourceStamp(source);
    // With a blocking check, the previous data is kept aside until the new data has passed.
    const keep = !!guard?.model.tables.find((t) => t.id === tableId)?.checks?.some((c) => c.block) && (await this.hasRaw(tableId));
    const finish = async (): Promise<ImportResult> => {
      let prepared = await this.applySteps(tableId, steps);
      let health: TableHealth | undefined;
      if (guard) {
        health = await this.runChecks(withColumns(guard.model, tableId, prepared.columns), tableId);
        const table = guard.model.tables.find((t) => t.id === tableId);
        const stop =
          keep &&
          health.results.some((r) => {
            const check = table?.checks?.find((c) => c.id === r.checkId);
            return !!check && blocks(check, r);
          });
        if (stop) {
          await this.restorePrevious(tableId);
          prepared = await this.applySteps(tableId, steps);
          health = { ...health, blocked: true };
        }
      }
      if (keep) await this.withQuery((c) => dropRelation(c, prevTableName(tableId)));
      const fingerprint = await this.fingerprint(tableId);
      return { ...prepared, elapsedMs: Date.now() - started, stamp, health, fingerprint };
    };
    if (source.format === 'sqlite' || isServerFormat(source.format)) {
      if (source.format === 'sqlite') await checkFile(source);
      try {
        await this.connector.read(source, password, (result) => this.copyInto(tableId, result, keep));
      } catch (e) {
        throw asEngineError(e);
      }
      return finish();
    }

    let tempDir: string | undefined;
    let input: DuckDBValue = source.path;
    let inputType: DuckDBType | undefined;
    let format: FileFormat = source.format;
    let files: string[] | undefined;
    if (source.folder) {
      files = await checkFolder(source);
      input = listValue(files);
      inputType = LIST(VARCHAR);
    } else await checkFile(source);

    const rc = await this.reader.connect();
    try {
      if (format === 'excel') {
        // Workbooks are written out as CSV, so DuckDB infers column types as it does for CSV files.
        tempDir = await fs.mkdtemp(join(tmpdir(), 'ontology-xlsx-'));
        if (files) input = listValue(await readExcelFilesToCsv(files, tempDir, source.sheet));
        else {
          const csv = join(tempDir, 'sheet.csv');
          await readExcelToCsv(source.path, csv, source.sheet);
          input = csv;
        }
        format = 'csv';
      }
      const reader = readerSql(format, !!source.folder, source.format === 'excel');
      const types = inputType ? [inputType] : undefined;
      // Describe first, so nested JSON values can be converted to text.
      const desc = await rc.runAndReadAll(`DESCRIBE SELECT * FROM ${reader}`, [input], types);
      const described = desc.getRowsJS().map((r) => ({ name: String(r[0]), type: String(r[1]) }));
      const columns = described.filter((c) => c.name !== FILE_COLUMN);
      if (columns.length === 0) throw new EngineError(source.folder ? 'The files have no columns' : 'The file has no columns', 'invalid');
      const parts = columns.map((c) => (isScalarType(c.type) ? q(c.name) : `CAST(${q(c.name)} AS VARCHAR) AS ${q(c.name)}`));
      if (source.folder) {
        // A workbook's CSV copy is named after it plus ".csv"; the column names the workbook.
        const name = source.format === 'excel' ? `regexp_replace(parse_filename(${q(FILE_COLUMN)}), '\\.csv$', '')` : `parse_filename(${q(FILE_COLUMN)})`;
        parts.push(`${name} AS ${q(sourceFileColumn(columns.map((c) => c.name)))}`);
      }
      const result = await rc.stream(`SELECT ${parts.join(', ')} FROM ${reader}`, [input], types);
      await this.copyInto(tableId, result, keep);
      return await finish();
    } catch (e) {
      if (e instanceof EngineError) throw e;
      throw new EngineError(`Could not read ${source.path}: ${cleanMessage(e)}`, 'invalid');
    } finally {
      rc.closeSync();
      if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
    }
  }

  private async hasRaw(tableId: string): Promise<boolean> {
    return this.withQuery(async (c) => (await relationType(c, rawTableName(tableId))) !== null);
  }

  /** Puts back the data kept aside by an import whose new data failed a blocking check. */
  private async restorePrevious(tableId: string): Promise<void> {
    await this.withQuery(async (c) => {
      const prev = prevTableName(tableId);
      if ((await relationType(c, prev)) === null) return;
      await dropRelation(c, engineTableName(tableId));
      await dropRelation(c, rawTableName(tableId));
      await c.run(`ALTER TABLE ${q(prev)} RENAME TO ${q(rawTableName(tableId))}`);
    });
  }

  /**
   * Text that changes whenever the table's data changes, whatever the row order: an XOR of a hash of
   * every row. Null when it cannot be worked out.
   */
  async fingerprint(tableId: string): Promise<string | null> {
    try {
      return await this.withQuery(async (c) => {
        const r = await c.runAndReadAll(`SELECT CAST(COALESCE(bit_xor(hash(p)), 0) AS VARCHAR), COUNT(*) FROM ${q(engineTableName(tableId))} AS p`);
        const [h, rows] = r.getRowsJS()[0];
        return `${String(rows)}:${String(h)}`;
      });
    } catch {
      return null;
    }
  }

  /**
   * Runs a table's quality checks against the data loaded now. A check that cannot run (for example
   * because a column is gone) is reported as an error, not a failure. See src/shared/quality/checks.ts.
   */
  async runChecks(model: Model, tableId: string, today = new Date().toISOString().slice(0, 10)): Promise<TableHealth> {
    const table = model.tables.find((t) => t.id === tableId);
    const at = Date.now();
    if (!table?.checks?.length) return { tableId, at, results: [] };
    return this.withQuery(async (c) => {
      const sources = new Map<string, CheckSource | null>();
      const source = async (id: string): Promise<CheckSource | undefined> => {
        if (!sources.has(id)) {
          const t = model.tables.find((x) => x.id === id);
          sources.set(id, t && (await relationType(c, engineTableName(id))) !== null ? await checkSource(c, t) : null);
        }
        return sources.get(id) ?? undefined;
      };
      const self = await source(tableId);
      const results: CheckResult[] = [];
      for (const check of table.checks ?? []) {
        if (!self) {
          results.push({ checkId: check.id, status: 'error', failing: 0, total: 0, detail: 'The table has no data loaded.' });
          continue;
        }
        try {
          if (check.kind === 'foundIn') await source(check.table);
          const compiled = compileCheck(check, self, (id) => sources.get(id) ?? undefined, today);
          const r = await c.runAndReadAll(compiled.count.sql, compiled.count.params);
          const [row] = convertRows(r.getRowsJS(), r.columnTypes());
          const failing = Number(row[0]);
          const total = Number(row[1]);
          const result: CheckResult = {
            checkId: check.id,
            status: failing > 0 ? 'fail' : 'pass',
            failing,
            total,
            detail: describeOutcome(check, failing, total, row[2])
          };
          if (failing > 0 && compiled.sample && compiled.sampleColumns) {
            const s = await c.runAndReadAll(compiled.sample.sql, compiled.sample.params);
            result.sample = { columns: compiled.sampleColumns, rows: convertRows(s.getRowsJS(), s.columnTypes()) };
          }
          results.push(result);
        } catch (e) {
          const message = e instanceof CheckError ? e.message : `The check could not run: ${cleanMessage(e)}`;
          results.push({ checkId: check.id, status: 'error', failing: 0, total: 0, detail: message });
        }
      }
      return { tableId, at, results };
    });
  }

  private async copyInto(tableId: string, result: DuckDBResult, keepPrevious = false): Promise<number> {
    const names = result.columnNames();
    const types = result.columnTypes();
    const final = rawTableName(tableId);
    const staging = `${final}__loading`;
    return this.withQuery(async (c) => {
      await c.run(`DROP TABLE IF EXISTS ${q(staging)}`);
      await c.run(`CREATE TABLE ${q(staging)} (${names.map((n, i) => `${q(n)} ${types[i].toString()}`).join(', ')})`);
      let rows = 0;
      try {
        const app = await c.createAppender(staging);
        for (;;) {
          const chunk = await result.fetchChunk();
          if (!chunk || chunk.rowCount === 0) break;
          app.appendDataChunk(chunk);
          rows += chunk.rowCount;
        }
        app.flushSync();
        app.closeSync();
      } catch (e) {
        await c.run(`DROP TABLE IF EXISTS ${q(staging)}`);
        throw e;
      }
      // Swap in the new data only once it has fully loaded.
      if (keepPrevious && (await relationType(c, final)) !== null) {
        await dropRelation(c, prevTableName(tableId));
        await c.run(`ALTER TABLE ${q(final)} RENAME TO ${q(prevTableName(tableId))}`);
      }
      await c.run(`DROP TABLE IF EXISTS ${q(final)}`);
      await c.run(`ALTER TABLE ${q(staging)} RENAME TO ${q(final)}`);
      return rows;
    });
  }

  /**
   * Builds the table that views query from the raw import and the cleaning steps. With no steps it is
   * a view of the raw table, so no data is copied. With steps it is a new table, built with bound
   * parameters and swapped in once complete. A step that does not fit, or fails when run, is reported
   * in `stepError`, and the table then reflects the steps before it.
   */
  async applySteps(tableId: string, steps: PrepStep[]): Promise<PrepareResult> {
    const raw = rawTableName(tableId);
    const final = engineTableName(tableId);
    return this.withQuery(async (c) => {
      if ((await relationType(c, raw)) === null) throw new EngineError('The table has no data loaded. Reload it from its source.', 'missing');
      const base: PrepSource = { ref: q(raw), columns: await describeColumns(c, q(raw)) };
      const others = new Map<string, PrepSource>();
      for (const id of appendSources(steps)) {
        const name = engineTableName(id);
        if (id !== tableId && (await relationType(c, name)) !== null) others.set(id, { ref: q(name), columns: await describeColumns(c, q(name)) });
      }
      let compiled = compilePrep(base, steps, (id) => others.get(id), tableId);
      let stepError = compiled.error ? { stepId: compiled.error.stepId, message: compiled.error.message } : undefined;
      const staging = `${final}__prep`;
      await dropRelation(c, staging);
      if (compiled.applied > 0) {
        // Run the steps; if one fails at run time (for example two appended columns that cannot be combined),
        // drop steps from the end until the rest run, and report the first step left out.
        for (;;) {
          try {
            await c.run(`CREATE TABLE ${q(staging)} AS ${compiled.sql}`, compiled.params);
            break;
          } catch (e) {
            const failed = steps[compiled.applied - 1];
            stepError = { stepId: failed.id, message: cleanMessage(e) };
            compiled = compilePrep(base, steps.slice(0, compiled.applied - 1), (id) => others.get(id), tableId);
            if (compiled.applied === 0) break;
          }
        }
      }
      await dropRelation(c, final);
      if (compiled.applied > 0) await c.run(`ALTER TABLE ${q(staging)} RENAME TO ${q(final)}`);
      else await c.run(`CREATE VIEW ${q(final)} AS SELECT * FROM ${q(raw)}`);
      const r = await c.runAndReadAll(`DESCRIBE SELECT * FROM ${q(final)}`);
      const columns: ColumnDef[] = r.getRowsJS().map((row) => {
        const t = String(row[1]);
        return { name: String(row[0]), sourceType: t, type: duckTypeToDataType(t) };
      });
      const count = await c.runAndReadAll(`SELECT COUNT(*) FROM ${q(final)}`);
      return { columns, rowCount: Number(count.getRowsJS()[0][0]), stepError };
    });
  }

  async dropTable(tableId: string): Promise<void> {
    await this.withQuery(async (c) => {
      await dropRelation(c, engineTableName(tableId));
      await dropRelation(c, `${engineTableName(tableId)}__prep`);
      await dropRelation(c, rawTableName(tableId));
      await dropRelation(c, prevTableName(tableId));
    });
  }

  async hasTable(tableId: string): Promise<boolean> {
    return this.withQuery(async (c) => (await relationType(c, engineTableName(tableId))) !== null);
  }

  // ------------------------------------------------------------------ data view

  /**
   * Rows of a table for the data view. With `uptoStep`, shows the data as it is right after that
   * cleaning step instead of after all of them (type overrides are not applied then).
   */
  async preview(table: TableDef, limit: number, offset: number, uptoStep?: string): Promise<PreviewResult> {
    return this.withQuery(async (c) => {
      let src = typedSource(table);
      let params: Scalar[] = [];
      const steps = table.steps ?? [];
      const upto = uptoStep ? steps.findIndex((s) => s.id === uptoStep) : -1;
      if (upto >= 0) {
        const raw = rawTableName(table.id);
        const base: PrepSource = { ref: q(raw), columns: await describeColumns(c, q(raw)) };
        const others = new Map<string, PrepSource>();
        for (const id of appendSources(steps.slice(0, upto + 1))) {
          const name = engineTableName(id);
          if (id !== table.id && (await relationType(c, name)) !== null) others.set(id, { ref: q(name), columns: await describeColumns(c, q(name)) });
        }
        const compiled = compilePrep(base, steps.slice(0, upto + 1), (id) => others.get(id), table.id);
        src = `(${compiled.sql})`;
        params = compiled.params;
      }
      const n = params.length;
      const r = await c.runAndReadAll(`SELECT * FROM ${src} AS p LIMIT $${n + 1} OFFSET $${n + 2}`, [...params, limit, offset]);
      const total = await c.runAndReadAll(
        upto >= 0 ? `SELECT COUNT(*) FROM ${src} AS p` : `SELECT COUNT(*) FROM ${q(engineTableName(table.id))}`,
        upto >= 0 ? params : []
      );
      return { columns: r.columnNames(), rows: convertRows(r.getRowsJS(), r.columnTypes()), total: Number(total.getRowsJS()[0][0]) };
    });
  }

  async profile(table: TableDef, column: string): Promise<ColumnProfile> {
    const col = table.columns.find((c) => c.name === column);
    if (!col) throw new EngineError(`Column ${column} not found`, 'invalid');
    const t = col.override ?? col.type;
    return this.withQuery(async (c) => {
      const src = typedSource(table, [col]);
      const x = q(col.name);
      const stats = await c.runAndReadAll(`SELECT COUNT(*), COUNT(*) - COUNT(${x}), COUNT(DISTINCT ${x}), MIN(${x}), MAX(${x}) FROM ${src}`);
      const [row] = convertRows(stats.getRowsJS(), stats.columnTypes());
      const [total, nulls, distinct, min, max] = row as [number, number, number, Scalar, Scalar];
      let histogram: { label: string; count: number }[] = [];
      let histogramKind: ColumnProfile['histogramKind'] = 'top';
      const numeric = t === 'integer' || t === 'number';
      const temporal = t === 'date' || t === 'datetime';
      if ((numeric || temporal) && min !== null && max !== null) {
        histogramKind = 'bins';
        const v = temporal ? `epoch(${x})` : `CAST(${x} AS DOUBLE)`;
        const bins = 20;
        const r = await c.runAndReadAll(
          `WITH b AS (SELECT MIN(${v}) AS lo, MAX(${v}) AS hi FROM ${src})
           SELECT CASE WHEN b.hi = b.lo THEN 0 ELSE LEAST(CAST(FLOOR((${v} - b.lo) / (b.hi - b.lo) * $1) AS INTEGER), $1 - 1) END AS bin,
             COUNT(*), ANY_VALUE(b.lo), ANY_VALUE(b.hi)
           FROM ${src}, b WHERE ${x} IS NOT NULL GROUP BY 1 ORDER BY 1`,
          [bins]
        );
        const rows = convertRows(r.getRowsJS(), r.columnTypes());
        const lo = Number(rows[0]?.[2] ?? 0);
        const hi = Number(rows[0]?.[3] ?? 0);
        const width = (hi - lo) / bins;
        const counts = new Map(rows.map((rr) => [rr[0] === null ? 0 : Number(rr[0]), Number(rr[1])]));
        const nb = hi === lo ? 1 : bins;
        histogram = Array.from({ length: nb }, (_, i) => {
          const start = lo + i * width;
          const label = temporal ? new Date(start * 1000).toISOString().slice(0, 10) : roundLabel(start);
          return { label, count: counts.get(i) ?? 0 };
        });
      } else {
        const r = await c.runAndReadAll(`SELECT CAST(${x} AS VARCHAR) AS v, COUNT(*) AS n FROM ${src} GROUP BY 1 ORDER BY 2 DESC, 1 ASC NULLS LAST LIMIT 10`);
        histogram = convertRows(r.getRowsJS(), r.columnTypes()).map((rr) => ({ label: rr[0] === null ? 'Null' : String(rr[0]), count: Number(rr[1]) }));
      }
      return { column, total, nulls, distinct, min, max, histogram, histogramKind };
    });
  }

  async cardinality(model: Model, rel: Omit<Relationship, 'id' | 'cardinality'>): Promise<CardinalityResult> {
    const from = model.tables.find((t) => t.id === rel.fromTable);
    const to = model.tables.find((t) => t.id === rel.toTable);
    const fc = from?.columns.find((c) => c.name === rel.fromColumn);
    const tc = to?.columns.find((c) => c.name === rel.toColumn);
    if (!from || !to || !fc || !tc) throw new EngineError('Relationship columns not found', 'invalid');
    return this.withQuery(async (c) => {
      const unique = async (t: TableDef, col: ColumnDef): Promise<boolean> => {
        const r = await c.runAndReadAll(`SELECT COUNT(${q(col.name)}) = COUNT(DISTINCT ${q(col.name)}) FROM ${typedSource(t, [col])}`);
        return Boolean(r.getRowsJS()[0][0]);
      };
      const fromUnique = await unique(from, fc);
      const toUnique = await unique(to, tc);
      const m = await c.runAndReadAll(
        `SELECT COUNT(*), COUNT(*) FILTER (WHERE ${q(fc.name)} IN (SELECT ${q(tc.name)} FROM ${typedSource(to, [tc])}))
         FROM ${typedSource(from, [fc])} WHERE ${q(fc.name)} IS NOT NULL`
      );
      const [all, matched] = m.getRowsJS()[0].map(Number);
      return { cardinality: classifyCardinality(fromUnique, toUnique), fromUnique, toUnique, matchRate: all === 0 ? 0 : matched / all };
    });
  }

  /**
   * Finds the links between the model's tables from their data: columns whose values are found in
   * another table's unique column. Rules in src/shared/model/discover.ts.
   */
  async discoverLinks(model: Model): Promise<Discovery> {
    const started = Date.now();
    return this.withQuery(async (c) => {
      const stats: ColumnStats[] = [];
      let rows = 0;
      for (const t of model.tables) {
        const cols = measurable(t.columns);
        rows += t.rowCount;
        if (!cols.length) continue;
        const parts = cols.flatMap((col) => {
          const x = q(col.name);
          const text = effectiveType(col) === 'string';
          return [`COUNT(${x})`, `COUNT(DISTINCT ${x})`, `MIN(${x})`, `MAX(${x})`, text ? `AVG(LENGTH(${x}))` : 'NULL'];
        });
        const r = await c.runAndReadAll(`SELECT COUNT(*), ${parts.join(', ')} FROM ${typedSource(t, cols)}`);
        const [row] = convertRows(r.getRowsJS(), r.columnTypes());
        const total = Number(row[0]);
        cols.forEach((col, i) => {
          const o = 1 + i * 5;
          stats.push({
            table: t.id,
            column: col.name,
            type: effectiveType(col),
            rows: total,
            nonNull: Number(row[o]),
            distinct: Number(row[o + 1]),
            min: row[o + 2],
            max: row[o + 3],
            avgLength: row[o + 4] === null ? null : Number(row[o + 4])
          });
        });
      }
      const cands = candidates(model, stats);
      const measured: Measured[] = [];
      const table = (id: string): TableDef => model.tables.find((t) => t.id === id) as TableDef;
      const column = (t: TableDef, name: string): ColumnDef => t.columns.find((col) => col.name === name) as ColumnDef;
      for (const cand of cands) {
        const ft = table(cand.fromTable);
        const tt = table(cand.toTable);
        const fx = q(cand.fromColumn);
        const tx = q(cand.toColumn);
        const r = await c.runAndReadAll(
          `WITH k AS (SELECT DISTINCT ${tx} AS v FROM ${typedSource(tt, [column(tt, cand.toColumn)])} WHERE ${tx} IS NOT NULL),
                f AS (SELECT ${fx} AS v, COUNT(*) AS n FROM ${typedSource(ft, [column(ft, cand.fromColumn)])} WHERE ${fx} IS NOT NULL GROUP BY 1)
           SELECT COUNT(*), COUNT(k.v), COALESCE(SUM(f.n), 0), COALESCE(SUM(f.n) FILTER (WHERE k.v IS NOT NULL), 0)
           FROM f LEFT JOIN k ON f.v = k.v`
        );
        const [d, m, n, mn] = r.getRowsJS()[0].map(Number);
        measured.push({ ...cand, distinct: d, matched: m, rows: n, matchedRows: mn });
      }
      return {
        links: judge(model, stats, measured),
        tables: model.tables.length,
        columns: model.tables.reduce((s, t) => s + t.columns.length, 0),
        rows,
        compared: cands.length,
        elapsedMs: Date.now() - started
      };
    });
  }

  // ------------------------------------------------------------------ queries

  compile(req: QueryRequest, noLimit = false): CompiledQuery {
    return compileViz(req.spec, req.model, { externalFilters: req.externalFilters, maxRows: req.maxRows, noLimit });
  }

  /** Runs a view query. It runs on DuckDB's own threads, so the main process stays responsive. */
  async query(req: QueryRequest): Promise<QueryResult> {
    const compiled = this.compile(req);
    const started = Date.now();
    const c = await this.query_.connect();
    this.running.set(req.requestId, c);
    try {
      if (this.cancelled.delete(req.requestId)) throw new EngineError('Query cancelled', 'cancelled');
      const r = await c.runAndReadAll(compiled.sql, compiled.params);
      const rows = convertRows(r.getRowsJS(), r.columnTypes());
      const truncated = rows.length > compiled.maxRows;
      if (truncated) rows.length = compiled.maxRows;
      const warnings = [...compiled.warnings];
      let total: Scalar[][] | undefined;
      const ts = totalSpec(req.spec, resolveChartType(req.spec, req.model));
      if (ts && rows.length) {
        try {
          const tq = compileViz(ts, req.model, { externalFilters: req.externalFilters, maxRows: 1000 });
          const tr = await c.runAndReadAll(tq.sql, tq.params);
          total = alignTotal(compiled.columns, tq.columns, convertRows(tr.getRowsJS(), tr.columnTypes()));
          if (totalSkipsFilters(req.spec)) warnings.push('The total includes rows that filters on measures hide.');
        } catch (e) {
          if (/interrupt/i.test(cleanMessage(e))) throw e;
          warnings.push(`The total could not be worked out: ${cleanMessage(e)}`);
        }
      }
      return { columns: compiled.columns, rows, truncated, limit: compiled.maxRows, warnings, elapsedMs: Date.now() - started, ...(total ? { total } : {}) };
    } catch (e) {
      if (e instanceof EngineError) throw e;
      const msg = cleanMessage(e);
      if (/interrupt/i.test(msg)) throw new EngineError('Query cancelled', 'cancelled');
      throw new EngineError(msg);
    } finally {
      this.running.delete(req.requestId);
      this.cancelled.delete(req.requestId);
      c.closeSync();
    }
  }

  cancel(requestId: string): void {
    const c = this.running.get(requestId);
    if (c) c.interrupt();
    else {
      // The query may not have started yet; remember the cancel briefly.
      this.cancelled.add(requestId);
      setTimeout(() => this.cancelled.delete(requestId), 10_000).unref?.();
    }
  }

  /** Streams the full result of a view query (no row limit) as CSV text chunks. */
  async *queryCsv(req: QueryRequest): AsyncGenerator<string> {
    const compiled = this.compile(req, true);
    const c = await this.query_.connect();
    try {
      const result = await c.stream(compiled.sql, compiled.params);
      const names = result.columnNames();
      const labels = names.map((n) => compiled.columns.find((col) => col.alias === n)?.label ?? n);
      yield labels.map(csvCell).join(',') + '\r\n';
      const types = result.columnTypes();
      for await (const jsRows of result.yieldRowsJs()) {
        if (jsRows.length === 0) continue;
        const rows = convertRows(jsRows, types);
        yield rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
      }
    } finally {
      c.closeSync();
    }
  }

  /** Runs SQL on the query instance. For tests and the security self-check only; never exposed over IPC. */
  async unsafeRawForTests(sql: string): Promise<Scalar[][]> {
    return this.withQuery(async (c) => {
      const r = await c.runAndReadAll(sql);
      return convertRows(r.getRowsJS(), r.columnTypes());
    });
  }

  close(): void {
    for (const c of this.running.values()) c.interrupt();
    this.query_.closeSync();
    this.reader.closeSync();
  }
}

/** Only data files can be imported, whatever path reaches the engine (for example from a project file). */
async function checkFile(source: TableSource): Promise<void> {
  const allowed = isServerFormat(source.format) ? [] : FORMAT_EXTENSIONS[source.format];
  if (!allowed.includes(extname(source.path).toLowerCase()))
    throw new EngineError(`${source.path} does not look like a ${source.format.toUpperCase()} file, so it was not imported.`, 'invalid');
  try {
    const st = await fs.stat(source.path);
    if (!st.isFile()) throw new EngineError(`${source.path} is not a file`, 'invalid');
  } catch (e) {
    if (e instanceof EngineError) throw e;
    throw new EngineError(`The file ${source.path} was not found. It may have been moved, renamed or deleted.`, 'missing');
  }
}

function asEngineError(e: unknown): EngineError {
  if (e instanceof EngineError) return e;
  if (e instanceof ConnectorError) return new EngineError(e.message, e.code);
  return new EngineError(cleanMessage(e));
}

/** The unchanged rows of the file a table was imported from. Views never read it directly. */
function rawTableName(tableId: string): string {
  return `${engineTableName(tableId)}__raw`;
}

/** The raw data of the last good load, kept while a reload's new data is checked. */
function prevTableName(tableId: string): string {
  return `${engineTableName(tableId)}__prev`;
}

/** The model with a table's columns replaced by the ones just loaded, keeping type overrides. */
function withColumns(model: Model, tableId: string, columns: ColumnDef[]): Model {
  return {
    ...model,
    tables: model.tables.map((t) =>
      t.id !== tableId
        ? t
        : {
            ...t,
            columns: columns.map((col) => {
              const old = t.columns.find((o) => o.name === col.name);
              return old?.override ? { ...col, override: old.override } : col;
            })
          }
    )
  };
}

/** A table as quality checks see it: the loaded columns, with the model's type overrides applied. */
async function checkSource(c: DuckDBConnection, table: TableDef): Promise<CheckSource> {
  const loaded = await describeColumns(c, q(engineTableName(table.id)));
  const columns = loaded.map((col) => {
    const o = table.columns.find((x) => x.name === col.name)?.override;
    return { name: col.name, type: o ?? col.type, cast: !!o && o !== col.type };
  });
  const select = columns.map((col) => (col.cast ? `TRY_CAST(${q(col.name)} AS ${sqlType(col.type)}) AS ${q(col.name)}` : q(col.name))).join(', ');
  return { ref: `(SELECT ${select || '*'} FROM ${q(engineTableName(table.id))})`, columns: columns.map(({ name, type }) => ({ name, type })) };
}

/** 'table', 'view', or null when there is no relation with that name. */
async function relationType(c: DuckDBConnection, name: string): Promise<'table' | 'view' | null> {
  const r = await c.runAndReadAll('SELECT table_type FROM information_schema.tables WHERE table_name = $1', [name]);
  const t = r.getRowsJS()[0]?.[0];
  return t === undefined ? null : String(t) === 'VIEW' ? 'view' : 'table';
}

async function dropRelation(c: DuckDBConnection, name: string): Promise<void> {
  const t = await relationType(c, name);
  if (t) await c.run(`DROP ${t === 'view' ? 'VIEW' : 'TABLE'} ${q(name)}`);
}

async function describeColumns(c: DuckDBConnection, ref: string): Promise<PrepColumn[]> {
  const r = await c.runAndReadAll(`DESCRIBE SELECT * FROM ${ref}`);
  return r.getRowsJS().map((row) => ({ name: String(row[0]), type: duckTypeToDataType(String(row[1])) }));
}

/** Folder sources: the column DuckDB adds with each row's file path. It is replaced by the file name. */
const FILE_COLUMN = '__ontology_file';

/** The name of the column that names each row's file: `source_file`, unless the data already has one. */
export function sourceFileColumn(taken: string[]): string {
  const lower = new Set(taken.map((t) => t.toLowerCase()));
  if (!lower.has(SOURCE_FILE_COLUMN)) return SOURCE_FILE_COLUMN;
  for (let i = 2; ; i++) if (!lower.has(`${SOURCE_FILE_COLUMN}_${i}`)) return `${SOURCE_FILE_COLUMN}_${i}`;
}

function readerSql(format: TableSource['format'], folder: boolean, fromExcel = false): string {
  // Files in a folder are matched by column name, so a file with an extra column does not break the table.
  const many = folder ? `, union_by_name = true, filename = '${FILE_COLUMN}'` : '';
  // A workbook's CSV copy is a local temporary file, so all of it is read to infer the column types:
  // a text value far down a column of numbers would otherwise stop the import.
  const sample = fromExcel ? -1 : 20480;
  switch (format) {
    case 'csv':
      return `read_csv($1, header = true, sample_size = ${sample}${many})`;
    case 'tsv':
      return `read_csv($1, header = true, delim = '\t', sample_size = 20480${many})`;
    case 'parquet':
      return `read_parquet($1${many})`;
    case 'json':
      return `read_json_auto($1${many})`;
    default:
      throw new EngineError(`Unsupported format ${format}`, 'invalid');
  }
}

/** The data files of a folder source. Refuses folders that are missing, empty or too large. */
async function checkFolder(source: TableSource): Promise<string[]> {
  if (!(FOLDER_FORMATS as readonly string[]).includes(source.format))
    throw new EngineError(`A folder can hold CSV, TSV, Parquet, JSON or Excel files, not ${formatName(source.format)}.`, 'invalid');
  let files: string[];
  try {
    const st = await fs.stat(source.path);
    if (!st.isDirectory()) throw new EngineError(`${source.path} is not a folder`, 'invalid');
    files = await folderFiles(source);
  } catch (e) {
    if (e instanceof EngineError) throw e;
    throw new EngineError(`The folder ${source.path} was not found. It may have been moved, renamed or deleted.`, 'missing');
  }
  if (files.length === 0) throw new EngineError(`The folder ${source.path} has no ${formatName(source.format)} files.`, 'missing');
  if (files.length > MAX_FOLDER_FILES)
    throw new EngineError(
      `The folder ${source.path} has ${files.length.toLocaleString('en-US')} files; at most ${MAX_FOLDER_FILES.toLocaleString('en-US')} can be read.`,
      'invalid'
    );
  return files;
}

/** SELECT over an engine table with type overrides applied. */
function typedSource(table: TableDef, only?: ColumnDef[]): string {
  const cols = only ?? table.columns;
  const select = cols
    .map((c) => (c.override && c.override !== c.type ? `TRY_CAST(${q(c.name)} AS ${sqlType(c.override as DataType)}) AS ${q(c.name)}` : q(c.name)))
    .join(', ');
  return `(SELECT ${select || '*'} FROM ${q(engineTableName(table.id))})`;
}

function convertRows(rows: unknown[][], types: DuckDBType[]): Scalar[][] {
  return rows.map((r) => r.map((v, i) => toScalar(v, types[i])));
}

function roundLabel(v: number): string {
  const abs = Math.abs(v);
  return String(abs >= 100 ? Math.round(v) : abs >= 1 ? Math.round(v * 100) / 100 : Math.round(v * 10000) / 10000);
}

/** Escapes a CSV cell. Text that a spreadsheet would run as a formula is prefixed with an apostrophe. */
export function csvCell(v: Scalar): string {
  if (v === null) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function cleanMessage(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.split('\n')[0].replace(/^(Error|Binder Error|Parser Error|Conversion Error|Invalid Input Error|IO Error): /, '');
}
