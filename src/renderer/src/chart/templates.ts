// Template charts (v0.10): chart types modelled on common data-story templates, drawn with ECharts
// from the same aggregated query result as every other chart. See docs/TEMPLATES.md.
import type { EChartsOption, SeriesOption } from 'echarts';
import type { ChartType, Scalar } from '@shared/types';
import { escapeHtml, fmt, type Bound, type ChartTheme, type Layout } from './options';

export interface TemplateContext {
  type: ChartType;
  L: Layout;
  rows: Scalar[][];
  theme: ChartTheme;
  base: EChartsOption;
  axisCommon: Record<string, unknown>;
  opacity: (ri: number) => number | undefined;
  tooltipHtml: (ri: number) => string;
  compact?: boolean;
}

/** Chart types drawn here. */
export const TEMPLATE_CHARTS = new Set<ChartType>([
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
]);

/** Most categories a race, bump chart or streamgraph draws; the rest are left out (bump, race) or summed into "Other". */
export const MAX_SERIES = 12;

interface Datum {
  value: unknown;
  ri?: number;
  name?: string;
  itemStyle?: { color?: string; opacity?: number };
}

const num = (v: Scalar): number | null => (typeof v === 'number' ? v : v === null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

const isTemporal = (b: Bound): boolean => b.col.type === 'date' || b.col.type === 'datetime';

/** Raw values in ascending order, numbers numerically and text (including ISO dates) alphabetically. */
function compareRaw(a: Scalar, b: Scalar): number {
  if (a === null) return b === null ? 0 : 1;
  if (b === null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), 'en', { numeric: true });
}

