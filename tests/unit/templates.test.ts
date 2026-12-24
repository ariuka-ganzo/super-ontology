import { describe, expect, it } from 'vitest';
import { buildOption, LIGHT } from '../../src/renderer/src/chart/options';
import { niceCeil } from '../../src/renderer/src/chart/templates';
import { CHART_INFO, chartFits, recommendCharts, type ViewShape } from '@shared/recommend/recommend';
import { CHART_TYPES, type ChartType, type DataType, type OutputColumn, type QueryResult, type Scalar, type ShelfItem, type VizSpec } from '@shared/types';

// A view described by its columns: d = dimension, m = measure.
interface Col {
  id: string;
  role: 'dimension' | 'measure';
  type: DataType;
  shelf: 'columns' | 'rows' | 'color';
}

function view(cols: Col[], rows: Scalar[][]): { spec: VizSpec; result: QueryResult } {
  const item = (c: Col): ShelfItem =>
    ({ id: c.id, role: c.role, field: { kind: 'column', table: 't', column: c.id }, agg: c.role === 'measure' ? 'sum' : undefined }) as ShelfItem;
  const spec: VizSpec = {
    chartType: 'auto',
    columns: cols.filter((c) => c.shelf === 'columns').map(item),
    rows: cols.filter((c) => c.shelf === 'rows').map(item),
    color: cols.filter((c) => c.shelf === 'color').map(item)[0],
    tooltip: [],
    filters: []
  };
  const columns: OutputColumn[] = cols.map((c) => ({ key: c.id, alias: c.id, role: c.role, type: c.type, label: c.id }));
  return { spec, result: { columns, rows, truncated: false, limit: 10000, warnings: [], elapsedMs: 1 } as QueryResult };
}

const month: Col = { id: 'month', role: 'dimension', type: 'date', shelf: 'columns' };
const region: Col = { id: 'region', role: 'dimension', type: 'string', shelf: 'color' };
const sales: Col = { id: 'sales', role: 'measure', type: 'number', shelf: 'rows' };

const byMonthRegion = view(
  [month, region, sales],
  [
    ['2026-01-01', 'North', 10],
    ['2026-01-01', 'South', 30],
    ['2026-02-01', 'North', 40],
    ['2026-02-01', 'South', 20],
    ['2026-03-01', 'South', 50]
  ]
);
const category: Col = { id: 'stage', role: 'dimension', type: 'string', shelf: 'columns' };
const byStage = view(
  [category, sales],
  [
    ['Applied', 100],
    ['Interviewed', 40],
    ['Offered', -10],
    ['Hired', 8]
  ]
);

type Opt = Record<string, unknown> & { series?: Record<string, unknown>[] };
const build = (type: ChartType, v: { spec: VizSpec; result: QueryResult }): Opt =>
  buildOption({ type, spec: v.spec, result: v.result, theme: LIGHT }) as unknown as Opt;

