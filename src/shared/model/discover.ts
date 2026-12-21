// Finding the links in a set of tables from their data, not only their column names.
//
// A link is a column whose values are all (or nearly all) found in another table's unique column:
// orders.cust_ref → customers.id. Research on foreign key discovery (SPIDER, BINDER, Rostin et al.)
// finds these "inclusion dependencies" first, then weeds out coincidences, such as a quantity of 1 to 9
// that also happens to be found among customer ids. This module holds the rules; the engine measures
// the data (src/main/engine/engine.ts, discoverLinks). See docs/AUTO-EXPLORE.md.
import { effectiveType } from '../formula/check';
import type { Cardinality, ColumnDef, DataType, Model, Scalar } from '../types';
import { classifyCardinality } from './relationships';

/** What the engine measures for each column. */
export interface ColumnStats {
  table: string;
  column: string;
  type: DataType;
  rows: number;
  nonNull: number;
  distinct: number;
  min: Scalar;
  max: Scalar;
  /** Average length of text values. */
  avgLength: number | null;
}

/** A column that could be pointed at: unique, mostly filled, an integer or text. */
export interface KeyColumn {
  table: string;
  column: string;
}

/** A pair worth measuring: could `from` point at `to`? */
export interface Candidate {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  /** How strongly the names say so, 0 (not at all) to 2 (clearly). */
  name: 0 | 1 | 2;
}

/** What the engine found for a candidate. */
export interface Measured extends Candidate {
  /** Distinct values in `from`, and how many of them are found in `to`. */
  distinct: number;
  matched: number;
  /** Filled rows in `from`, and how many find a match. */
  rows: number;
  matchedRows: number;
}

export type Confidence = 'high' | 'medium' | 'low';

export interface FoundLink extends Candidate {
  confidence: Confidence;
  /** 0 to 1, for ordering. */
  score: number;
  /** Share of distinct values, and of rows, that find a match. */
  matchRate: number;
  rowMatchRate: number;
  cardinality: Cardinality;
  /** Plain sentences saying why. */
  reasons: string[];
  /** Already a relationship in the model. */
  existing: boolean;
}

export interface Discovery {
  links: FoundLink[];
  tables: number;
  columns: number;
  rows: number;
  /** Pairs of columns whose values were compared. */
  compared: number;
  elapsedMs: number;
}

const KEYISH = /^(id|key|code|ref|reference|no|num|number|nr|sku|uuid|guid|fk|pk)$/;
/** Names that say "an identifier" without saying of what. */
const GENERIC = /^(id|key|code|ref|reference|no|num|number|nr|uuid|guid|fk|pk)$/;
/** Names of amounts and counts, which are never links unless the name says so. */
const MEASURE =
  /^(qty|quantity|amount|amt|price|cost|total|sum|count|cnt|hours|hrs|minutes|mins|age|year|yr|month|day|week|quarter|rate|score|salary|wage|pay|balance|value|discount|tax|units|weight|height|width|length|size|rank|rating|stock|level|grade|percent|pct|duration|days|tenure|headcount|capacity)$/;

/** Lower-case words of a name: "CustRef" and "cust_ref" both give ["cust", "ref"]. */
export function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function singular(w: string): string {
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
  if (/(ses|xes|ches|shes)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && w.length > 3) return w.slice(0, -1);
  return w;
}

/** "cust" stands for "customer", "emp" for "employee", "prod" for "product". */
function abbreviates(short: string, long: string): boolean {
  return short.length >= 3 && long.startsWith(short);
}

/**
 * How strongly the names say that `from` points at `to`:
 * 2 for orders.customer_id → customers.id, orders.cust_ref → customers.id or lines.sku → products.sku;
 * 1 for a key-like name (store_code) that does not name the table, or names only part of it
 * (order_ref and order_lines, whose records are lines); 0 otherwise.
 */
