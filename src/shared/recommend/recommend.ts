import { shelfItems } from '../compiler/compile';
import { fieldNode } from '../formula/check';
import type { ChartType, Model, VizSpec } from '../types';

export interface ViewShape {
  /** Dimensions in shelf order; `temporal` is true for date fields. */
  dims: { temporal: boolean }[];
  measures: number;
}

export interface Recommendation {
  type: ChartType;
  reason: string;
}

export type ChartGroup = 'Comparison' | 'Change over time' | 'Part to whole' | 'Hierarchy and flow' | 'Single value' | 'Tables';

export const CHART_GROUPS: ChartGroup[] = ['Comparison', 'Change over time', 'Part to whole', 'Hierarchy and flow', 'Single value', 'Tables'];

export interface ChartInfo {
  label: string;
  group: ChartGroup;
  /** What it shows, in a sentence. */
  description: string;
  /** The fields it needs, in a few words. */
  needs: string;
  /** Added in v0.10 as a template: shown in the gallery rather than the basic chart list. */
  template?: boolean;
}

/** Every chart type: its name, gallery group, description and the fields it needs (see docs/TEMPLATES.md). */
export const CHART_INFO: Record<ChartType, ChartInfo> = {
  bar: { label: 'Bar', group: 'Comparison', description: 'Compares a number across categories.', needs: '1–2 dimensions, 1 or more measures' },
  stackedBar: { label: 'Stacked bar', group: 'Part to whole', description: 'Bars split by a second dimension.', needs: '2 dimensions, 1 measure' },
  line: { label: 'Line', group: 'Change over time', description: 'A trend over time.', needs: '1–2 dimensions, 1 or more measures' },
  area: { label: 'Area', group: 'Change over time', description: 'A trend and its volume.', needs: '1–2 dimensions, 1 or more measures' },
  scatter: { label: 'Scatter', group: 'Comparison', description: 'Two numbers against each other, one dot per mark.', needs: '2 or more measures' },
  pie: { label: 'Pie', group: 'Part to whole', description: 'Shares of a whole for a few categories.', needs: '1 dimension, 1 measure' },
  donut: { label: 'Donut', group: 'Part to whole', description: 'Shares of a whole, with a hole in the middle.', needs: '1 dimension, 1 measure' },
  heatmap: { label: 'Heatmap', group: 'Comparison', description: 'A grid of two dimensions shaded by a number.', needs: '2 dimensions, 1 measure' },
  table: { label: 'Table', group: 'Tables', description: 'Every value, one row per mark.', needs: 'Any fields' },
  pivot: { label: 'Pivot table', group: 'Tables', description: 'Exact values across two sets of dimensions.', needs: 'Any fields' },
  kpi: { label: 'KPI card', group: 'Single value', description: 'Up to four headline numbers.', needs: '1–4 measures, no dimensions' },
  percentBar: {
    label: '100% stacked bar',
    group: 'Part to whole',
    description: 'Each bar is a whole, split into the shares of a second dimension.',
    needs: '2 dimensions, 1 measure',
    template: true
  },
  combo: {
    label: 'Column + line',
    group: 'Comparison',
    description: 'The first measure as columns and the others as lines on a second axis.',
    needs: '1 dimension, 2–4 measures',
    template: true
  },
  lollipop: {
    label: 'Lollipop',
    group: 'Comparison',
    description: 'A lighter bar chart: a dot on a thin stick for each category.',
    needs: '1 dimension, 1 measure',
    template: true
  },
  waterfall: {
    label: 'Waterfall',
    group: 'Part to whole',
    description: 'How ups and downs add up to a total, such as a profit bridge.',
    needs: '1 dimension, 1 measure',
    template: true
  },
  bump: {
    label: 'Bump chart',
    group: 'Change over time',
    description: 'How the ranking of each category changes over time.',
    needs: '2 dimensions (time first), 1 measure',
    template: true
  },
  stream: {
    label: 'Streamgraph',
    group: 'Change over time',
    description: 'Flowing stacked areas around a centre line, for many categories over time.',
    needs: '2 dimensions (time first), 1 measure',
    template: true
  },
  race: {
    label: 'Bar chart race',
    group: 'Change over time',
    description: 'Animated bars that re-sort themselves as time plays.',
    needs: 'A date dimension, 1 more dimension, 1 measure',
    template: true
  },
  calendar: {
    label: 'Calendar heatmap',
    group: 'Change over time',
    description: 'One square per day, shaded by a number, a year per row.',
    needs: 'A date dimension by day, 1 measure',
    template: true
  },
  treemap: {
    label: 'Treemap',
    group: 'Hierarchy and flow',
    description: 'Nested rectangles sized by a number, one level per dimension.',
    needs: '1–4 dimensions, 1 measure',
    template: true
  },
  sunburst: {
    label: 'Sunburst',
    group: 'Hierarchy and flow',
    description: 'Rings from the centre outwards, one ring per dimension.',
    needs: '1–4 dimensions, 1 measure',
    template: true
  },
  sankey: {
    label: 'Sankey',
    group: 'Hierarchy and flow',
    description: 'Flows from one dimension to the next, as wide as the number they carry.',
    needs: '2–5 dimensions, 1 measure',
    template: true
  },
  funnel: {
    label: 'Funnel',
    group: 'Hierarchy and flow',
    description: 'Stages that narrow, such as applicants to hires.',
    needs: '1 dimension, 1 measure',
    template: true
  },
  radar: {
    label: 'Radar',
    group: 'Comparison',
    description: 'Several categories on spokes, one shape per measure or per colour.',
    needs: '1 dimension (and a colour), 1 or more measures',
    template: true
  },
  radialBar: {
    label: 'Radial bar',
    group: 'Comparison',
    description: 'Bars bent into rings around a centre.',
    needs: '1 dimension, 1 measure',
    template: true
  },
  gauge: {
    label: 'Gauge',
    group: 'Single value',
    description: 'One number on a dial; a second measure sets the target.',
    needs: '1–2 measures, no dimensions',
    template: true
  }
};

