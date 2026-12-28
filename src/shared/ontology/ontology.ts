// Explore's records view: each table is a type of record (Candidates, Job orders), each row a record,
// and the model's relationships are the links between records. A table that only joins two others
// (Applications between Candidates and Job orders) also gives a direct link through it, whose rows
// become the link's details (status, date). Text columns can link records that share a value.
//
// Everything here is pure. Queries are ordinary view queries run through a Runner, so cleaning
// steps, data source filters and the query cache all apply. See docs/EXPLORE.md.
import type { Runner } from '../explore/graph';
import { appendSources } from '../prep/prep';
import type { ColumnDef, DataType, FieldRef, FilterDef, Model, OntologySettings, Scalar, ShelfItem, SortSpec, TableDef, VizSpec } from '../types';

/** Names of columns that identify records rather than describe them. */
export const IDISH = /(^|_|\s)(id|key|code|uuid|guid)$/i;
const NAMEISH = /name|title/i;
/** Columns most likely to answer "how many of each": tried first for breakdowns. */
const CATEGORY_HINTS = [
  /status|stage|state|outcome|result/i,
  /type|kind|category|segment|source|channel/i,
  /level|department|industry|skill/i,
  /region|city|country|location/i
];
const DATE_HINT = /date|created|opened|applied|ordered|time/i;
/** A date column naming a period: a table of measurements per week reads as a series, not as records. */
const PERIOD_HINT = /week|period|month|shift|pay|day/i;
const MEASURE_HINTS = [/sales|revenue|amount|value|salary|fee|price|total|spend/i, /profit|margin|cost/i, /quantity|qty|units|days|hours|score/i];
/** Outcomes counted as success, to turn a breakdown into a rate ("14% hired"). */
const SUCCESS = /^(hired|placed|won|closed won|accepted|offer accepted|completed|filled|converted|success|successful|delivered|paid)$/i;

/** Records per link drawn on a first dive. */
export const DIVE_LIMIT = 12;
/** Records per link for "show more". */
export const MORE_LIMIT = 60;
/** Values a record can pass on to the next hop (for example the products of a large order). */
const MAX_VALUES = 1000;

export interface ObjectType {
  /** The table id. */
  id: string;
  name: string;
  /** "Candidate" for "Candidates". */
  one: string;
  key: string;
  label: string;
  /** Position, for a stable colour. */
  index: number;
  table: TableDef;
  /**
   * records: its rows are records in the graph. series: measurements over time (weekly hours), shown
   * inside the records it points at. hidden: not shown (for example a table appended to another).
   */
  show: 'records' | 'series' | 'hidden';
}

/** A table of measurements over time, read as a series inside the records it points at. */
export interface SeriesType {
  type: ObjectType;
  date: string;
  measures: string[];
  /** The record types it points at, and through which columns. */
  parents: { type: string; col: string; parentCol: string }[];
}

/**
 * A kind of link between records.
 * - direct: a model relationship, a.aCol = b.bCol.
 * - via: through a joining table: a.aCol = bridge.viaA and bridge.viaB = b.bCol.
 * - value: records of `a` that share a value of column `aCol` (then a = b and aCol = bCol).
 */
export interface LinkType {
  id: string;
  kind: 'direct' | 'via' | 'value';
  a: string;
  b: string;
  aCol: string;
  bCol: string;
  bridge?: string;
  viaA?: string;
  viaB?: string;
  /** For lists: "Candidates — Job orders, through Applications". */
  name: string;
  on: boolean;
}

export type NodeRef = { kind: 'record'; type: string; key: Scalar } | { kind: 'value'; type: string; column: string; value: Scalar };

export const nodeId = (n: NodeRef): string =>
  n.kind === 'record' ? `r|${n.type}|${JSON.stringify(n.key)}` : `v|${n.type}|${n.column}|${JSON.stringify(n.value)}`;

export const typeOf = (c: ColumnDef): DataType => c.override ?? c.type;

/** "Candidate" for "Candidates", "Company" for "Companies". */
export function singular(name: string): string {
  const n = name.trim();
  if (/ies$/i.test(n)) return `${n.slice(0, -3)}y`;
  if (/(sses|ches|shes|xes)$/i.test(n)) return n.slice(0, -2);
  if (/(ss|us|is)$/i.test(n)) return n;
  if (/s$/i.test(n)) return n.slice(0, -1);
  return n;
}

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