export function nameEvidence(fromColumn: string, toTable: string, toColumn: string): 0 | 1 | 2 {
  const f = words(fromColumn);
  const tw = words(toTable).map(singular);
  const kw = words(toColumn);
  if (!f.length || !tw.length) return 0;
  const joined = (ws: string[]): string => ws.join('');
  // The same name, unless it is only "id".
  if (joined(f) === joined(kw) && !(kw.length === 1 && GENERIC.test(kw[0]))) return 2;
  // "store_code" says an identifier of a store; "id" alone says nothing.
  const keyish = f.some((w) => KEYISH.test(w)) && f.some((w) => !GENERIC.test(w));
  const names = (t: string): boolean => f.some((w) => singular(w) === t || abbreviates(w, t));
  // A table is named by its last word: order_lines holds lines, job_orders holds orders.
  const namesHead = names(tw[tw.length - 1]) || (tw.length > 1 && joined(f.map(singular)).includes(joined(tw)));
  if (namesHead && (keyish || f.length === 1 || kw.every((w) => f.includes(w)))) return 2;
  if (keyish || tw.some(names) || (kw.every((w) => f.includes(w)) && !(kw.length === 1 && GENERIC.test(kw[0])))) return 1;
  return 0;
}

function isMeasure(column: string): boolean {
  const ws = words(column);
  return ws.some((w) => MEASURE.test(w));
}

function joinable(a: DataType, b: DataType): boolean {
  return (a === 'integer' && b === 'integer') || (a === 'string' && b === 'string');
}

/** Columns that could be the target of a link. */
export function keyColumns(stats: ColumnStats[]): ColumnStats[] {
  return stats.filter(
    (s) =>
      (s.type === 'integer' || s.type === 'string') &&
      s.distinct >= 2 &&
      s.distinct === s.nonNull &&
      s.nonNull >= 0.9 * s.rows &&
      (s.type !== 'string' || (s.avgLength ?? 0) <= 80)
  );
}

const byKey = (t: string, c: string): string => `${t}\u0000${c}`;

/** Pairs worth comparing: types that can join, values that could fit, and not an amount. */
export function candidates(model: Model, stats: ColumnStats[]): Candidate[] {
  const keys = keyColumns(stats);
  const keySet = new Set(keys.map((k) => byKey(k.table, k.column)));
  const name = (id: string): string => model.tables.find((t) => t.id === id)?.name ?? id;
  const out: Candidate[] = [];
  for (const f of stats) {
    if (f.type !== 'integer' && f.type !== 'string') continue;
    if (f.distinct < 2) continue;
    for (const k of keys) {
      if (k.table === f.table && k.column === f.column) continue;
      if (!joinable(f.type, k.type)) continue;
      const ev = nameEvidence(f.column, name(k.table), k.column);
      if (isMeasure(f.column) && ev < 2) continue;
      // A unique column pointing at another unique column is usually two numbering schemes that overlap;
      // only the same name (users.id and profiles.user_id) makes it a one-to-one link.
      if (keySet.has(byKey(f.table, f.column)) && ev < 2) continue;
      if (f.distinct > k.distinct * 1.05) continue;
      if (f.type === 'integer' && typeof f.min === 'number' && typeof k.min === 'number' && typeof f.max === 'number' && typeof k.max === 'number') {
        // Values far outside the key's range cannot mostly match.
        const span = Math.max(1, k.max - k.min);
        if (f.min < k.min - 0.1 * span || f.max > k.max + 0.1 * span) continue;
      }
      out.push({ fromTable: f.table, fromColumn: f.column, toTable: k.table, toColumn: k.column, name: ev });
    }
  }
  return out;
}

const pct = (x: number): string => `${x >= 0.995 && x < 1 ? '99.5' : Math.round(x * 100)}%`;
const n = (x: number): string => x.toLocaleString('en-US');

/**
 * Turns measurements into links: keeps values that mostly match, rates how sure we are, and keeps
 * the best target per column, so a column of small integers is not linked to every table numbered 1 to N.
 */