/** A round number at or above x, for the end of a gauge. */
export function niceCeil(x: number): number {
  if (!(x > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(x));
  for (const s of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (s * p >= x) return s * p;
  return 10 * p;
}

function mainMeasure(L: Layout): Bound | undefined {
  return L.rowMeasures[0] ?? L.colMeasures[0] ?? L.measures.find((m) => m !== L.color && m !== L.size && m !== L.label) ?? L.measures[0];
}

/** The time dimension (the first date, else the first on Columns) and the other dimension. */
function timeAndCategory(L: Layout): { time?: Bound; cat?: Bound } {
  const time = L.dims.find(isTemporal) ?? L.colDims[0] ?? L.dims[0];
  const colorDim = L.color?.col.role === 'dimension' && L.color !== time ? L.color : undefined;
  return { time, cat: colorDim ?? L.dims.find((d) => d !== time) };
}

/** Ordered distinct labels of a dimension, by its raw values. */
function orderedLabels(rows: Scalar[][], d: Bound): string[] {
  const seen = new Map<string, Scalar>();
  for (const r of rows) {
    const l = fmt(d, r[d.index]);
    if (!seen.has(l)) seen.set(l, r[d.index]);
  }
  return [...seen.entries()].sort((a, b) => compareRaw(a[1], b[1])).map(([l]) => l);
}

/** Distinct labels in the order the query returned them (which follows the view's sort). */
function labelsInOrder(rows: Scalar[][], d: Bound): string[] {
  return [...new Set(rows.map((r) => fmt(d, r[d.index])))];
}

/** Category labels with the largest totals first, at most `n`. */
function topCategories(rows: Scalar[][], cat: Bound, m: Bound, n: number): string[] {
  const totals = new Map<string, number>();
  for (const r of rows) {
    const k = fmt(cat, r[cat.index]);
    totals.set(k, (totals.get(k) ?? 0) + Math.abs(num(r[m.index]) ?? 0));
  }
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([k]) => k);
}

export function templateOption(ctx: TemplateContext): EChartsOption | null {
  switch (ctx.type) {
    case 'combo':
      return combo(ctx);
    case 'lollipop':
      return lollipop(ctx);
    case 'waterfall':
      return waterfall(ctx);
    case 'bump':
      return bump(ctx);
    case 'stream':
      return stream(ctx);
    case 'race':
      return race(ctx);
    case 'calendar':
      return calendar(ctx);
    case 'treemap':
    case 'sunburst':
      return hierarchy(ctx);
    case 'sankey':
      return sankey(ctx);
    case 'funnel':
      return funnel(ctx);
    case 'radar':
      return radar(ctx);
    case 'radialBar':
      return radialBar(ctx);
    case 'gauge':
      return gauge(ctx);
    default:
      return null;
  }
}

function legendOf(ctx: TemplateContext, show: boolean): EChartsOption['legend'] {
  return show ? { type: 'scroll', top: 0, textStyle: { color: ctx.theme.muted } } : undefined;
}

/** A tooltip that falls back to a name and a formatted value for marks made of several rows. */
function tooltipWith(
  ctx: TemplateContext,
  fallback: (p: { name?: string; value?: unknown; data?: unknown; dataType?: string }) => string
): EChartsOption['tooltip'] {
  return {
    ...(ctx.base.tooltip as object),
    formatter: (p: unknown) => {
      const params = p as { name?: string; value?: unknown; data?: Datum; dataType?: string };
      return typeof params.data?.ri === 'number' ? ctx.tooltipHtml(params.data.ri) : fallback(params);
    }
  };
}

// ------------------------------------------------------------------ comparison

function combo(ctx: TemplateContext): EChartsOption | null {
  const { L, rows, theme, axisCommon } = ctx;
  const cat = L.colDims[0] ?? L.rowDims[0] ?? L.dims[0];
  const measures = L.measures.filter((m) => m !== L.color && m !== L.size && m !== L.label && !L.tooltip.includes(m)).slice(0, 4);
  if (!cat || measures.length < 2) return null;
  const cats = labelsInOrder(rows, cat);
  const index = new Map(cats.map((c, i) => [c, i]));
  const valueAxis = (m: Bound, i: number): Record<string, unknown> => ({
    type: 'value',
    ...axisCommon,
    name: ctx.compact ? undefined : m.col.label,
    splitLine: i === 0 ? axisCommon.splitLine : { show: false },
    axisLabel: { ...(axisCommon.axisLabel as object), formatter: (v: number) => fmt(m, v) }
  });
  const series = measures.map((m, i) => {
    const data: (Datum | null)[] = cats.map(() => null);
    rows.forEach((r, ri) => {
      data[index.get(fmt(cat, r[cat.index])) as number] = { value: r[m.index], ri, itemStyle: { opacity: ctx.opacity(ri) } };
    });
    return i === 0
      ? { type: 'bar', name: m.col.label, data, barMaxWidth: 48, color: theme.palette[0] }
      : { type: 'line', name: m.col.label, data, yAxisIndex: 1, symbolSize: 7, color: theme.palette[i % theme.palette.length], lineStyle: { width: 2.5 } };
  });
  return {
    ...ctx.base,
    legend: legendOf(ctx, true),
    grid: { ...(ctx.base.grid as object), top: 40 },
    xAxis: {
      type: 'category',
      data: cats,
      ...axisCommon,
      splitLine: { show: false },
      axisLabel: { ...(axisCommon.axisLabel as object), rotate: cats.length > 12 ? 40 : 0 }
    },
    yAxis: [valueAxis(measures[0], 0), valueAxis(measures[1], 1)],
    series: series as SeriesOption[]
  };
}

function lollipop(ctx: TemplateContext): EChartsOption | null {
  const { L, rows, theme, axisCommon } = ctx;
  const cat = L.rowDims[0] ?? L.colDims[0] ?? L.dims[0];
  const m = mainMeasure(L);
  if (!cat || !m) return null;
  const cats = labelsInOrder(rows, cat);
  const data = rows.map((r, ri) => ({ value: [r[m.index], fmt(cat, r[cat.index])], ri, itemStyle: { opacity: ctx.opacity(ri) } }));
  const sticks = rows.map((r, ri) => ({ value: r[m.index], ri, itemStyle: { opacity: ctx.opacity(ri) } }));
  return {
    ...ctx.base,
    xAxis: {
      type: 'value',
      ...axisCommon,
      name: ctx.compact ? undefined : m.col.label,
      nameLocation: 'middle',
      nameGap: 28,
      axisLabel: { ...(axisCommon.axisLabel as object), formatter: (v: number) => fmt(m, v) }
    },
    yAxis: { type: 'category', data: cats, inverse: true, ...axisCommon, splitLine: { show: false } },
    series: [
      { type: 'bar', data: sticks, barWidth: 2, color: theme.muted, silent: true, tooltip: { show: false } },
      {
        type: 'scatter',
        data,
        symbolSize: 13,
        color: theme.palette[0],
        label: L.label
          ? { show: true, position: 'right', color: theme.text, fontSize: 11, formatter: (p: { data?: Datum }) => fmt(m, (p.data?.value as Scalar[])[0]) }
          : undefined
      }
    ] as SeriesOption[]
  };
}

function radar(ctx: TemplateContext): EChartsOption | null {
  const { L, rows, theme } = ctx;
  const { time: first } = timeAndCategory(L);
  const spoke = L.colDims[0] ?? L.rowDims[0] ?? first;
  if (!spoke) return null;
  const colorDim = L.color?.col.role === 'dimension' && L.color !== spoke ? L.color : L.dims.find((d) => d !== spoke);
  const measures = L.measures.filter((m) => m !== L.size && m !== L.label && !L.tooltip.includes(m));
  if (!measures.length) return null;
  const spokes = labelsInOrder(rows, spoke).slice(0, 24);
  const at = new Map(spokes.map((s, i) => [s, i]));
  const shapes: { name: string; value: (number | null)[] }[] = [];
  if (colorDim) {
    const m = measures[0];
    const names = labelsInOrder(rows, colorDim).slice(0, MAX_SERIES);
    for (const n of names) shapes.push({ name: n, value: spokes.map(() => null) });
    for (const r of rows) {
      const shape = shapes.find((x) => x.name === fmt(colorDim, r[colorDim.index]));
      const i = at.get(fmt(spoke, r[spoke.index]));
      if (shape && i !== undefined) shape.value[i] = num(r[m.index]);
    }
  } else
    for (const m of measures) {
      const value = spokes.map(() => null as number | null);
      for (const r of rows) {
        const i = at.get(fmt(spoke, r[spoke.index]));
        if (i !== undefined) value[i] = num(r[m.index]);
      }
      shapes.push({ name: m.col.label, value });
    }
  const max = spokes.map((_, i) => niceCeil(Math.max(0, ...shapes.map((s) => s.value[i] ?? 0)) * 1.05));
  const m0 = measures[0];
  return {
    ...ctx.base,
    legend: legendOf(ctx, shapes.length > 1),
    tooltip: {
      ...(ctx.base.tooltip as object),
      formatter: (p: unknown) => {
        const { name, value } = p as { name: string; value: (number | null)[] };
        const lines = spokes.map(
          (s, i) => `<span style="color:${theme.muted}">${escapeHtml(s)}</span>&nbsp;&nbsp;<b>${escapeHtml(value[i] === null ? '–' : fmt(m0, value[i]))}</b>`
        );
        return `<b>${escapeHtml(name)}</b><br/>${lines.join('<br/>')}`;
      }
    },
    radar: {
      indicator: spokes.map((name, i) => ({ name, max: max[i] })),
      radius: ctx.compact ? '62%' : '68%',
      center: ['50%', shapes.length > 1 ? '56%' : '52%'],
      axisName: { color: theme.muted },
      splitLine: { lineStyle: { color: theme.border } },
      splitArea: { show: false },
      axisLine: { lineStyle: { color: theme.border } }
    },
    series: [
      {
        type: 'radar',
        symbolSize: 4,
        areaStyle: { opacity: 0.18 },
        data: shapes.map((s, i) => ({ ...s, itemStyle: { color: theme.palette[i % theme.palette.length] } }))
      }
    ] as SeriesOption[]
  };
}

function radialBar(ctx: TemplateContext): EChartsOption | null {
  const { L, rows, theme } = ctx;
  const cat = L.dims[0];
  const m = mainMeasure(L);
  if (!cat || !m) return null;
  const shown = rows.slice(0, 20);
  const cats = shown.map((r) => fmt(cat, r[cat.index]));
  // The longest bar goes three quarters of the way round, leaving the top left free for the names.
  const max = Math.max(0, ...shown.map((r) => num(r[m.index]) ?? 0)) * (4 / 3) || 1;
  return {
    ...ctx.base,
    polar: { radius: ['18%', ctx.compact ? '82%' : '86%'] },
    angleAxis: {
      type: 'value',
      max,
      startAngle: 90,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: { show: false }
    },
    radiusAxis: {
      type: 'category',
      data: cats,
      inverse: true,
      axisLine: { show: false },
      axisTick: { show: false },
      // Names are written inside the start of each bar instead, where they cannot overlap.
      axisLabel: { show: false },
      z: 10
    },
    series: [
      {
        type: 'bar',
        coordinateSystem: 'polar',
        roundCap: true,
        barWidth: '62%',
        showBackground: true,
        backgroundStyle: { color: theme.border, opacity: 0.35 },
        data: shown.map((r, ri) => ({ value: r[m.index], ri, itemStyle: { color: theme.palette[ri % theme.palette.length], opacity: ctx.opacity(ri) } })),
        label: {
          show: true,
          position: 'insideStart',
          color: '#fff',
          fontSize: 11,
          fontWeight: 600,
          // The name only: a value would run past the end of a short inner bar. Tooltips give it.
          formatter: (p: { name?: string }) => `${p.name}`
        }
      }
    ] as SeriesOption[]
  };
}

// ------------------------------------------------------------------ part to whole

function waterfall(ctx: TemplateContext): EChartsOption | null {
  const { L, rows, theme, axisCommon } = ctx;
  const cat = L.colDims[0] ?? L.rowDims[0] ?? L.dims[0];
  const m = mainMeasure(L);
  if (!cat || !m) return null;
  const cats = [...rows.map((r) => fmt(cat, r[cat.index])), 'Total'];
  const base: (number | null)[] = [];
  const up: (Datum | null)[] = [];
  const down: (Datum | null)[] = [];
  let running = 0;
  rows.forEach((r, ri) => {
    const v = num(r[m.index]) ?? 0;
    const next = running + v;
    base.push(Math.min(running, next));
    const d: Datum = { value: Math.abs(v), ri, itemStyle: { opacity: ctx.opacity(ri) } };
    up.push(v >= 0 ? d : null);
    down.push(v < 0 ? d : null);
    running = next;
  });
  base.push(Math.min(0, running));
  up.push(null);
  down.push(null);
  const total: (Datum | null)[] = cats.map(() => null);
  total[cats.length - 1] = { value: Math.abs(running), name: 'Total' };
  const signed = (ri: number | undefined): string => (ri === undefined ? fmt(m, running) : fmt(m, rows[ri][m.index]));
  const label = {
    show: !ctx.compact && cats.length <= 24,
    position: 'top',
    color: theme.text,
    fontSize: 11,
    formatter: (p: { data?: Datum }) => (p.data ? signed(p.data.ri) : '')
  };
  return {
    ...ctx.base,
    tooltip: tooltipWith(ctx, () => `<b>Total</b>&nbsp;&nbsp;${escapeHtml(fmt(m, running))}`),
    xAxis: {
      type: 'category',
      data: cats,
      ...axisCommon,
      splitLine: { show: false },
      axisLabel: { ...(axisCommon.axisLabel as object), rotate: cats.length > 12 ? 40 : 0 }
    },
    yAxis: { type: 'value', ...axisCommon, axisLabel: { ...(axisCommon.axisLabel as object), formatter: (v: number) => fmt(m, v) } },
    series: [
      { type: 'bar', stack: 'w', data: base, itemStyle: { color: 'transparent' }, silent: true, tooltip: { show: false }, emphasis: { disabled: true } },
      { type: 'bar', stack: 'w', name: 'Increase', data: up, color: theme.palette[2], barMaxWidth: 48, label },
      { type: 'bar', stack: 'w', name: 'Decrease', data: down, color: theme.palette[3], barMaxWidth: 48, label },
      { type: 'bar', stack: 'w', name: 'Total', data: total, color: theme.palette[0], barMaxWidth: 48, label }
    ] as SeriesOption[]
  };
}

interface TreeNode {
  name: string;
  value: number;
  ri?: number;
  children?: TreeNode[];
  itemStyle?: { opacity?: number };
}

function hierarchy(ctx: TemplateContext): EChartsOption | null {
  const { L, rows, theme } = ctx;
  const dims = L.dims.filter((d) => !L.tooltip.includes(d)).slice(0, 4);
  const m = mainMeasure(L);
  if (!dims.length || !m) return null;
  const root: TreeNode[] = [];
  rows.forEach((r, ri) => {
    const v = num(r[m.index]);
    if (v === null || v <= 0) return;
    let level = root;
    dims.forEach((d, depth) => {
      const name = fmt(d, r[d.index]);
      let node = level.find((n) => n.name === name);
      if (!node) {
        node = { name, value: 0 };
        level.push(node);
      }
      node.value += v;
      if (depth === dims.length - 1) {
        node.ri = ri;
        const op = ctx.opacity(ri);
        if (op !== undefined) node.itemStyle = { opacity: op };
      } else level = node.children ??= [];
    });
  });
  const tooltip = tooltipWith(ctx, (p) => `<b>${escapeHtml(p.name ?? '')}</b>&nbsp;&nbsp;${escapeHtml(fmt(m, p.value as number))}`);
  if (ctx.type === 'sunburst')
    return {
      ...ctx.base,
      tooltip,
      series: [
        {
          type: 'sunburst',
          data: root,
          radius: ['10%', '92%'],
          nodeClick: false,
          sort: undefined,
          itemStyle: { borderColor: theme.panel, borderWidth: 1.5 },
          label: { color: '#fff', fontSize: 11, minAngle: 9, rotate: 'radial', overflow: 'truncate' },
          emphasis: { focus: 'ancestor' }
        }
      ] as SeriesOption[]
    };
  const levels = [
    { itemStyle: { borderColor: theme.panel, borderWidth: 0, gapWidth: 2 } },
    ...dims.slice(1).map(() => ({
      itemStyle: { borderColor: theme.panel, borderWidth: 3, gapWidth: 1 },
      upperLabel: { show: true, height: 20, color: '#fff', fontWeight: 600 }
    }))
  ];
  return {
    ...ctx.base,
    tooltip,
    series: [
      {
        type: 'treemap',
        data: root,
        roam: false,
        nodeClick: false,
        breadcrumb: { show: false },
        top: 4,
        left: 4,
        right: 4,
        bottom: 4,
        label: { show: true, color: '#fff', fontSize: 12, formatter: (p: { name?: string; value?: unknown }) => `${p.name}\n${fmt(m, p.value as number)}` },
        levels
      }
    ] as SeriesOption[]
  };
}

// ------------------------------------------------------------------ hierarchy and flow

/** Sankey nodes are named by level and value, so the same value at two levels is two nodes. */
const nodeName = (level: number, label: string): string => `${level}\u0001${label}`;
const nodeLabel = (name: string): string => name.slice(name.indexOf('\u0001') + 1);

function sankey(ctx: TemplateContext): EChartsOption | null {
  const { L, rows, theme } = ctx;
  const dims = L.dims.filter((d) => !L.tooltip.includes(d)).slice(0, 5);
  const m = mainMeasure(L);
  if (dims.length < 2 || !m) return null;
  const nodes = new Set<string>();
  const links = new Map<string, { source: string; target: string; value: number }>();
  for (const r of rows) {
    const v = num(r[m.index]);
    if (v === null || v <= 0) continue;
    for (let i = 0; i < dims.length - 1; i++) {
      const source = nodeName(i, fmt(dims[i], r[dims[i].index]));
      const target = nodeName(i + 1, fmt(dims[i + 1], r[dims[i + 1].index]));
      nodes.add(source);
      nodes.add(target);
      const key = `${source}\u0002${target}`;
      const link = links.get(key) ?? { source, target, value: 0 };
      link.value += v;
      links.set(key, link);
    }
  }
  if (!links.size) return null;
  return {
    ...ctx.base,
    tooltip: {
      ...(ctx.base.tooltip as object),
      formatter: (p: unknown) => {
        const { dataType, data, name, value } = p as { dataType?: string; data: { source?: string; target?: string }; name: string; value: number };
        const label = dataType === 'edge' ? `${nodeLabel(data.source ?? '')} → ${nodeLabel(data.target ?? '')}` : nodeLabel(name);
        return `<b>${escapeHtml(label)}</b>&nbsp;&nbsp;${escapeHtml(fmt(m, value))}`;
      }
    },
    series: [
      {
        type: 'sankey',
        left: 8,
        right: ctx.compact ? 80 : 120,
        top: 12,
        bottom: 12,
        nodeGap: 10,
        nodeWidth: 14,
        draggable: false,
        emphasis: { focus: 'adjacency' },
        data: [...nodes].map((name, i) => ({ name, itemStyle: { color: theme.palette[i % theme.palette.length] } })),
        links: [...links.values()],
        lineStyle: { color: 'gradient', opacity: 0.35, curveness: 0.5 },
        label: { color: theme.text, fontSize: 11, formatter: (p: { name: string }) => nodeLabel(p.name) }
      }
    ] as SeriesOption[]
  };
}

function funnel(ctx: TemplateContext): EChartsOption | null {
  const { L, rows, theme } = ctx;
  const cat = L.dims[0];
  const m = mainMeasure(L);
  if (!cat || !m) return null;
  const top = Math.max(0, ...rows.map((r) => num(r[m.index]) ?? 0));
  return {
    ...ctx.base,
    legend: undefined,
    series: [
      {
        type: 'funnel',
        left: '4%',
        width: ctx.compact ? '56%' : '62%',
        top: 12,
        bottom: 12,
        sort: 'descending',
        gap: 2,
        minSize: '8%',
        itemStyle: { borderColor: theme.panel, borderWidth: 1 },
        labelLine: { lineStyle: { color: theme.border } },
        label: {
          show: true,
          position: 'right',
          color: theme.text,
          fontSize: 12,
          formatter: (p: { name: string; value: number }) => `${p.name}  ${fmt(m, p.value)}${top > 0 ? `  (${Math.round((p.value / top) * 100)}%)` : ''}`
        },
        data: rows.map((r, ri) => ({ name: fmt(cat, r[cat.index]), value: r[m.index], ri, itemStyle: { opacity: ctx.opacity(ri) } }))
      }
    ] as SeriesOption[]
  };
}

// ------------------------------------------------------------------ change over time

/** Values of each category at each time, as a grid. */
function timeGrid(
  ctx: TemplateContext
): { times: string[]; cats: string[]; cell: Map<string, { v: number | null; ri: number }>; time: Bound; cat: Bound; m: Bound } | null {
  const { L, rows } = ctx;
  const { time, cat } = timeAndCategory(L);
  const m = mainMeasure(L);
  if (!time || !cat || !m) return null;
  const cell = new Map<string, { v: number | null; ri: number }>();
  rows.forEach((r, ri) => cell.set(`${fmt(time, r[time.index])}\u0002${fmt(cat, r[cat.index])}`, { v: num(r[m.index]), ri }));
  return { times: orderedLabels(rows, time), cats: topCategories(rows, cat, m, Number.MAX_SAFE_INTEGER), cell, time, cat, m };
}

function bump(ctx: TemplateContext): EChartsOption | null {
  const g = timeGrid(ctx);
  if (!g) return null;
  const { theme, axisCommon } = ctx;
  const cats = g.cats.slice(0, MAX_SERIES);
  const ranks = new Map<string, (Datum | null)[]>(cats.map((c) => [c, g.times.map(() => null)]));
  g.times.forEach((t, ti) => {
    const present = g.cats
      .map((c) => ({ c, x: g.cell.get(`${t}\u0002${c}`) }))
      .filter((e): e is { c: string; x: { v: number; ri: number } } => !!e.x && e.x.v !== null)
      .sort((a, b) => b.x.v - a.x.v);
    present.forEach((e, i) => {
      const line = ranks.get(e.c);
      if (line) line[ti] = { value: i + 1, ri: e.x.ri, itemStyle: { opacity: ctx.opacity(e.x.ri) } };
    });
  });
  return {
    ...ctx.base,
    legend: undefined,
    grid: { ...(ctx.base.grid as object), top: 16, right: ctx.compact ? 70 : 110 },
    xAxis: { type: 'category', data: g.times, boundaryGap: false, ...axisCommon, splitLine: { show: false } },
    yAxis: {
      type: 'value',
      inverse: true,
      min: 1,
      max: Math.max(cats.length, 1),
      interval: 1,
      ...axisCommon,
      name: 'Rank',
      axisLabel: { ...(axisCommon.axisLabel as object), formatter: (v: number) => `#${v}` }
    },
    series: cats.map((c, i) => ({
      type: 'line',
      name: c,
      data: ranks.get(c),
      smooth: 0.35,
      symbolSize: 9,
      lineStyle: { width: 3 },
      color: theme.palette[i % theme.palette.length],
      endLabel: { show: true, color: theme.text, fontSize: 11, formatter: '{a}' },
      emphasis: { focus: 'series' }
    })) as SeriesOption[]
  };
}

function stream(ctx: TemplateContext): EChartsOption | null {
  const g = timeGrid(ctx);
  if (!g) return null;
  const { theme, axisCommon } = ctx;
  const shown = g.cats.slice(0, MAX_SERIES);
  const rest = g.cats.slice(MAX_SERIES);
  const values = (c: string): number[] => g.times.map((t) => Math.max(0, g.cell.get(`${t}\u0002${c}`)?.v ?? 0));
  const layers = shown.map((c) => ({ name: c, data: values(c) }));
  if (rest.length) layers.push({ name: 'Other', data: g.times.map((_, ti) => rest.reduce((s, c) => s + values(c)[ti], 0)) });
  const totals = g.times.map((_, ti) => layers.reduce((s, l) => s + l.data[ti], 0));
  const m = g.m;
  return {
    ...ctx.base,
    legend: legendOf(ctx, true),
    tooltip: {
      ...(ctx.base.tooltip as object),
      trigger: 'axis',
      formatter: (p: unknown) => {
        const list = (p as { seriesName: string; value: number; axisValue: string; color: string }[]).filter((x) => x.seriesName !== '\u0000base');
        if (!list.length) return '';
        const lines = list
          .slice()
          .reverse()
          .map((x) => `<span style="color:${x.color}">●</span> ${escapeHtml(x.seriesName)}&nbsp;&nbsp;<b>${escapeHtml(fmt(m, x.value))}</b>`);
        return `<b>${escapeHtml(list[0].axisValue)}</b><br/>${lines.join('<br/>')}`;
      }
    },
    grid: { ...(ctx.base.grid as object), top: 36 },
    xAxis: { type: 'category', data: g.times, boundaryGap: false, ...axisCommon, splitLine: { show: false } },
    yAxis: { type: 'value', show: false },
    series: [
      { type: 'line', name: '\u0000base', stack: 's', data: totals.map((t) => -t / 2), lineStyle: { opacity: 0 }, symbol: 'none', silent: true, smooth: 0.4 },
      ...layers.map((l, i) => ({
        type: 'line',
        name: l.name,
        stack: 's',
        data: l.data,
        smooth: 0.4,
        symbol: 'none',
        lineStyle: { width: 0 },
        areaStyle: { opacity: 0.88 },
        color: theme.palette[i % theme.palette.length],
        emphasis: { focus: 'series' }
      }))
    ] as SeriesOption[]
  };
}

function race(ctx: TemplateContext): EChartsOption | null {
  const g = timeGrid(ctx);
  if (!g || !g.times.length) return null;
  const { theme, axisCommon } = ctx;
  const m = g.m;
  const cats = g.cats;
  const colorOf = new Map(cats.map((c, i) => [c, theme.palette[i % theme.palette.length]]));
  const shown = Math.min(MAX_SERIES, cats.length);
  // A category missing at some time keeps its last value, so bars do not drop out and come back.
  const last = new Map<string, { v: number; ri: number }>();
  const frames = g.times.map((t) =>
    cats.map((c) => {
      const x = g.cell.get(`${t}\u0002${c}`);
      if (x && x.v !== null) last.set(c, { v: x.v, ri: x.ri });
      const k = last.get(c);
      return { value: k?.v ?? 0, ri: k?.ri, itemStyle: { color: colorOf.get(c) } };
    })
  );
  const interval = 1400;
  return {
    baseOption: {
      ...ctx.base,
      animation: true,
      animationDuration: 0,
      animationDurationUpdate: interval,
      animationEasing: 'linear',
      animationEasingUpdate: 'linear',
      timeline: {
        axisType: 'category',
        data: g.times,
        autoPlay: true,
        loop: false,
        playInterval: interval,
        left: 20,
        right: 20,
        bottom: 4,
        label: { color: theme.muted, fontSize: 10 },
        lineStyle: { color: theme.border },
        itemStyle: { color: theme.muted },
        checkpointStyle: { color: theme.palette[0], borderColor: theme.panel },
        controlStyle: { color: theme.muted, borderColor: theme.muted },
        progress: { lineStyle: { color: theme.palette[0] }, itemStyle: { color: theme.palette[0] } }
      },
      grid: { ...(ctx.base.grid as object), top: 12, right: 60, bottom: 64 },
      xAxis: { type: 'value', max: 'dataMax', ...axisCommon, axisLabel: { ...(axisCommon.axisLabel as object), formatter: (v: number) => fmt(m, v) } },
      yAxis: {
        type: 'category',
        data: cats,
        inverse: true,
        max: shown - 1,
        ...axisCommon,
        splitLine: { show: false },
        axisLabel: { color: theme.text, fontSize: 12 },
        animationDuration: 300,
        animationDurationUpdate: 300
      },
      series: [
        {
          type: 'bar',
          realtimeSort: true,
          barCategoryGap: '22%',
          label: {
            show: true,
            position: 'right',
            color: theme.text,
            fontSize: 12,
            valueAnimation: true,
            formatter: (p: { value?: unknown }) => fmt(m, p.value as number)
          }
        }
      ]
    },
    options: frames.map((data, i) => ({
      series: [{ data }],
      graphic: {
        elements: [
          {
            type: 'text',
            right: 70,
            bottom: 80,
            style: { text: g.times[i], fill: theme.muted, opacity: 0.45, font: `700 ${ctx.compact ? 22 : 40}px system-ui, sans-serif` },
            z: 100
          }
        ]
      }
    }))
  } as EChartsOption;
}

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})/;