function guessKey(t: TableDef, model: Model): string {
  // A column other tables point at is the key.
  for (const r of model.relationships) {
    if (r.toTable === t.id && (r.cardinality === 'many-to-one' || r.cardinality === 'one-to-one') && t.columns.some((c) => c.name === r.toColumn))
      return r.toColumn;
    if (r.fromTable === t.id && r.cardinality === 'one-to-many' && t.columns.some((c) => c.name === r.fromColumn)) return r.fromColumn;
  }
  const one = norm(singular(t.name));
  const named = t.columns.find((c) => ['id', 'key', `${one}id`, `${one}key`, `${one}code`, `${one}no`].includes(norm(c.name)));
  if (named) return named.name;
  const pointing = new Set(model.relationships.filter((r) => r.fromTable === t.id).map((r) => r.fromColumn));
  return (t.columns.find((c) => IDISH.test(c.name) && !pointing.has(c.name)) ?? t.columns[0])?.name ?? '';
}

/**
 * A table that measures something per period: a date column naming a period (week_start), a number
 * that is not an id (hours_worked), and nothing pointing at it.
 */
function seriesColumns(t: TableDef, model: Model): { date: string; measures: string[] } | null {
  const pointedAt = model.relationships.some(
    (r) => (r.toTable === t.id && r.cardinality !== 'one-to-many') || (r.fromTable === t.id && r.cardinality === 'one-to-many')
  );
  const pointsOut = model.relationships.some(
    (r) => (r.fromTable === t.id && r.cardinality === 'many-to-one') || (r.toTable === t.id && r.cardinality === 'one-to-many')
  );
  const date = t.columns.find((c) => (typeOf(c) === 'date' || typeOf(c) === 'datetime') && PERIOD_HINT.test(c.name));
  const measures = t.columns.filter((c) => (typeOf(c) === 'number' || typeOf(c) === 'integer') && !IDISH.test(c.name)).map((c) => c.name);
  return !pointedAt && pointsOut && date && measures.length ? { date: date.name, measures: measures.slice(0, 3) } : null;
}

function guessLabel(t: TableDef, key: string): string {
  const one = norm(singular(t.name));
  const names = t.columns.filter((c) => c.name !== key && typeOf(c) === 'string' && NAMEISH.test(c.name));
  return (names.find((c) => norm(c.name).includes(one)) ?? names[0])?.name ?? key;
}

/** The model read as types of records and links between them, with the settings applied. */
export class Ontology {
  readonly types: ObjectType[];
  readonly links: LinkType[];
  /** Text columns that could link records sharing a value, per table. */
  readonly valueColumns: Map<string, string[]>;
  readonly series: SeriesType[];
  private readonly byId: Map<string, ObjectType>;

  constructor(
    readonly model: Model,
    readonly settings: OntologySettings = {}
  ) {
    const appended = new Set(model.tables.flatMap((t) => appendSources(t.steps)));
    this.types = model.tables.map((t, index) => {
      const s = settings.types?.[t.id];
      const key = s?.key && t.columns.some((c) => c.name === s.key) ? s.key : guessKey(t, model);
      const label = s?.label && t.columns.some((c) => c.name === s.label) ? s.label : guessLabel(t, key);
      const canSeries = !!seriesColumns(t, model);
      const guess = canSeries && label === key ? 'series' : appended.has(t.id) ? 'hidden' : 'records';
      const show = s?.show === 'series' && !canSeries ? 'records' : (s?.show ?? guess);
      return { id: t.id, name: t.name, one: singular(t.name), key, label, index, table: t, show };
    });
    this.byId = new Map(this.types.map((t) => [t.id, t]));
    this.valueColumns = new Map(
      this.types.map((t) => [
        t.id,
        t.table.columns.filter((c) => typeOf(c) === 'string' && c.name !== t.key && c.name !== t.label && !IDISH.test(c.name)).map((c) => c.name)
      ])
    );
    this.links = this.findLinks();
    this.series = this.types.flatMap((t): SeriesType[] => {
      const cols = t.show === 'series' ? seriesColumns(t.table, model) : null;
      if (!cols) return [];
      const parents = model.relationships.flatMap((r) =>
        r.fromTable === t.id && r.cardinality === 'many-to-one' && this.byId.get(r.toTable)?.show === 'records'
          ? [{ type: r.toTable, col: r.fromColumn, parentCol: r.toColumn }]
          : r.toTable === t.id && r.cardinality === 'one-to-many' && this.byId.get(r.fromTable)?.show === 'records'
            ? [{ type: r.fromTable, col: r.toColumn, parentCol: r.fromColumn }]
            : []
      );
      return parents.length ? [{ type: t, ...cols, parents }] : [];
    });
  }

