// Turns the names Claude uses (tables, columns, worksheets) into the project's ids and views.
// Pure: no window, store or engine, so it can be tested on its own.
import { defaultAgg } from '../compiler/compile';
import { calcInfo, effectiveType, fieldLabel } from '../formula/check';
import type { FieldRef, FilterDef, Project, ShelfItem, TableDef, TileLayout, VizSpec } from '../types';
import type { z } from 'zod';
import type { fieldArg, filterArg, shelfArg, TOOL_ARGS } from './tools';

type FieldArg = z.output<typeof fieldArg>;
type ShelfArg = z.output<typeof shelfArg>;
type FilterArg = z.output<typeof filterArg>;
export type NewId = (prefix: string) => string;

/** A mistake in the arguments, explained so the caller can fix it. */
export class ArgError extends Error {}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

function list(names: string[]): string {
  return names.length ? names.map((n) => `"${n}"`).join(', ') : 'none';
}

export function findTable(p: Project, name: string): TableDef {
  const t = p.model.tables.find((x) => x.id === name) ?? p.model.tables.find((x) => same(x.name, name));
  if (!t) throw new ArgError(`No table named "${name}". Tables: ${list(p.model.tables.map((x) => x.name))}.`);
  return t;
}

/** Finds a column (in the named table, or the only table that has it) or a saved calculation. */
export function resolveField(p: Project, f: FieldArg): FieldRef {
  if (f.table) {
    const t = findTable(p, f.table);
    const c = t.columns.find((x) => x.name === f.column) ?? t.columns.find((x) => same(x.name, f.column));
    if (c) return { kind: 'column', table: t.id, column: c.name };
    const calc = p.model.calcs.find((x) => same(x.name, f.column));
    if (calc) return { kind: 'calc', id: calc.id };
    throw new ArgError(`Table "${t.name}" has no column "${f.column}". Its columns: ${list(t.columns.map((c) => c.name))}.`);
  }
  const calc = p.model.calcs.find((x) => same(x.name, f.column));
  if (calc) return { kind: 'calc', id: calc.id };
  const hits = p.model.tables.flatMap((t) =>
    t.columns
      .filter((c) => c.name === f.column || same(c.name, f.column))
      .map((c) => ({ kind: 'column' as const, table: t.id, column: c.name, tableName: t.name }))
  );
  if (hits.length === 1) return { kind: 'column', table: hits[0].table, column: hits[0].column };
  if (hits.length > 1) throw new ArgError(`Several tables have a column "${f.column}": ${list(hits.map((h) => h.tableName))}. Say which with "table".`);
  throw new ArgError(`No column or calculation named "${f.column}". Call get_project to see the columns of each table.`);
}

type Kind = { measureLike: boolean; temporal: boolean; aggregateCalc: boolean; vtype: string };

function kindOf(p: Project, ref: FieldRef): Kind {
  if (ref.kind === 'calc') {
    const info = calcInfo(p.model, ref.id);
    const aggregateCalc = info.level === 'agg' || info.level === 'tcalc' || info.level === 'lod';
    const vtype = info.vtype ?? 'number';
    return {
      aggregateCalc,
      measureLike: !info.ok || aggregateCalc || (info.level !== 'const' && vtype === 'number'),
      temporal: vtype === 'date' || vtype === 'datetime',
      vtype
    };
  }
  const t = p.model.tables.find((x) => x.id === ref.table);
  const c = t?.columns.find((x) => x.name === ref.column);
  const dt = c ? effectiveType(c) : 'string';
  const numeric = dt === 'integer' || dt === 'number';
  return {
    aggregateCalc: false,
    // Numbers add up, except ids and codes.
    measureLike: numeric && !/(^|_|\s)(id|key|code)$/i.test(ref.column),
    temporal: dt === 'date' || dt === 'datetime',
    vtype: dt === 'integer' ? 'number' : dt
  };
}

/** A shelf item for a field, with the role, aggregation and date level the app would pick. */
export function shelfItem(p: Project, a: ShelfArg, newId: NewId, defaultRole?: 'dimension' | 'measure'): ShelfItem {
  const ref = resolveField(p, a);
  const k = kindOf(p, ref);
  const role = k.aggregateCalc || a.agg ? 'measure' : (a.as ?? defaultRole ?? (k.measureLike ? 'measure' : 'dimension'));
  const item: ShelfItem = { id: newId('i'), field: ref, role };
  if (role === 'measure' && !k.aggregateCalc) item.agg = a.agg ?? defaultAgg(k.vtype as Parameters<typeof defaultAgg>[0]);
  if (role === 'dimension' && k.temporal) item.dateLevel = a.dateLevel ?? 'month';
  return item;
}

export function filterDef(p: Project, a: FilterArg, newId: NewId): FilterDef {
  const field = resolveField(p, a);
  if (a.values) return { id: newId('f'), kind: 'values', field, values: a.values, ...(a.exclude ? { exclude: true } : {}) };
  if (a.min !== undefined || a.max !== undefined)
    return { id: newId('f'), kind: 'range', field, ...(a.min !== undefined ? { min: a.min } : {}), ...(a.max !== undefined ? { max: a.max } : {}) };
  throw new ArgError(`The filter on "${a.column}" needs values, or min and/or max.`);
}

function sortFor(p: Project, spec: VizSpec, sort: { column: string; direction: 'asc' | 'desc' } | undefined): VizSpec['sort'] {
  if (!sort) return undefined;
  const items = [...spec.columns, ...spec.rows, ...(spec.color ? [spec.color] : [])];
  const hit = items.find((i) => same(fieldLabel(i.field, p.model), sort.column) || (i.field.kind === 'column' && same(i.field.column, sort.column)));
  if (!hit) throw new ArgError(`Can only sort by a field on the chart; "${sort.column}" is not one.`);
  return { itemId: hit.id, dir: sort.direction };
}