function calendar(ctx: TemplateContext): EChartsOption | null {
  const { L, rows, theme } = ctx;
  const d = L.dims.find(isTemporal) ?? L.dims[0];
  const m = mainMeasure(L);
  if (!d || !m) return null;
  const points: { day: string; v: number | null; ri: number }[] = [];
  rows.forEach((r, ri) => {
    const match = ISO_DAY.exec(String(r[d.index] ?? ''));
    if (match) points.push({ day: match[0], v: num(r[m.index]), ri });
  });
  if (!points.length) return null;
  const years = [...new Set(points.map((p) => p.day.slice(0, 4)))].sort().slice(-4);
  const vals = points.map((p) => p.v).filter((v): v is number => v !== null);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const n = years.length;
  const band = 86 / n;
  return {
    ...ctx.base,
    visualMap: {
      min: lo,
      max: hi === lo ? lo + 1 : hi,
      calculable: false,
      orient: 'horizontal',
      left: 'center',
      bottom: 0,
      itemHeight: 120,
      inRange: { color: theme.ramp },
      textStyle: { color: theme.muted },
      formatter: (v: unknown) => fmt(m, v as number)
    },
    calendar: years.map((y, i) => ({
      range: y,
      top: `${4 + i * band}%`,
      height: `${band - 7}%`,
      left: 46,
      right: 16,
      cellSize: ['auto', 'auto'],
      splitLine: { show: false },
      itemStyle: { color: 'transparent', borderColor: theme.panel, borderWidth: 2 },
      yearLabel: { color: theme.muted, fontSize: 12, margin: 28 },
      monthLabel: { color: theme.muted, fontSize: 10 },
      dayLabel: { color: theme.muted, fontSize: 9, firstDay: 1, nameMap: ['S', 'M', 'T', 'W', 'T', 'F', 'S'] }
    })),
    series: years.map((y, i) => ({
      type: 'heatmap',
      coordinateSystem: 'calendar',
      calendarIndex: i,
      data: points.filter((p) => p.day.startsWith(y)).map((p) => ({ value: [p.day, p.v], ri: p.ri, itemStyle: { opacity: ctx.opacity(p.ri) } }))
    })) as SeriesOption[]
  };
}