  /** The types whose rows are records in the graph. */
  get recordTypes(): ObjectType[] {
    return this.types.filter((t) => t.show === 'records');
  }

  type(id: string): ObjectType | undefined {
    return this.byId.get(id);
  }

  filters(tableId: string): FilterDef[] {
    return this.settings.filters?.[tableId] ?? [];
  }

  /** Links followed from records of a type. */
  linksOf(typeId: string): LinkType[] {
    return this.links.filter((l) => l.on && (l.a === typeId || l.b === typeId));
  }

  private findLinks(): LinkType[] {
    const { model, settings } = this;
    // Only tables shown as records take part in links; series appear inside the records they point at.
    const shown = (id: string): boolean => this.byId.get(id)?.show === 'records';
    const rels = model.relationships.filter((r) => shown(r.fromTable) && shown(r.toTable));
    // Joining tables: on the many side of two or more relationships, pointed at by none, and with no
    // name of their own. Their rows read better as details of a direct link than as records.
    const manySide = (tableId: string): { rel: (typeof rels)[number]; own: string; other: string; otherCol: string }[] =>
      rels.flatMap((r) =>
        r.fromTable === tableId && r.cardinality === 'many-to-one'
          ? [{ rel: r, own: r.fromColumn, other: r.toTable, otherCol: r.toColumn }]
          : r.toTable === tableId && r.cardinality === 'one-to-many'
            ? [{ rel: r, own: r.toColumn, other: r.fromTable, otherCol: r.fromColumn }]
            : []
      );
    const bridges = new Set<string>();
    const out: LinkType[] = [];
    for (const t of this.recordTypes) {
      const sides = manySide(t.id).filter((s) => s.other !== t.id);
      const pointedAt = rels.some((r) => (r.toTable === t.id && r.cardinality !== 'one-to-many') || (r.fromTable === t.id && r.cardinality === 'one-to-many'));
      if (sides.length < 2 || pointedAt || t.label !== t.key) continue;
      bridges.add(t.id);
      for (let i = 0; i < sides.length; i++)
        for (let j = i + 1; j < sides.length; j++) {
          const [x, y] = [sides[i], sides[j]];
          const id = `via:${t.id}:${x.rel.id}:${y.rel.id}`;
          out.push({
            id,
            kind: 'via',
            a: x.other,
            b: y.other,
            aCol: x.otherCol,
            bCol: y.otherCol,
            bridge: t.id,
            viaA: x.own,
            viaB: y.own,
            name: `${this.byId.get(x.other)?.name} — ${this.byId.get(y.other)?.name}, through ${t.name}`,
            on: settings.links?.[id] ?? true
          });
        }
    }
    const names = new Map<string, number>();
    for (const r of rels) {
      const base = `${this.byId.get(r.fromTable)?.name} — ${this.byId.get(r.toTable)?.name}`;
      names.set(base, (names.get(base) ?? 0) + 1);
    }
    for (const r of rels) {
      const id = `rel:${r.id}`;
      const base = `${this.byId.get(r.fromTable)?.name} — ${this.byId.get(r.toTable)?.name}`;
      out.push({
        id,
        kind: 'direct',
        a: r.fromTable,
        b: r.toTable,
        aCol: r.fromColumn,
        bCol: r.toColumn,
        name: (names.get(base) ?? 0) > 1 ? `${base} by ${r.fromColumn}` : base,
        on: settings.links?.[id] ?? !(bridges.has(r.fromTable) || bridges.has(r.toTable))
      });
    }
    for (const t of this.recordTypes)
      for (const c of this.valueColumns.get(t.id) ?? []) {
        const id = `val:${t.id}.${c}`;
        out.push({
          id,
          kind: 'value',
          a: t.id,
          b: t.id,
          aCol: c,
          bCol: c,
          name: `${t.name} with the same ${c}`,
          on: settings.valueLinks?.includes(`${t.id}.${c}`) ?? false
        });
      }
    return out;
  }

  /** The tables a link reaches from a type. Self-links (a = b) are followed both ways. */
  sides(link: LinkType, typeId: string): Side[] {
    const out: Side[] = [];
    if (link.kind === 'value') return out;
    if (link.a === typeId)
      out.push(
        link.kind === 'via'
          ? { fromCol: link.aCol, other: link.b, toCol: link.bCol, viaFrom: link.viaA, viaTo: link.viaB }
          : { fromCol: link.aCol, other: link.b, toCol: link.bCol }
      );
    if (link.b === typeId)
      out.push(
        link.kind === 'via'
          ? { fromCol: link.bCol, other: link.a, toCol: link.aCol, viaFrom: link.viaB, viaTo: link.viaA }
          : { fromCol: link.bCol, other: link.a, toCol: link.aCol }
      );
    return out;
  }

