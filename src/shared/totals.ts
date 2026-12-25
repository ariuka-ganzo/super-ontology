import type { ChartType, OutputColumn, Scalar, ShelfItem, VizSpec } from './types';

/** Chart types that can show a grand total: an extra "Total" bar, or a total row under a table. */
export const TOTAL_CHARTS: ReadonlySet<ChartType> = new Set<ChartType>(['bar', 'stackedBar', 'percentBar', 'table']);

/** The label of the total bar and row. */
export const TOTAL_LABEL = 'Total';

/** Whether a view of this type and these fields can show a total. */
export function canShowTotal(spec: VizSpec, type: ChartType): boolean {
  return TOTAL_CHARTS.has(type) && totalShape(spec, type) !== null;
}

function totalShape(spec: VizSpec, type: ChartType): { keepColor: boolean } | null {
  const items = [...spec.columns, ...spec.rows, spec.color, spec.size, spec.label, ...spec.tooltip].filter((i): i is ShelfItem => !!i);
  if (!items.some((i) => i.role === 'measure')) return null;
  // Bars keep a dimension on Color, so the total bar is split the same way; a table totals everything.
  const keepColor = type !== 'table' && spec.color?.role === 'dimension';
  const dropped = items.filter((i) => i.role === 'dimension' && !(keepColor && i === spec.color));
  return dropped.length ? { keepColor } : null;
}

/**
 * The view that works out a view's grand total: the same measures and filters without the
 * dimensions that split it into bars or rows. Running it as its own query keeps averages, distinct
 * counts and medians right, where adding up the shown rows would not.
 *
 * Filters on measures are left out: they choose which bars or rows show, and applied to the total
 * itself they would hide it. Null when the view shows no total.
 */
export function totalSpec(spec: VizSpec, type: ChartType): VizSpec | null {
  if (!spec.showTotal || !TOTAL_CHARTS.has(type)) return null;
  const shape = totalShape(spec, type);
  if (!shape) return null;
  const measure = (i: ShelfItem | undefined): ShelfItem | undefined => (i?.role === 'measure' ? i : undefined);
  return {
    chartType: type,
    columns: spec.columns.filter((i) => i.role === 'measure'),
    rows: spec.rows.filter((i) => i.role === 'measure'),
    color: shape.keepColor ? spec.color : measure(spec.color),
    size: measure(spec.size),
    label: measure(spec.label),
    tooltip: spec.tooltip.filter((i) => i.role === 'measure'),
    filters: spec.filters.filter((f) => f.kind !== 'measure')
  };
}

/** Whether the total leaves out some of the view's filters (those on measures). */
export function totalSkipsFilters(spec: VizSpec): boolean {
  return spec.filters.some((f) => f.kind === 'measure');
}

/**
 * Lays the total query's rows out like the view's result: each value under the column of the same
 * shelf item, and null for the dimensions the total adds up over.
 */
export function alignTotal(viewColumns: OutputColumn[], totalColumns: OutputColumn[], rows: Scalar[][]): Scalar[][] {
  const from = viewColumns.map((c) => totalColumns.findIndex((t) => t.key === c.key));
  return rows.map((r) => from.map((i) => (i < 0 ? null : r[i])));
}
