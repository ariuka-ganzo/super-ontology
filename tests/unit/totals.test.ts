import { describe, expect, it } from 'vitest';
import { buildOption, LIGHT } from '../../src/renderer/src/chart/options';
import { vizSpecSchema } from '@shared/schema';
import { alignTotal, canShowTotal, totalSpec } from '@shared/totals';
import type { OutputColumn, QueryResult, ShelfItem, VizSpec } from '@shared/types';

const dim = (id: string, column: string): ShelfItem => ({ id, field: { kind: 'column', table: 't', column }, role: 'dimension' });
const sum = (id: string, column: string): ShelfItem => ({ id, field: { kind: 'column', table: 't', column }, role: 'measure', agg: 'SUM' });
const col = (key: string, role: 'dimension' | 'measure'): OutputColumn => ({
  key,
  alias: key,
  role,
  type: role === 'measure' ? 'number' : 'string',
  label: key
});

const spec = (extra: Partial<VizSpec> = {}): VizSpec => ({
  chartType: 'bar',
  columns: [dim('g', 'gender')],
  rows: [sum('s', 'salary')],
  tooltip: [],
  filters: [],
  showTotal: true,
  ...extra
});

describe('grand totals', () => {
  it('builds the total view without the dimensions that split the bars', () => {
    const t = totalSpec(spec({ color: dim('d', 'dept'), sort: { itemId: 's', dir: 'desc' } }), 'stackedBar');
    expect(t?.columns).toEqual([]);
    expect(t?.rows.map((i) => i.id)).toEqual(['s']);
    expect(t?.color?.id).toBe('d'); // bars keep the split by Color
    expect(t?.sort).toBeUndefined();
    expect(totalSpec(spec({ color: dim('d', 'dept') }), 'table')?.color).toBeUndefined(); // a table totals everything
    expect(totalSpec(spec({ showTotal: undefined }), 'bar')).toBeNull();
    expect(totalSpec(spec(), 'line')).toBeNull();
    expect(canShowTotal(spec({ columns: [] }), 'bar')).toBe(false); // nothing to add up over
    expect(vizSpecSchema.parse(spec()).showTotal).toBe(true);
  });

  it('lays the total rows out like the view', () => {
    expect(alignTotal([col('g', 'dimension'), col('s', 'measure')], [col('s', 'measure')], [[800]])).toEqual([[null, 800]]);
  });

  it('draws a Total bar after the others, which clicks leave alone', () => {
    const result: QueryResult = {
      columns: [col('g', 'dimension'), col('s', 'measure')],
      rows: [
        ['female', 412],
        ['male', 388]
      ],
      total: [[null, 800]],
      truncated: false,
      limit: 10000,
      warnings: [],
      elapsedMs: 1
    };
    const o = buildOption({ type: 'bar', spec: spec(), result, theme: LIGHT }) as {
      xAxis: { data: string[] };
      series: { data: { value: number; ri: number }[] }[];
    };
    expect(o.xAxis.data).toEqual(['female', 'male', 'Total']);
    expect(o.series[0].data[2]).toMatchObject({ value: 800, ri: -1 });
    // Stacked by a dimension on Color: one total per colour, on the same Total bar.
    const stacked: QueryResult = {
      ...result,
      columns: [col('g', 'dimension'), col('s', 'measure'), col('d', 'dimension')],
      rows: [
        ['female', 200, 'Sales'],
        ['female', 212, 'Ops'],
        ['male', 388, 'Sales']
      ],
      total: [
        [null, 588, 'Sales'],
        [null, 212, 'Ops']
      ]
    };
    const s = buildOption({ type: 'stackedBar', spec: spec({ color: dim('d', 'dept') }), result: stacked, theme: LIGHT }) as {
      xAxis: { data: string[] };
      series: { name: string; data: ({ value: number } | null)[] }[];
    };
    expect(s.xAxis.data.at(-1)).toBe('Total');
    expect(Object.fromEntries(s.series.map((x) => [x.name, x.data[2]?.value]))).toEqual({ Sales: 588, Ops: 212 });
    // Without a total in the result, no Total bar.
    const plain = buildOption({ type: 'bar', spec: spec(), result: { ...result, total: undefined }, theme: LIGHT }) as { xAxis: { data: string[] } };
    expect(plain.xAxis.data).toEqual(['female', 'male']);
  });
});