  /** How the other end reads from a type: "Job orders", "Applications". */
  title(link: LinkType, typeId: string): string {
    if (link.kind === 'value') return `Same ${link.aCol}`;
    const other = link.a === typeId ? link.b : link.a;
    return this.byId.get(other)?.name ?? other;
  }

  /** Whether one record can have many records at the other end, so counts and rankings mean something. */
  toMany(link: LinkType, typeId: string): boolean {
    const t = this.byId.get(typeId);
    return this.sides(link, typeId).some((s) => {
      if (s.fromCol !== t?.key) return false;
      return link.kind === 'via' || s.toCol !== this.byId.get(s.other)?.key;
    });
  }
}

/** One direction of a link, seen from a record. */
export interface Side {
  fromCol: string;
  other: string;
  toCol: string;
  /** Through a joining table: its columns pointing at this record and at the other end. */
  viaFrom?: string;
  viaTo?: string;
}

// ------------------------------------------------------------------ query helpers

export const col = (table: string, column: string): FieldRef => ({ kind: 'column', table, column });
export const dimItem = (id: string, table: string, column: string): ShelfItem => ({ id, field: col(table, column), role: 'dimension' });
export const countItem = (table: string, column: string, agg: 'COUNT' | 'COUNTD'): ShelfItem => ({ id: 'n', field: col(table, column), role: 'measure', agg });
export const isIn = (id: string, table: string, column: string, values: Scalar[]): FilterDef => ({ id, kind: 'values', field: col(table, column), values });
export const spec = (columns: ShelfItem[], rows: ShelfItem[], filters: FilterDef[], sort?: SortSpec): VizSpec => ({
  chartType: 'table',
  columns,
  rows,
  tooltip: [],
  filters,
  ...(sort ? { sort } : {})
});
export const present = (vals: Scalar[]): Scalar[] => [...new Set(vals.filter((v) => v !== null && v !== undefined))].slice(0, MAX_VALUES);

export async function count(run: Runner, table: string, column: string, filters: FilterDef[], agg: 'COUNT' | 'COUNTD' = 'COUNTD'): Promise<number> {
  const r = await run({ ...spec([], [countItem(table, column, agg)], filters), chartType: 'kpi' }, 1);
  return Number(r.rows[0]?.[0] ?? 0);
}

export interface RecordItem {
  key: Scalar;
  label: string;
}

export const labelOf = (v: Scalar): string => (v === null || v === undefined || v === '' ? '(blank)' : String(v));

/**
 * Every column's value of each record of a type, as [column, value], so a search can find a record
 * by any of them (its unit, its store, its job title), not only its name or identifier.
 */
export async function recordFields(o: Ontology, run: Runner, typeId: string, limit: number): Promise<Map<string, [string, Scalar][]>> {
  const t = o.type(typeId);
  const out = new Map<string, [string, Scalar][]>();
  if (!t) return out;
  const table = o.model.tables.find((x) => x.id === t.id);
  const cols = (table?.columns ?? []).map((c) => c.name).filter((c) => c !== t.key);
  if (!cols.length) return out;
  const r = await run(
    spec([dimItem('k', t.id, t.key), ...cols.map((c, i) => dimItem(`c${i}`, t.id, c))], [countItem(t.id, t.key, 'COUNT')], o.filters(t.id)),
    limit
  );
  for (const row of r.rows) {
    if (row[0] === null || row[0] === undefined) continue;
    const id = JSON.stringify(row[0]);
    const list = out.get(id) ?? [];
    cols.forEach((c, i) => {
      const v = row[i + 1];
      if (v === null || v === undefined || v === '') return;
      if (!list.some(([lc, lv]) => lc === c && lv === v)) list.push([c, v]);
    });
    out.set(id, list);
  }
  return out;
}

