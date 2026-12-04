// The rows behind a node: its records, like opening an object in an ontology. The columns come from the
// table the node's field belongs to (or the measure's table, for a calculated field), with the measure
// last, largest first.
import type { DateLevel, Exploration, FilterDef, Model, ShelfItem, ValueRef, VizSpec } from '../types';

export const RECORD_COLUMNS = 8;
export const RECORD_ROWS = 25;

/** The query for the records of a value, within an optional date range of the exploration's timeline. */
export function recordsQuery(e: Exploration, ref: ValueRef, model: Model, range?: { level: DateLevel; min: string; max: string }): VizSpec | null {
  const tableId = ref.field.kind === 'column' ? ref.field.table : e.measure.field.kind === 'column' ? e.measure.field.table : model.tables[0]?.id;
  const table = model.tables.find((t) => t.id === tableId);
  if (!table) return null;
  const measureCol = e.measure.field.kind === 'column' && e.measure.field.table === table.id ? e.measure.field.column : null;
  const columns: ShelfItem[] = table.columns
    .filter((c) => c.name !== measureCol)
    .slice(0, RECORD_COLUMNS)
    .map((c, i) => {
      const type = c.override ?? c.type;
      const item: ShelfItem = { id: `r${i}`, field: { kind: 'column', table: table.id, column: c.name }, role: 'dimension' };
      return type === 'date' || type === 'datetime' ? { ...item, dateLevel: 'day' } : item;
    });
  const filters: FilterDef[] = [{ id: 'rec', kind: 'values', field: ref.field, values: [ref.value] }];
  if (range && e.time) filters.push({ id: 'win', kind: 'range', field: e.time, dateLevel: range.level, min: range.min, max: range.max });
  return {
    chartType: 'table',
    columns,
    rows: [{ id: 'm', field: e.measure.field, role: 'measure', agg: e.measure.agg }],
    tooltip: [],
    filters,
    sort: { itemId: 'm', dir: 'desc' }
  };
}