// ------------------------------------------------------------------ single value

function gauge(ctx: TemplateContext): EChartsOption | null {
  const { L, rows, theme } = ctx;
  const m = L.measures[0];
  const target = L.measures[1];
  const row = rows[0];
  if (!m || !row) return null;
  const v = num(row[m.index]) ?? 0;
  const t = target ? num(row[target.index]) : null;
  const max = t !== null && t > 0 ? t : niceCeil(Math.abs(v) * 1.25);
  const width = ctx.compact ? 12 : 18;
  return {
    ...ctx.base,
    series: [
      {
        type: 'gauge',
        min: 0,
        max,
        startAngle: 210,
        endAngle: -30,
        radius: '92%',
        center: ['50%', '58%'],
        progress: { show: true, width, roundCap: true, itemStyle: { color: t !== null && v >= t ? theme.palette[2] : theme.palette[0] } },
        axisLine: { roundCap: true, lineStyle: { width, color: [[1, theme.border]] } },
        pointer: { show: false },
        anchor: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: {
          show: !ctx.compact,
          distance: -width - 22,
          color: theme.muted,
          fontSize: 10,
          formatter: (x: number) => (x === 0 || x === max ? fmt(m, x) : '')
        },
        title: { offsetCenter: [0, '28%'], color: theme.muted, fontSize: ctx.compact ? 11 : 13 },
        detail: {
          valueAnimation: true,
          offsetCenter: [0, '-4%'],
          fontSize: ctx.compact ? 22 : 34,
          fontWeight: 700,
          color: theme.text,
          formatter: (x: number) => fmt(m, x)
        },
        data: [{ value: v, ri: 0, name: target && t !== null ? `${m.col.label} · target ${fmt(target, t)}` : m.col.label }]
      }
    ] as unknown as SeriesOption[]
  };
}