/** Records of a type, by name. With `keys`, only those. */
export async function listRecords(
  o: Ontology,
  run: Runner,
  typeId: string,
  limit: number,
  keys?: Scalar[]
): Promise<{ items: RecordItem[]; truncated: boolean }> {
  const t = o.type(typeId);
  if (!t) return { items: [], truncated: false };
  const cols = [dimItem('k', t.id, t.key), ...(t.label !== t.key ? [dimItem('l', t.id, t.label)] : [])];
  const filters = [...o.filters(t.id), ...(keys ? [isIn('keys', t.id, t.key, present(keys))] : [])];
  const r = await run(spec(cols, [countItem(t.id, t.key, 'COUNT')], filters, { itemId: cols[cols.length - 1].id, dir: 'asc' }), limit);
  const seen = new Set<string>();
  const items: RecordItem[] = [];
  for (const row of r.rows) {
    const k = JSON.stringify(row[0]);
    if (row[0] === null || seen.has(k)) continue;
    seen.add(k);
    items.push({ key: row[0], label: labelOf(t.label !== t.key ? row[1] : row[0]) });
  }
  return { items, truncated: r.truncated };
}

/** The distinct values of a column among a record's rows. */
export async function columnValues(o: Ontology, run: Runner, typeId: string, key: Scalar, column: string): Promise<Scalar[]> {
  const t = o.type(typeId);
  if (!t) return [];
  if (column === t.key) return [key];
  const r = await run(spec([dimItem('v', t.id, column)], [countItem(t.id, t.key, 'COUNT')], [isIn('k', t.id, t.key, [key])]), MAX_VALUES);
  return present(r.rows.map((x) => x[0]));
}

export interface RecordDetails {
  columns: string[];
  /** The record's rows. Usually one; a record identified by a non-unique column (an order's lines) has several. */
  rows: Scalar[][];
  truncated: boolean;
}

export async function recordDetails(o: Ontology, run: Runner, typeId: string, key: Scalar): Promise<RecordDetails> {
  const t = o.type(typeId);
  if (!t) return { columns: [], rows: [], truncated: false };
  const cols = t.table.columns.slice(0, 40);
  const r = await run(
    spec(
      cols.map((c, i) => dimItem(`c${i}`, t.id, c.name)),
      [],
      [isIn('k', t.id, t.key, [key])]
    ),
    50
  );
  return { columns: cols.map((c) => c.name), rows: r.rows.map((row) => row.slice(0, cols.length)), truncated: r.truncated };
}

export interface Neighbor {
  ref: NodeRef;
  label: string;
  /** Details of the link: the joining row's columns, for a link through a joining table. */
  props?: Record<string, Scalar>;
  /** Joining rows behind the link (for example two applications to the same job). */
  rows?: number;
}

/** Columns of a joining table worth showing on its links: not the ones pointing at either end. */
export function bridgeColumns(o: Ontology, bridge: string, skip: string[]): string[] {
  const t = o.type(bridge);
  if (!t) return [];
  return t.table.columns
    .filter((c) => !skip.includes(c.name) && c.name !== t.key && !IDISH.test(c.name))
    .slice(0, 6)
    .map((c) => c.name);
}

/** The records (or shared values) at the other end of a link from a node, and how many there are in all. */
export async function neighbors(o: Ontology, run: Runner, from: NodeRef, link: LinkType, limit: number): Promise<{ items: Neighbor[]; total: number }> {
  if (link.kind === 'value') {
    if (from.kind === 'record') {
      const vals = await columnValues(o, run, from.type, from.key, link.aCol);
      return {
        items: vals.slice(0, limit).map((v) => ({ ref: { kind: 'value', type: from.type, column: link.aCol, value: v }, label: labelOf(v) })),
        total: vals.length
      };
    }
    const t = o.type(from.type);
    if (!t) return { items: [], total: 0 };
    const filters = [isIn('v', t.id, from.column, [from.value]), ...o.filters(t.id)];
    const [list, total] = await Promise.all([recordsWhere(o, run, t.id, filters, limit), count(run, t.id, t.key, filters)]);
    return { items: list.map((x) => ({ ref: { kind: 'record', type: t.id, key: x.key }, label: x.label })), total };
  }
  if (from.kind !== 'record') return { items: [], total: 0 };
  const parts = await Promise.all(o.sides(link, from.type).map((s) => sideNeighbors(o, run, from, link, s, limit)));
  const seen = new Set<string>();
  const items: Neighbor[] = [];
  for (const p of parts)
    for (const n of p.items) {
      const id = nodeId(n.ref);
      if (id === nodeId(from) || seen.has(id)) continue;
      seen.add(id);
      items.push(n);
    }
  return { items: items.slice(0, limit), total: parts.reduce((s, p) => s + p.total, 0) };
}

