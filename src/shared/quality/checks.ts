// Quality checks: rules a table's data must meet, run after every load (see docs/TRUST.md).
//
// This module is pure: it turns a check into SQL over a source relation, with every value bound as a
// parameter and every identifier quoted, and turns the numbers that come back into plain words. The
// engine (src/main/engine/engine.ts) runs the SQL.
import { quoteIdent as q } from '../compiler/sql';
import type { DataType, Model, QualityCheck, Relationship, Scalar, TableDef } from '../types';

/** A relation to check: a quoted table name or a parenthesised SELECT, with its columns' types. */
export interface CheckSource {
  ref: string;
  columns: { name: string; type: DataType }[];
}

export interface SqlPart {
  sql: string;
  params: Scalar[];
}

/**
 * The SQL for one check. `count` returns one row: the number of failing rows (or 1/0 for table-level
 * checks) and the number of rows checked, and for `fresh` the latest date as a third value. `sample`
 * returns up to five examples, with `sampleColumns` naming its columns.
 */
export interface CompiledCheck {
  count: SqlPart;
  sample?: SqlPart;
  sampleColumns?: string[];
}

export interface CheckResult {
  checkId: string;
  status: 'pass' | 'fail' | 'error';
  /** Rows that break the rule (for `rows` and `fresh`, 1 when the table fails). */
  failing: number;
  /** Rows checked. */
  total: number;
  /** What was found, in plain words. */
  detail: string;
  sample?: { columns: string[]; rows: Scalar[][] };
}

/** The outcome of the checks of one table. */
export interface TableHealth {
  tableId: string;
  /** When the checks ran (ms since 1970). */
  at: number;
  results: CheckResult[];
  /** A reload was stopped by a blocking check, so the table keeps the data of its last good load. */
  blocked?: boolean;
}

export const SAMPLE_ROWS = 5;

/** A check before it has an id. */
export type NewCheck = QualityCheck extends infer C ? (C extends QualityCheck ? Omit<C, 'id'> : never) : never;

export class CheckError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CheckError';
  }
}

const isText = (t: DataType): boolean => t === 'string';
const isTemporal = (t: DataType): boolean => t === 'date' || t === 'datetime';

function column(src: CheckSource, name: string): { name: string; type: DataType } {
  const c = src.columns.find((x) => x.name === name);
  if (!c) throw new CheckError(`The column ${name} is not in the table any more.`);
  return c;
}

/** Columns shown next to a failing row so it can be found: the first two that the check does not use. */
function identifying(src: CheckSource, used: string[]): string[] {
  return src.columns
    .map((c) => c.name)
    .filter((n) => !used.includes(n))
    .slice(0, 2);
}

/** A bound value cast to the column's kind, so dates and numbers compare as such. */
function typedParam(t: DataType, i: number): string {
  if (t === 'date') return `CAST($${i} AS DATE)`;
  if (t === 'datetime') return `CAST($${i} AS TIMESTAMP)`;
  if (t === 'integer' || t === 'number') return `CAST($${i} AS DOUBLE)`;
  return `CAST($${i} AS VARCHAR)`;
}