export function judge(model: Model, stats: ColumnStats[], measured: Measured[]): FoundLink[] {
  const stat = new Map(stats.map((s) => [byKey(s.table, s.column), s]));
  const name = (id: string): string => model.tables.find((t) => t.id === id)?.name ?? id;
  const existing = (m: Candidate): boolean =>
    model.relationships.some(
      (r) =>
        (r.fromTable === m.fromTable && r.fromColumn === m.fromColumn && r.toTable === m.toTable && r.toColumn === m.toColumn) ||
        (r.fromTable === m.toTable && r.fromColumn === m.toColumn && r.toTable === m.fromTable && r.toColumn === m.fromColumn)
    );

  const judged: FoundLink[] = [];
  for (const m of measured) {
    const f = stat.get(byKey(m.fromTable, m.fromColumn));
    const k = stat.get(byKey(m.toTable, m.toColumn));
    if (!f || !k || !m.distinct) continue;
    const rate = m.matched / m.distinct;
    const rowRate = m.rows ? m.matchedRows / m.rows : 0;
    const need = m.name === 2 ? 0.8 : 0.98;
    if (rate < need) continue;
    // How much of the key the column uses: a real link to customers uses many of them.
    const coverage = m.distinct / Math.max(1, k.distinct);
    const distinctive = f.type === 'string' ? (f.avgLength ?? 0) >= 3 : m.distinct >= 20 && coverage >= 0.2;
    let confidence: Confidence;
    if (m.name === 2) confidence = rate >= 0.9 ? 'high' : 'medium';
    else if (m.name === 1) confidence = distinctive ? 'high' : 'medium';
    else confidence = distinctive && f.type === 'string' ? 'medium' : distinctive ? 'medium' : 'low';
    const score = rate * 0.5 + m.name * 0.15 + (distinctive ? 0.1 : 0) + Math.min(coverage, 1) * 0.1;
    const reasons = [
      `${pct(rate)} of the ${n(m.distinct)} different ${m.fromColumn} values are found in ${name(m.toTable)}.${m.toColumn}${
        rowRate < 1 ? ` (${pct(rowRate)} of rows)` : ''
      }`,
      `${name(m.toTable)}.${m.toColumn} is unique: one row per value`
    ];
    if (m.name === 2) reasons.push(`the name ${m.fromColumn} points at ${name(m.toTable)}`);
    else if (m.name === 0) reasons.push('found from the data alone; the names do not say so');
    judged.push({
      fromTable: m.fromTable,
      fromColumn: m.fromColumn,
      toTable: m.toTable,
      toColumn: m.toColumn,
      name: m.name,
      confidence,
      score,
      matchRate: rate,
      rowMatchRate: rowRate,
      cardinality: classifyCardinality(f.distinct === f.nonNull, true),
      reasons,
      existing: existing(m)
    });
  }

  // One target per column: the best. A close second without a better name makes the column ambiguous.
  const best = new Map<string, FoundLink[]>();
  for (const l of judged) {
    const id = byKey(l.fromTable, l.fromColumn);
    best.set(id, [...(best.get(id) ?? []), l]);
  }
  const out: FoundLink[] = [];
  for (const list of best.values()) {
    list.sort((a, b) => b.score - a.score || b.matchRate - a.matchRate);
    const [top, second] = list;
    if (second && top.name === second.name && top.score - second.score < 0.05) {
      top.confidence = 'low';
      top.reasons.push(`its values are also found in ${name(second.toTable)}.${second.toColumn}`);
    }
    out.push(top);
  }
  // A link and its reverse (two unique columns sharing values): keep one direction.
  const seen = new Set<string>();
  const order = { high: 0, medium: 1, low: 2 };
  return out
    .sort((a, b) => order[a.confidence] - order[b.confidence] || b.score - a.score)
    .filter((l) => {
      const id = [byKey(l.fromTable, l.fromColumn), byKey(l.toTable, l.toColumn)].sort().join('|');
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
}

/** The columns of a table that the engine measures. */
export function measurable(columns: ColumnDef[]): ColumnDef[] {
  return columns.filter((c) => {
    const t = effectiveType(c);
    return t === 'integer' || t === 'string';
  });
}