async function recordsWhere(
  o: Ontology,
  run: Runner,
  typeId: string,
  filters: FilterDef[],
  limit: number,
  extra?: string
): Promise<(RecordItem & { extra?: Scalar })[]> {
  const t = o.type(typeId);
  if (!t) return [];
  const cols = [dimItem('k', t.id, t.key), dimItem('l', t.id, t.label), ...(extra ? [dimItem('x', t.id, extra)] : [])];
  const r = await run(spec(cols, [countItem(t.id, t.key, 'COUNT')], filters, { itemId: 'n', dir: 'desc' }), limit * (extra ? 4 : 1) + 1);
  return r.rows.filter((row) => row[0] !== null).map((row) => ({ key: row[0], label: labelOf(row[1]), ...(extra ? { extra: row[2] } : {}) }));
}

async function sideNeighbors(
  o: Ontology,
  run: Runner,
  from: Extract<NodeRef, { kind: 'record' }>,
  link: LinkType,
  s: Side,
  limit: number
): Promise<{ items: Neighbor[]; total: number }> {
  const other = o.type(s.other);
  if (!other) return { items: [], total: 0 };
  const vals = await columnValues(o, run, from.type, from.key, s.fromCol);
  if (!vals.length) return { items: [], total: 0 };
  if (link.kind === 'direct') {
    const filters = [isIn('j', other.id, s.toCol, vals), ...o.filters(other.id)];
    const [list, total] = await Promise.all([recordsWhere(o, run, other.id, filters, limit), count(run, other.id, other.key, filters)]);
    return { items: list.slice(0, limit).map((x) => ({ ref: { kind: 'record', type: other.id, key: x.key }, label: x.label })), total };
  }
  // Through a joining table: its rows for this record, then the records they point at.
  const bridge = link.bridge as string;
  const viaFrom = s.viaFrom as string;
  const viaTo = s.viaTo as string;
  const props = bridgeColumns(o, bridge, [viaFrom, viaTo]);
  const bFilters = [isIn('j', bridge, viaFrom, vals), ...o.filters(bridge)];
  const [rows, total] = await Promise.all([
    run(spec([dimItem('t', bridge, viaTo), ...props.map((p, i) => dimItem(`p${i}`, bridge, p))], [countItem(bridge, viaTo, 'COUNT')], bFilters), 2000),
    count(run, bridge, viaTo, bFilters)
  ]);
  const byTarget = new Map<string, { value: Scalar; props: Record<string, Scalar>; rows: number }>();
  for (const row of rows.rows) {
    if (row[0] === null) continue;
    const k = JSON.stringify(row[0]);
    const n = Number(row[row.length - 1] ?? 1);
    const hit = byTarget.get(k);
    if (hit) hit.rows += n;
    else byTarget.set(k, { value: row[0], props: Object.fromEntries(props.map((p, i) => [p, row[i + 1]])), rows: n });
  }
  const targets = [...byTarget.values()].slice(0, Math.max(limit * 3, limit));
  if (!targets.length) return { items: [], total };
  const extra = s.toCol !== other.key ? s.toCol : undefined;
  const list = await recordsWhere(
    o,
    run,
    other.id,
    [
      isIn(
        'j',
        other.id,
        s.toCol,
        targets.map((x) => x.value)
      ),
      ...o.filters(other.id)
    ],
    limit,
    extra
  );
  const items: Neighbor[] = list.slice(0, limit).map((x) => {
    const via = byTarget.get(JSON.stringify(extra ? x.extra : x.key));
    return { ref: { kind: 'record', type: other.id, key: x.key }, label: x.label, ...(via ? { props: via.props, rows: via.rows } : {}) };
  });
  return { items, total };
}

// ------------------------------------------------------------------ insights

export interface Breakdown {
  column: string;
  /** Largest first, at most 6. */
  items: { value: string; count: number }[];
  /** Share of the total with a successful outcome, when the column has one ("Hired"). */
  success?: { value: string; rate: number };
}

export interface Trend {
  periods: string[];
  counts: number[];
}

export interface LinkInsight {
  link: string;
  title: string;
  total: number;
  /** Per record of this type, on average, and where this record ranks (1 = most). */
  average?: number;
  rank?: number;
  of?: number;
  breakdowns: Breakdown[];
  sums: { column: string; value: number; average?: number }[];
  trend?: Trend;
}