export const CHART_LABELS = Object.fromEntries(Object.entries(CHART_INFO).map(([k, v]) => [k, v.label])) as Record<ChartType, string>;

/** Describes which kinds of fields a view uses, for chart recommendation. */
export function viewShape(spec: VizSpec, model: Model): ViewShape {
  const dims: { temporal: boolean }[] = [];
  let measures = 0;
  for (const item of shelfItems(spec)) {
    if (item.role === 'measure') {
      measures++;
      continue;
    }
    let temporal = false;
    try {
      const n = fieldNode(item.field, model);
      temporal = n.vtype === 'date' || n.vtype === 'datetime';
    } catch {
      temporal = false;
    }
    dims.push({ temporal });
  }
  return { dims, measures };
}

/** Requirements for each chart type. Table and pivot accept anything. */
export function chartFits(type: ChartType, s: ViewShape): boolean {
  const d = s.dims.length;
  const m = s.measures;
  switch (type) {
    case 'kpi':
      return d === 0 && m >= 1 && m <= 4;
    case 'bar':
    case 'line':
    case 'area':
      return d >= 1 && d <= 2 && m >= 1;
    case 'stackedBar':
      return d === 2 && m === 1;
    case 'pie':
    case 'donut':
      return d === 1 && m === 1;
    case 'scatter':
      return m >= 2 && d <= 2;
    case 'heatmap':
      return d === 2 && m === 1;
    case 'table':
    case 'pivot':
      return d + m >= 1;
    case 'percentBar':
    case 'bump':
    case 'stream':
      return d === 2 && m === 1;
    case 'race':
      return d === 2 && m === 1 && s.dims.some((x) => x.temporal);
    case 'calendar':
      return d === 1 && m === 1 && s.dims[0].temporal;
    case 'combo':
      return d === 1 && m >= 2 && m <= 4;
    case 'lollipop':
    case 'waterfall':
    case 'funnel':
    case 'radialBar':
      return d === 1 && m === 1;
    case 'treemap':
    case 'sunburst':
      return d >= 1 && d <= 4 && m === 1;
    case 'sankey':
      return d >= 2 && d <= 5 && m === 1;
    case 'radar':
      return d >= 1 && d <= 2 && m >= 1;
    case 'gauge':
      return d === 0 && m >= 1 && m <= 2;
  }
}

/** Ranks chart types for the fields in a view, best first, with a short reason. */
export function recommendCharts(s: ViewShape): Recommendation[] {
  const d = s.dims.length;
  const m = s.measures;
  const temporal = s.dims.filter((x) => x.temporal).length;
  const out: Recommendation[] = [];
  const add = (type: ChartType, reason: string): void => {
    if (chartFits(type, s) && !out.some((r) => r.type === type)) out.push({ type, reason });
  };
  if (d === 0 && m >= 1) add('kpi', 'A single number stands out best as a KPI card');
  if (m >= 2 && d <= 1) add('scatter', 'Two measures can be compared as a scatter plot');
  if (temporal >= 1 && d <= 2 && m >= 1) {
    add('line', 'A date on the axis shows a trend over time');
    add('area', 'An area chart shows a trend and its volume');
  }
  if (d === 2 && m === 1) {
    if (temporal === 0) add('heatmap', 'Two dimensions and one measure form a heatmap grid');
    add('stackedBar', 'Stacked bars show how the second dimension splits each bar');
    add('pivot', 'A pivot table shows exact values for both dimensions');
  }
  if (d === 1 && m >= 1) add('bar', 'Bars compare a measure across categories');
  if (d === 1 && m === 1 && temporal === 0) {
    add('donut', 'A donut shows parts of a whole for a few categories');
    add('pie', 'A pie shows parts of a whole for a few categories');
  }
  add('bar', 'Bars compare a measure across categories');
  add('heatmap', 'Two dimensions and one measure form a heatmap grid');
  add('pivot', 'A pivot table shows exact values');
  add('table', 'A table shows every value');
  // Templates come last, so automatic charts stay as they were; they still show as fitting.
  if (temporal >= 1 && d === 2) add('race', 'A bar chart race plays the ranking over time');
  if (d >= 2) add('treemap', 'A treemap nests the second dimension inside the first');
  if (d >= 2) add('sankey', 'A sankey shows how one dimension flows into the next');
  if (d === 1 && m >= 2) add('combo', 'Columns and a line compare two measures on their own scales');
  return out;
}

/** Chart type to draw: the user's choice when it fits, otherwise the best recommendation. */
export function resolveChartType(spec: VizSpec, model: Model): ChartType {
  const shape = viewShape(spec, model);
  if (spec.chartType !== 'auto') return spec.chartType;
  return recommendCharts(shape)[0]?.type ?? 'table';
}