describe('template charts', () => {
  it('every chart type has a gallery entry, and templates are marked', () => {
    for (const t of CHART_TYPES) expect(CHART_INFO[t]?.label).toBeTruthy();
    expect(CHART_TYPES.filter((t) => CHART_INFO[t].template)).toHaveLength(15);
  });

  it('100% stacked bars turn values into shares of each bar', () => {
    const o = build('percentBar', byMonthRegion);
    const shares = (o.series ?? []).map((s) => (s.data as ({ value: number } | null)[]).map((d) => d?.value ?? 0));
    // January: North 10 of 40, South 30 of 40.
    expect(shares.map((s) => s[0])).toEqual([25, 75]);
    expect(shares.map((s) => s[2])).toEqual([0, 100]);
  });

  it('a waterfall stacks an invisible base under each step and ends with the total', () => {
    const o = build('waterfall', byStage);
    const [base, up, down, total] = o.series as { data: unknown[] }[];
    expect(base.data).toEqual([0, 100, 130, 130, 0]);
    expect((up.data[1] as { value: number }).value).toBe(40);
    expect((down.data[2] as { value: number }).value).toBe(10);
    expect((total.data[4] as { value: number }).value).toBe(138);
  });

  it('a bump chart ranks each category at every time', () => {
    const o = build('bump', byMonthRegion);
    const ranks = Object.fromEntries((o.series ?? []).map((s) => [s.name, (s.data as ({ value: number } | null)[]).map((d) => d?.value ?? null)]));
    expect(ranks).toEqual({ South: [1, 2, 1], North: [2, 1, null] });
  });

  it('a bar chart race has one frame per time, carrying values forward', () => {
    const o = build('race', byMonthRegion) as unknown as {
      baseOption: { timeline: { data: string[] } };
      options: { series: { data: { value: number }[] }[] }[];
    };
    expect(o.baseOption.timeline.data).toHaveLength(3);
    // In March North has no value and keeps February's 40.
    expect(o.options[2].series[0].data.map((d) => d.value)).toEqual([50, 40]);
  });

  it('a streamgraph centres its layers on a hidden base', () => {
    const o = build('stream', byMonthRegion);
    const base = (o.series ?? [])[0];
    expect(base.data).toEqual([-20, -30, -25]);
  });

  it('a sankey links each dimension to the next, keeping equal values at two levels apart', () => {
    const v = view(
      [{ id: 'from', role: 'dimension', type: 'string', shelf: 'columns' }, { id: 'to', role: 'dimension', type: 'string', shelf: 'columns' }, sales],
      [
        ['A', 'B', 5],
        ['A', 'A', 3],
        ['B', 'B', 2]
      ]
    );
    const s = (build('sankey', v).series ?? [])[0] as { data: { name: string }[]; links: { value: number }[] };
    expect(s.data).toHaveLength(4);
    expect(s.links.map((l) => l.value).sort()).toEqual([2, 3, 5]);
  });

  it('a treemap nests rows by dimension, summing parents', () => {
    const v = view(
      [{ id: 'region', role: 'dimension', type: 'string', shelf: 'columns' }, { id: 'store', role: 'dimension', type: 'string', shelf: 'columns' }, sales],
      [
        ['North', 'N1', 5],
        ['North', 'N2', 7],
        ['South', 'S1', 4]
      ]
    );
    const tree = ((build('treemap', v).series ?? [])[0] as { data: { name: string; value: number; children: unknown[] }[] }).data;
    expect(tree.map((n) => [n.name, n.value, n.children.length])).toEqual([
      ['North', 12, 2],
      ['South', 4, 1]
    ]);
    expect(((build('sunburst', v).series ?? [])[0] as { type: string }).type).toBe('sunburst');
  });

  it('draws the other templates', () => {
    const two = view(
      [category, sales, { id: 'margin', role: 'measure', type: 'number', shelf: 'rows' }],
      [
        ['A', 10, 0.2],
        ['B', 20, 0.3]
      ]
    );
    expect((build('combo', two).series ?? []).map((s) => s.type)).toEqual(['bar', 'line']);
    expect((build('lollipop', byStage).series ?? []).map((s) => s.type)).toEqual(['bar', 'scatter']);
    expect((build('funnel', byStage).series ?? [])[0].type).toBe('funnel');
    expect((build('radialBar', byStage).series ?? [])[0].coordinateSystem).toBe('polar');
    expect((build('radar', byMonthRegion).series ?? [])[0].type).toBe('radar');
    const days = view(
      [{ id: 'day', role: 'dimension', type: 'date', shelf: 'columns' }, sales],
      [
        ['2025-12-30', 1],
        ['2026-01-02', 3]
      ]
    );
    expect((build('calendar', days).calendar as unknown[]).length).toBe(2);
    const kpi = view([sales, { id: 'target', role: 'measure', type: 'number', shelf: 'rows' }], [[75, 100]]);
    const g = (build('gauge', kpi).series ?? [])[0] as { max: number };
    expect(g.max).toBe(100);
  });

  it('picks round gauge ends', () => {
    expect([niceCeil(0), niceCeil(7), niceCeil(87), niceCeil(1234)]).toEqual([1, 8, 100, 1500]);
  });

  it('knows which fields each template needs, and keeps automatic charts as they were', () => {
    const timeAndCat: ViewShape = { dims: [{ temporal: true }, { temporal: false }], measures: 1 };
    const twoCats: ViewShape = { dims: [{ temporal: false }, { temporal: false }], measures: 1 };
    expect(chartFits('race', timeAndCat)).toBe(true);
    expect(chartFits('race', twoCats)).toBe(false);
    expect(chartFits('calendar', { dims: [{ temporal: true }], measures: 1 })).toBe(true);
    expect(chartFits('gauge', { dims: [], measures: 2 })).toBe(true);
    expect(recommendCharts(timeAndCat)[0].type).toBe('line');
    expect(recommendCharts(twoCats)[0].type).toBe('heatmap');
  });
});