/** The rows a link reaches from a record: the other table's rows, or the joining table's. */
function reach(o: Ontology, link: LinkType, s: Side): { table: string; join: string; countCol: string; agg: 'COUNT' | 'COUNTD' } {
  if (link.kind === 'via') return { table: link.bridge as string, join: s.viaFrom as string, countCol: s.viaTo as string, agg: 'COUNT' };
  return { table: s.other, join: s.toCol, countCol: o.type(s.other)?.key ?? s.toCol, agg: 'COUNTD' };
}

export function categoryColumns(o: Ontology, table: string, skip: string[]): string[] {
  const t = o.type(table);
  if (!t) return [];
  const cols = t.table.columns
    .filter((c) => typeOf(c) === 'string' && !skip.includes(c.name) && c.name !== t.key && c.name !== t.label && !IDISH.test(c.name))
    .map((c) => c.name);
  const rank = (c: string): number => {
    const i = CATEGORY_HINTS.findIndex((re) => re.test(c));
    return i < 0 ? CATEGORY_HINTS.length : i;
  };
  return cols.sort((a, b) => rank(a) - rank(b)).slice(0, 2);
}

function measureColumns(o: Ontology, table: string): string[] {
  const t = o.type(table);
  if (!t) return [];
  const nums = t.table.columns.filter((c) => (typeOf(c) === 'number' || typeOf(c) === 'integer') && !IDISH.test(c.name)).map((c) => c.name);
  const ranked = [...MEASURE_HINTS.flatMap((re) => nums.filter((c) => re.test(c))), ...nums];
  return [...new Set(ranked)].slice(0, 2);
}

function dateColumn(o: Ontology, table: string): string | undefined {
  const t = o.type(table);
  const dates = t?.table.columns.filter((c) => typeOf(c) === 'date' || typeOf(c) === 'datetime') ?? [];
  return (dates.find((c) => DATE_HINT.test(c.name)) ?? dates[0])?.name;
}

async function breakdown(
  run: Runner,
  table: string,
  column: string,
  countCol: string,
  agg: 'COUNT' | 'COUNTD',
  filters: FilterDef[],
  total: number
): Promise<Breakdown | null> {
  const r = await run(spec([dimItem('c', table, column)], [countItem(table, countCol, agg)], filters, { itemId: 'n', dir: 'desc' }), 13);
  const items = r.rows.map((row) => ({ value: labelOf(row[0]), count: Number(row[1] ?? 0) }));
  // One group says nothing; a different value for nearly every row (names, notes) is not a category.
  if (items.length < 2 || (r.truncated && items[0].count <= 1)) return null;
  const hit = items.find((x) => SUCCESS.test(x.value));
  const sum = items.reduce((s, x) => s + x.count, 0) || total || 1;
  return { column, items: items.slice(0, 6), ...(hit ? { success: { value: hit.value, rate: hit.count / sum } } : {}) };
}

async function trend(run: Runner, table: string, date: string, countCol: string, agg: 'COUNT' | 'COUNTD', filters: FilterDef[]): Promise<Trend | undefined> {
  const r = await run(
    spec([{ ...dimItem('d', table, date), dateLevel: 'month' }], [countItem(table, countCol, agg)], filters, { itemId: 'd', dir: 'asc' }),
    240
  );
  const rows = r.rows.filter((row) => row[0] !== null).slice(-36);
  if (rows.length < 2) return undefined;
  return { periods: rows.map((row) => String(row[0])), counts: rows.map((row) => Number(row[1] ?? 0)) };
}

/** Counts per record of a type along a link: the basis for averages, ranks and leaders. */
async function perRecord(o: Ontology, run: Runner, link: LinkType, typeId: string): Promise<{ counts: Map<string, number>; keys: Scalar[] } | null> {
  const s = o.sides(link, typeId)[0];
  if (!s || !o.toMany(link, typeId)) return null;
  const x = reach(o, link, s);
  const r = await run(spec([dimItem('j', x.table, x.join)], [countItem(x.table, x.countCol, x.agg)], o.filters(x.table), { itemId: 'n', dir: 'desc' }), 20000);
  const counts = new Map<string, number>();
  const keys: Scalar[] = [];
  for (const row of r.rows) {
    if (row[0] === null) continue;
    counts.set(JSON.stringify(row[0]), Number(row[1] ?? 0));
    keys.push(row[0]);
  }
  return { counts, keys };
}