/** Compiles one check. `other` gives the relation of another table, for `foundIn`. Throws CheckError. */
export function compileCheck(check: QualityCheck, src: CheckSource, other: (tableId: string) => CheckSource | undefined, today: string): CompiledCheck {
  const from = src.ref;
  const failingRows = (cond: string, params: Scalar[], used: string[]): CompiledCheck => {
    const show = [...used, ...identifying(src, used)];
    return {
      count: { sql: `SELECT COUNT(*) FILTER (WHERE ${cond}), COUNT(*) FROM ${from}`, params },
      sample: { sql: `SELECT ${show.map(q).join(', ')} FROM ${from} WHERE ${cond} LIMIT ${SAMPLE_ROWS}`, params },
      sampleColumns: show
    };
  };
  switch (check.kind) {
    case 'required': {
      const c = column(src, check.column);
      const x = q(c.name);
      return failingRows(isText(c.type) ? `(${x} IS NULL OR TRIM(${x}) = '')` : `${x} IS NULL`, [], [c.name]);
    }
    case 'unique': {
      if (!check.columns.length) throw new CheckError('Choose at least one column.');
      const cols = check.columns.map((n) => q(column(src, n).name));
      const filled = cols.map((x) => `${x} IS NOT NULL`).join(' AND ');
      const dup = `SELECT ${cols.join(', ')}, COUNT(*) AS n FROM ${from} WHERE ${filled} GROUP BY ALL HAVING COUNT(*) > 1`;
      return {
        count: { sql: `SELECT COALESCE((SELECT SUM(n) FROM (${dup})), 0), (SELECT COUNT(*) FROM ${from})`, params: [] },
        sample: { sql: `SELECT * FROM (${dup}) ORDER BY n DESC LIMIT ${SAMPLE_ROWS}`, params: [] },
        sampleColumns: [...check.columns, 'rows']
      };
    }
    case 'foundIn': {
      const c = column(src, check.column);
      const o = other(check.table);
      if (!o) throw new CheckError('The table it refers to is not loaded.');
      const y = q(column(o, check.toColumn).name);
      const x = q(c.name);
      const cond = `${x} IS NOT NULL AND CAST(${x} AS VARCHAR) NOT IN (SELECT DISTINCT CAST(${y} AS VARCHAR) FROM ${o.ref} WHERE ${y} IS NOT NULL)`;
      return {
        count: { sql: `SELECT COUNT(*) FILTER (WHERE ${cond}), COUNT(*) FROM ${from}`, params: [] },
        sample: { sql: `SELECT ${x}, COUNT(*) AS n FROM ${from} WHERE ${cond} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${SAMPLE_ROWS}`, params: [] },
        sampleColumns: [c.name, 'rows']
      };
    }
    case 'range': {
      const c = column(src, check.column);
      const x = q(c.name);
      const parts: string[] = [];
      const params: Scalar[] = [];
      if (check.min !== undefined && check.min !== null) {
        params.push(check.min);
        parts.push(`${x} < ${typedParam(c.type, params.length)}`);
      }
      if (check.max !== undefined && check.max !== null) {
        params.push(check.max);
        parts.push(`${x} > ${typedParam(c.type, params.length)}`);
      }
      if (!parts.length) throw new CheckError('Set a lowest or a highest value.');
      return failingRows(`(${parts.join(' OR ')})`, params, [c.name]);
    }
    case 'order': {
      const a = column(src, check.column);
      const b = column(src, check.later);
      return failingRows(`${q(a.name)} IS NOT NULL AND ${q(b.name)} IS NOT NULL AND ${q(a.name)} > ${q(b.name)}`, [], [a.name, b.name]);
    }
    case 'rows': {
      const parts: string[] = [];
      const params: Scalar[] = [];
      if (check.min !== undefined) {
        params.push(check.min);
        parts.push(`COUNT(*) < $${params.length}`);
      }
      if (check.max !== undefined) {
        params.push(check.max);
        parts.push(`COUNT(*) > $${params.length}`);
      }
      if (!parts.length) throw new CheckError('Set a lowest or a highest number of rows.');
      return { count: { sql: `SELECT CASE WHEN ${parts.join(' OR ')} THEN 1 ELSE 0 END, COUNT(*) FROM ${from}`, params } };
    }
    case 'fresh': {
      const c = column(src, check.column);
      if (!isTemporal(c.type)) throw new CheckError(`${c.name} is not a date column.`);
      const x = `CAST(${q(c.name)} AS DATE)`;
      return {
        count: {
          sql: `SELECT CASE WHEN MAX(${x}) IS NULL OR date_diff('day', MAX(${x}), CAST($1 AS DATE)) > $2 THEN 1 ELSE 0 END, COUNT(*), CAST(MAX(${x}) AS VARCHAR) FROM ${from}`,
          params: [today, check.days]
        }
      };
    }
  }
}

const n = (v: number): string => v.toLocaleString('en-US');

function share(failing: number, total: number): string {
  if (!total) return '';
  const p = (failing / total) * 100;
  return ` (${p < 0.1 ? '<0.1' : p < 10 ? p.toFixed(1) : Math.round(p)}%)`;
}

function valueText(v: Scalar | undefined): string {
  return typeof v === 'number' ? n(v) : String(v);
}

/** The rule in plain words, such as "store_id is filled in". */
export function describeCheck(check: QualityCheck, tableName: (id: string) => string = (id) => id): string {
  switch (check.kind) {
    case 'required':
      return `${check.column} is filled in`;
    case 'unique':
      return check.columns.length === 1 ? `${check.columns[0]} is unique` : `${check.columns.join(' + ')} together are unique`;
    case 'foundIn':
      return `${check.column} is found in ${tableName(check.table)}.${check.toColumn}`;
    case 'range': {
      const has = (v: Scalar | undefined): boolean => v !== undefined && v !== null;
      if (has(check.min) && has(check.max)) return `${check.column} is between ${valueText(check.min)} and ${valueText(check.max)}`;
      if (has(check.min)) return `${check.column} is at least ${valueText(check.min)}`;
      return `${check.column} is at most ${valueText(check.max)}`;
    }
    case 'order':
      return `${check.column} is not after ${check.later}`;
    case 'rows':
      if (check.min !== undefined && check.max !== undefined) return `between ${n(check.min)} and ${n(check.max)} rows`;
      if (check.min !== undefined) return `at least ${n(check.min)} row${check.min === 1 ? '' : 's'}`;
      return `at most ${n(check.max ?? 0)} rows`;
    case 'fresh':
      return `latest ${check.column} is at most ${n(check.days)} day${check.days === 1 ? '' : 's'} old`;
  }
}