export function chartSpec(p: Project, a: z.output<typeof TOOL_ARGS.create_chart>, newId: NewId): VizSpec {
  const spec: VizSpec = {
    chartType: a.chartType,
    columns: a.columns.map((f) => shelfItem(p, f, newId)),
    rows: a.rows.map((f) => shelfItem(p, f, newId)),
    tooltip: a.tooltip.map((f) => shelfItem(p, f, newId)),
    filters: a.filters.map((f) => filterDef(p, f, newId))
  };
  if (a.color) spec.color = shelfItem(p, a.color, newId);
  if (a.size) spec.size = shelfItem(p, a.size, newId, 'measure');
  if (a.label) spec.label = shelfItem(p, a.label, newId);
  if (a.showTotal) spec.showTotal = true;
  const sort = sortFor(p, spec, a.sort);
  if (sort) spec.sort = sort;
  if (!spec.columns.length && !spec.rows.length) throw new ArgError('A chart needs at least one field on columns or rows.');
  return spec;
}

/** The view for query_data: a table of the dimensions and measures. */
export function querySpec(p: Project, a: z.output<typeof TOOL_ARGS.query_data>, newId: NewId): VizSpec {
  const spec: VizSpec = {
    chartType: 'table',
    columns: a.dimensions.map((f) => shelfItem(p, f, newId, 'dimension')),
    rows: a.measures.map((f) => shelfItem(p, f, newId, 'measure')),
    tooltip: [],
    filters: a.filters.map((f) => filterDef(p, f, newId))
  };
  if (!spec.columns.length && !spec.rows.length) throw new ArgError('Give at least one dimension or measure.');
  const sort = sortFor(p, spec, a.sort);
  if (sort) spec.sort = sort;
  return spec;
}

/** The first place, reading left to right and top to bottom, where a tile of this size fits. */
export function freeSlot(taken: TileLayout[], w: number, h: number, cols = 12): TileLayout {
  const bottom = taken.reduce((m, t) => Math.max(m, t.y + t.h), 0);
  const overlaps = (x: number, y: number): boolean => taken.some((t) => x < t.x + t.w && t.x < x + w && y < t.y + t.h && t.y < y + h);
  for (let y = 0; y <= bottom; y++) for (let x = 0; x + w <= cols; x++) if (!overlaps(x, y)) return { x, y, w, h };
  return { x: 0, y: bottom, w, h };
}

export function findByName<T extends { id: string; name: string }>(items: T[], name: string, what: string): T {
  const hit = items.find((x) => x.id === name) ?? items.find((x) => same(x.name, name));
  if (!hit) throw new ArgError(`No ${what} named "${name}". ${what[0].toUpperCase()}${what.slice(1)}s: ${list(items.map((x) => x.name))}.`);
  return hit;
}

function specSummary(p: Project, s: VizSpec): Record<string, unknown> {
  const label = (i: ShelfItem): string => {
    const name = fieldLabel(i.field, p.model);
    if (i.role === 'measure' && i.agg) return `${i.agg}(${name})`;
    return i.dateLevel ? `${name} (${i.dateLevel})` : name;
  };
  return {
    chartType: s.chartType,
    columns: s.columns.map(label),
    rows: s.rows.map(label),
    ...(s.color ? { color: label(s.color) } : {}),
    ...(s.filters.length ? { filters: s.filters.map((f) => fieldLabel(f.field, p.model)) } : {})
  };
}

export interface ScreenState {
  view: string;
  name?: string;
  path: string | null;
  dirty: boolean;
}

/** What get_project returns: everything needed to ask good questions, without ids. */
export function projectSummary(p: Project, screen: ScreenState): Record<string, unknown> {
  const tableName = (id: string): string => p.model.tables.find((t) => t.id === id)?.name ?? id;
  return {
    name: p.name,
    file: screen.path,
    unsavedChanges: screen.dirty,
    onScreen: screen.name ? `${screen.view}: ${screen.name}` : screen.view,
    tables: p.model.tables.map((t) => ({
      name: t.name,
      rows: t.rowCount,
      source: t.source.path,
      columns: t.columns.map((c) => `${c.name} (${effectiveType(c)})`)
    })),
    links: p.model.relationships.map((r) => `${tableName(r.fromTable)}.${r.fromColumn} -> ${tableName(r.toTable)}.${r.toColumn} (${r.cardinality})`),
    calculations: p.model.calcs.map((c) => ({ name: c.name, formula: c.formula })),
    worksheets: p.worksheets.map((w) => ({ name: w.name, ...specSummary(p, w.spec) })),
    dashboards: p.dashboards.map((d) => ({
      name: d.name,
      pages: d.pages.map((pg) => ({
        name: pg.name,
        tiles: pg.tiles.map((t) => (t.kind === 'worksheet' ? (p.worksheets.find((w) => w.id === t.worksheetId)?.name ?? 'worksheet') : t.kind))
      }))
    })),
    stories: (p.stories ?? []).map((s) => ({ name: s.name, slides: s.slides.length })),
    explorations: (p.explorations ?? []).map((e) => e.name)
  };
}

export function uniqueName(name: string, taken: string[]): string {
  if (!taken.some((t) => same(t, name))) return name;
  for (let i = 2; ; i++) if (!taken.some((t) => same(t, `${name} ${i}`))) return `${name} ${i}`;
}