/** What a record's links say about it: how many, compared with others, by category, and over time. */
export async function recordInsights(o: Ontology, run: Runner, typeId: string, key: Scalar): Promise<LinkInsight[]> {
  const t = o.type(typeId);
  if (!t) return [];
  const typeCount = count(run, t.id, t.key, o.filters(t.id));
  const out = await Promise.all(
    o.linksOf(typeId).map(async (link): Promise<LinkInsight | null> => {
      if (link.kind === 'value') return null;
      const s = o.sides(link, typeId)[0];
      if (!s) return null;
      const x = reach(o, link, s);
      const vals = await columnValues(o, run, typeId, key, s.fromCol);
      if (!vals.length) return { link: link.id, title: o.title(link, typeId), total: 0, breakdowns: [], sums: [] };
      const filters = [isIn('j', x.table, x.join, vals), ...o.filters(x.table)];
      const total = await count(run, x.table, x.countCol, filters, x.agg);
      const many = o.toMany(link, typeId);
      const date = dateColumn(o, x.table);
      const [breakdowns, sums, tr, per, n] = await Promise.all([
        many
          ? Promise.all(categoryColumns(o, x.table, [x.join, x.countCol]).map((c) => breakdown(run, x.table, c, x.countCol, x.agg, filters, total)))
          : Promise.resolve([]),
        many
          ? Promise.all(
              measureColumns(o, x.table).map(async (c) => {
                const m = (f: FilterDef[]): Promise<number> =>
                  run({ ...spec([], [{ id: 'n', field: col(x.table, c), role: 'measure', agg: 'SUM' }], f), chartType: 'kpi' }, 1).then((r) =>
                    Number(r.rows[0]?.[0] ?? 0)
                  );
                const [value, all] = await Promise.all([m(filters), m(o.filters(x.table))]);
                return { column: c, value, all };
              })
            )
          : Promise.resolve([]),
        many && date ? trend(run, x.table, date, x.countCol, x.agg, filters) : Promise.resolve(undefined),
        many ? perRecord(o, run, link, typeId) : Promise.resolve(null),
        typeCount
      ]);
      const insight: LinkInsight = { link: link.id, title: o.title(link, typeId), total, breakdowns: breakdowns.filter((b): b is Breakdown => !!b), sums: [] };
      insight.sums = sums.map((v) => ({ column: v.column, value: v.value, ...(n ? { average: v.all / n } : {}) }));
      if (tr) insight.trend = tr;
      if (per && n) {
        const sum = [...per.counts.values()].reduce((a, b) => a + b, 0);
        insight.average = sum / n;
        const mine = per.counts.get(JSON.stringify(key)) ?? 0;
        insight.rank = 1 + [...per.counts.values()].filter((c) => c > mine).length;
        insight.of = n;
      }
      return insight;
    })
  );
  return out.filter((x): x is LinkInsight => !!x);
}

export interface Leader {
  link: string;
  title: string;
  items: { key: Scalar; label: string; count: number }[];
  average: number;
}

export interface TypeInsight {
  count: number;
  leaders: Leader[];
  breakdowns: Breakdown[];
  trend?: Trend;
}

/** A type as a whole: how many, which records lead on each link, by category, and over time. */
export async function typeInsights(o: Ontology, run: Runner, typeId: string): Promise<TypeInsight> {
  const t = o.type(typeId);
  if (!t) return { count: 0, leaders: [], breakdowns: [] };
  const filters = o.filters(t.id);
  const total = await count(run, t.id, t.key, filters);
  const date = dateColumn(o, t.id);
  const [leaders, breakdowns, tr] = await Promise.all([
    Promise.all(
      o.linksOf(typeId).map(async (link): Promise<Leader | null> => {
        if (link.kind === 'value') return null;
        const per = await perRecord(o, run, link, typeId);
        if (!per || !per.keys.length) return null;
        // Leaders among the records that pass this type's filters.
        const { items } = await listRecords(o, run, typeId, 200, per.keys.slice(0, 200));
        const ranked = items
          .map((x) => ({ ...x, count: per.counts.get(JSON.stringify(x.key)) ?? 0 }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 5);
        const sum = [...per.counts.values()].reduce((a, b) => a + b, 0);
        return { link: link.id, title: o.title(link, typeId), items: ranked, average: total ? sum / total : 0 };
      })
    ),
    Promise.all(categoryColumns(o, t.id, []).map((c) => breakdown(run, t.id, c, t.key, 'COUNTD', filters, total))),
    date ? trend(run, t.id, date, t.key, 'COUNTD', filters) : Promise.resolve(undefined)
  ]);
  return {
    count: total,
    leaders: leaders.filter((x): x is Leader => !!x && x.items.length > 0),
    breakdowns: breakdowns.filter((b): b is Breakdown => !!b),
    ...(tr ? { trend: tr } : {})
  };
}