/** What a check found, in plain words. `latest` is the latest date, for `fresh`. */
export function describeOutcome(check: QualityCheck, failing: number, total: number, latest?: Scalar): string {
  const rows = (k: number): string => `${n(k)} row${k === 1 ? '' : 's'}`;
  if (check.kind === 'rows') return `${rows(total)}${failing ? `, expected ${describeCheck(check)}` : ''}`;
  if (check.kind === 'fresh') return latest === null || latest === undefined ? `${check.column} has no dates` : `latest ${check.column} is ${String(latest)}`;
  if (!failing) return total ? `all ${rows(total)} pass` : 'no rows to check';
  const of = ` of ${n(total)}${share(failing, total)}`;
  switch (check.kind) {
    case 'required':
      return `${n(failing)}${of} have no ${check.column}`;
    case 'unique':
      return `${n(failing)}${of} share their ${check.columns.join(' + ')} with another row`;
    case 'foundIn':
      return `${n(failing)}${of} have a ${check.column} that is not found`;
    case 'range':
      return `${n(failing)}${of} are out of range`;
    case 'order':
      return `${n(failing)}${of} have ${check.column} after ${check.later}`;
  }
}

/** Whether a result stops a reload: a failed (not merely broken) blocking check. */
export function blocks(check: QualityCheck, result: CheckResult): boolean {
  return !!check.block && result.status === 'fail';
}

/** Overall state of a table's checks. */
export function healthState(h: TableHealth | undefined): 'none' | 'pass' | 'fail' | 'error' {
  if (!h || !h.results.length) return 'none';
  if (h.results.some((r) => r.status === 'fail')) return 'fail';
  if (h.results.some((r) => r.status === 'error')) return 'error';
  return 'pass';
}

/** Two checks test the same thing. */
export function sameCheck(a: QualityCheck, b: QualityCheck): boolean {
  const { id: _a, block: _ab, ...x } = a;
  const { id: _b, block: _bb, ...y } = b;
  return JSON.stringify(x) === JSON.stringify(y);
}

const START = /(^|_)(hire|hired|start|started|join|joined|begin|from|open|opened|posted)(_|$)/i;
const END = /(^|_)(exit|exited|end|ended|leave|left|termination|terminated|until|to|close|closed|filled)(_|$)/i;

/**
 * Checks that are likely to fit a table: its links to other tables must find their ids, the column
 * others link to must be filled in and unique, start dates must not be after end dates, and the table
 * must not be empty. Checks it already has are left out. Ids are left empty for the caller to fill.
 */
export function suggestChecks(table: TableDef, model: Model): NewCheck[] {
  const out: NewCheck[] = [];
  const has = (c: NewCheck): boolean =>
    (table.checks ?? []).some((x) => sameCheck(x, { ...c, id: '' } as QualityCheck)) || out.some((x) => JSON.stringify(x) === JSON.stringify(c));
  const add = (c: NewCheck): void => {
    if (!has(c)) out.push(c);
  };
  const names = new Set(table.columns.map((c) => c.name));
  const keys = new Set<string>();
  const rels: Relationship[] = model.relationships;
  for (const r of rels) {
    // The "one" side of a link holds a key: it must be there and unique.
    if (r.toTable === table.id && (r.cardinality === 'many-to-one' || r.cardinality === 'one-to-one') && names.has(r.toColumn)) keys.add(r.toColumn);
    if (r.fromTable === table.id && (r.cardinality === 'one-to-many' || r.cardinality === 'one-to-one') && names.has(r.fromColumn)) keys.add(r.fromColumn);
  }
  for (const k of keys) {
    add({ kind: 'required', column: k });
    add({ kind: 'unique', columns: [k] });
  }
  for (const r of rels) {
    if (r.fromTable === table.id && r.cardinality === 'many-to-one' && names.has(r.fromColumn))
      add({ kind: 'foundIn', column: r.fromColumn, table: r.toTable, toColumn: r.toColumn });
    if (r.toTable === table.id && r.cardinality === 'one-to-many' && names.has(r.toColumn))
      add({ kind: 'foundIn', column: r.toColumn, table: r.fromTable, toColumn: r.fromColumn });
  }
  const dates = table.columns.filter((c) => isTemporal(c.override ?? c.type)).map((c) => c.name);
  for (const a of dates.filter((d) => START.test(d)))
    for (const b of dates.filter((d) => END.test(d) && d !== a)) if (stem(a) === stem(b) || dates.length <= 4) add({ kind: 'order', column: a, later: b });
  add({ kind: 'rows', min: 1 });
  return out;
}

/** "hire_date" and "exit_date" share the stem "date"; used to pair start and end columns. */
function stem(name: string): string {
  return name.toLowerCase().replace(START, '_').replace(END, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
}
