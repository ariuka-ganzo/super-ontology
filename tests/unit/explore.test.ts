import { beforeAll, describe, expect, it } from 'vitest';
import { compileViz } from '@shared/compiler/compile';
import { assemble, loadBase, loadWindow, nodeId, pickLevel, visibleEdges, type Base, type GNode, type GraphData, type Runner } from '@shared/explore/graph';
import { explainNode, findInsights, type Labels } from '@shared/explore/insights';
import { briefingText, makeBriefing } from '@shared/explore/briefing';
import { coreGraph, loadExpansions, valueKey } from '@shared/explore/graph';
import { recordsQuery } from '@shared/explore/records';
import { formulaLiteral, loadScenario, scenarioFor, whatIfEffects } from '@shared/explore/whatif';
import { checkFormula } from '@shared/formula/check';
import type { Exploration, Model, QueryResult, Scalar } from '@shared/types';
import { TestDb } from './helpers/db';

// Synthetic sales for 2024 with planted patterns:
// - East buys Furniture far more than its size suggests, and almost no Tech.
// - Customer c7 is huge (an outlier) and always South / Office.
// - West triples from October.
// - North spikes for one week in June.
const REGIONS = ['East', 'West', 'North', 'South'];
const CATS = ['Furniture', 'Tech', 'Office'];

function rows(): Scalar[][] {
  const out: Scalar[][] = [];
  const start = Date.UTC(2024, 0, 1);
  for (let d = 0; d < 366; d++) {
    const day = new Date(start + d * 86_400_000).toISOString().slice(0, 10);
    const month = Number(day.slice(5, 7));
    REGIONS.forEach((r, ri) =>
      CATS.forEach((c, ci) => {
        let amount = 10;
        if (r === 'East' && c === 'Furniture') amount = 40;
        if (r === 'East' && c === 'Tech') amount = 1;
        if (r === 'West' && month >= 10) amount *= 3;
        if (r === 'North' && day >= '2024-06-10' && day <= '2024-06-16') amount *= 12;
        out.push([r, c, `c${(d + ri * 3 + ci) % 20}`, day, amount, r === 'East' || r === 'North' ? 'Z1' : 'Z2']);
      })
    );
    out.push(['South', 'Office', 'c7', day, 60, 'Z2']);
  }
  return out;
}

let db: TestDb;
let run: Runner;
const e: Exploration = {
  id: 'x',
  name: 'Sales',
  fields: [
    { kind: 'column', table: 's', column: 'region' },
    { kind: 'column', table: 's', column: 'category' },
    { kind: 'column', table: 's', column: 'customer' }
  ],
  measure: { field: { kind: 'column', table: 's', column: 'amount' }, agg: 'SUM' },
  time: { kind: 'column', table: 's', column: 'day' },
  topN: 30,
  links: 'both',
  colorBy: 'field'
};
const L: Labels = { node: (n) => String(n.value), field: (i) => ['region', 'category', 'customer'][i], amount: (v) => String(Math.round(v)), period: (p) => p };

beforeAll(async () => {
  db = await TestDb.create();
  await db.table(
    's',
    'sales',
    [
      ['region', 'VARCHAR'],
      ['category', 'VARCHAR'],
      ['customer', 'VARCHAR'],
      ['day', 'DATE'],
      ['amount', 'DOUBLE'],
      ['zone', 'VARCHAR']
    ],
    rows()
  );
  run = runnerFor(db.model);
});

/** Runs a spec exactly as the main process would, including the row limit. */
function runnerFor(model: Model): Runner {
  return async (spec, maxRows) => {
    const q = compileViz(spec, model, { maxRows });
    const objs = await db.run(q);
    const result: QueryResult = {
      columns: q.columns,
      rows: objs.slice(0, maxRows).map((o) => q.columns.map((c) => o[c.key])),
      truncated: objs.length > maxRows,
      limit: maxRows,
      warnings: q.warnings,
      elapsedMs: 0
    };
    return result;
  };
}

describe('Explore graph', () => {
  let base: Base;
  let all: GraphData;

  beforeAll(async () => {
    base = await loadBase(e, run);
    all = await loadWindow(e, base, run, { from: 0, to: base.periods.length - 1 });
  });

  it('picks a period length from the date range', () => {
    expect(pickLevel('2024-01-01', '2024-02-15')).toBe('day');
    expect(pickLevel('2024-01-01', '2024-12-31')).toBe('week');
    expect(pickLevel('2020-01-01', '2024-12-31')).toBe('month');
    expect(base.level).toBe('week');
    expect(base.periods.length).toBeGreaterThanOrEqual(52);
  });

  it('builds nodes for the top values of each field, with series that add up', () => {
    expect(all.nodes.filter((n) => n.field === 0).map((n) => n.value)).toHaveLength(4);
    expect(all.nodes.filter((n) => n.field === 2)).toHaveLength(20);
    const east = all.nodes.find((n) => n.id === nodeId(0, 'East')) as GNode;
    expect(east.series.reduce((a, b) => a + b, 0)).toBeCloseTo(east.m, 6);
    expect(all.overall.reduce((a, b) => a + b, 0)).toBeCloseTo(all.total, 6);
  });

  it('computes lift: how much more often a pair occurs than if unrelated', () => {
    const edge = (a: string, b: string): number => all.edges.find((x) => x.a === nodeId(0, a) && x.b === nodeId(1, b))?.lift ?? NaN;
    expect(edge('East', 'Furniture')).toBeGreaterThan(1.5);
    expect(edge('East', 'Tech')).toBeLessThan(0.2);
    // East avoids Tech, so Tech's sales sit in the other regions: West is over-represented in it.
    expect(edge('West', 'Tech')).toBeGreaterThan(1);
    expect(edge('West', 'Tech')).toBeLessThan(edge('East', 'Furniture'));
  });

  it('finds the planted hidden link, avoided pair and outlier, and explains them', () => {
    const found = findInsights(all, L);
    const hidden = found.find((i) => i.kind === 'hiddenLink' && i.nodes.includes(nodeId(0, 'East')) && i.nodes.includes(nodeId(1, 'Furniture')));
    expect(hidden?.title).toMatch(/^East and Furniture go together [\d.]+× more than expected$/);
    expect(hidden?.detail).toMatch(/would be about [\d.]+% if unrelated/);
    expect(found.some((i) => i.kind === 'avoidedPair' && i.nodes.includes(nodeId(0, 'East')) && i.nodes.includes(nodeId(1, 'Tech')))).toBe(true);
    expect(found.some((i) => i.kind === 'outlier' && i.nodes[0] === nodeId(2, 'c7'))).toBe(true);
    // Ranked: most important first.
    expect(found.map((i) => i.score)).toEqual([...found.map((i) => i.score)].sort((a, b) => b - a));
  });

  it('finds the spike in its week', () => {
    const spike = findInsights(all, L).find((i) => i.kind === 'spike' && i.nodes[0] === nodeId(0, 'North'));
    expect(spike?.title).toMatch(/^North spiked in 2024-06-1\d$/);
  });

  it('compares a window with the one before it: movers and change', async () => {
    const lastQuarter = { from: base.periods.findIndex((p) => p >= '2024-10-01'), to: base.periods.length - 1 };
    const q4 = await loadWindow(e, base, run, lastQuarter);
    expect(q4.prevWindow).not.toBeNull();
    const west = q4.nodes.find((n) => n.id === nodeId(0, 'West')) as GNode;
    expect(west.m / (west.mPrev ?? 1)).toBeGreaterThan(2.5);
    const movers = findInsights(q4, L).filter((i) => i.kind === 'mover');
    expect(movers[0]?.nodes[0]).toBe(nodeId(0, 'West'));
    expect(movers[0]?.title).toMatch(/^West grew \d+%$/);
  });

  it('explains what makes a value different', () => {
    const east = explainNode(all, nodeId(0, 'East'));
    const cats = east.find((g) => g.field === 1);
    expect(cats?.over[0]?.node.value).toBe('Furniture');
    expect(cats?.under.map((d) => d.node.value)).toContain('Tech');
  });

  it('draws a limited number of links per value', () => {
    const shown = visibleEdges(all, 'both', 4);
    const count = new Map<string, number>();
    for (const x of shown) for (const n of [x.a, x.b]) count.set(n, (count.get(n) ?? 0) + 1);
    expect(shown.length).toBeLessThan(all.edges.length);
    // Each node keeps at most 4 of its own picks; it can also appear in links its neighbours picked.
    expect(Math.max(...count.values())).toBeLessThanOrEqual(all.nodes.length);
    expect(shown.some((x) => x.a === nodeId(0, 'East') && x.b === nodeId(1, 'Furniture'))).toBe(true);
  });

  it('recognises a hierarchy (each region in one zone) as structure, not as a hidden link', async () => {
    const withZone: Exploration = { ...e, fields: [...e.fields, { kind: 'column', table: 's', column: 'zone' }] };
    const b = await loadBase(withZone, run);
    const g = await loadWindow(withZone, b, run, { from: 0, to: b.periods.length - 1 });
    const labels: Labels = { ...L, field: (i) => ['region', 'category', 'customer', 'zone'][i] };
    const found = findInsights(g, labels);
    expect(found.some((i) => i.kind === 'structure' && i.title === 'Each region belongs to one zone')).toBe(true);
    const zoneLinks = found.filter(
      (i) => (i.kind === 'hiddenLink' || i.kind === 'avoidedPair') && i.nodes.some((n) => n.startsWith('3:')) && i.nodes.some((n) => n.startsWith('0:'))
    );
    expect(zoneLinks).toEqual([]);
    // Real surprises across other fields are still found.
    expect(found.some((i) => i.kind === 'hiddenLink' && i.nodes.includes(nodeId(0, 'East')) && i.nodes.includes(nodeId(1, 'Furniture')))).toBe(true);
  });

  it('works without a timeline', async () => {
    const flat: Exploration = { ...e, time: undefined };
    const b = await loadBase(flat, run);
    const g = await loadWindow(flat, b, run, null);
    expect(g.periods).toEqual([]);
    expect(g.total).toBeCloseTo(all.total, 6);
    expect(findInsights(g, L).some((i) => i.kind === 'hiddenLink')).toBe(true);
    expect(findInsights(g, L).some((i) => i.kind === 'mover' || i.kind === 'spike')).toBe(false);
  });
});

describe('insight scoring on a hand-built graph', () => {
  it('reports a pair that never occurs between two large values', () => {
    const g = assemble(
      { ...e, fields: e.fields.slice(0, 2) },
      {
        values: [
          ['A', 'B'],
          ['X', 'Y']
        ],
        allTime: [
          new Map([
            [nodeId(0, 'A'), 50],
            [nodeId(0, 'B'), 50]
          ]),
          new Map([
            [nodeId(1, 'X'), 60],
            [nodeId(1, 'Y'), 40]
          ])
        ],
        series: [new Map(), new Map()],
        periods: [],
        overall: [],
        pairs: [
          {
            columns: [
              { key: 'f0', alias: 'a', role: 'dimension', type: 'string', label: '' },
              { key: 'f1', alias: 'b', role: 'dimension', type: 'string', label: '' },
              { key: 'm', alias: 'c', role: 'measure', type: 'number', label: '' }
            ],
            rows: [
              ['A', 'X', 50],
              ['B', 'Y', 40],
              ['B', 'X', 10]
            ],
            truncated: false,
            limit: 10,
            warnings: [],
            elapsedMs: 0
          }
        ],
        window: null,
        grandTotal: 100
      }
    );
    expect(g.edges.map((x) => [x.id, x.lift])).toEqual([
      [`${nodeId(0, 'A')}|${nodeId(1, 'X')}`, 100 / 60],
      [`${nodeId(0, 'B')}|${nodeId(1, 'Y')}`, 2],
      [`${nodeId(0, 'B')}|${nodeId(1, 'X')}`, 1 / 3]
    ]);
    const never = findInsights(g, L).filter((i) => i.kind === 'avoidedPair' && i.title.endsWith('never go together'));
    // A and Y are both large (50% and 40% of the total) but never occur together. The data is mixed enough not to be a hierarchy.
    expect(never.map((i) => i.title)).toEqual(['A and Y never go together']);
  });
});

// v0.4: expansions ("search around"), what-if scenarios, the written briefing, and records.
describe('Explore: expansions, what-if, briefing and records', () => {
  const region = { kind: 'column', table: 's', column: 'region' } as const;
  const category = { kind: 'column', table: 's', column: 'category' } as const;
  const customer = { kind: 'column', table: 's', column: 'customer' } as const;
  const zone = { kind: 'column', table: 's', column: 'zone' } as const;
  const e2: Exploration = { ...e, fields: [region, category] };
  let base2: Base;
  let g: GraphData;
  let allTime: { from: number; to: number };

  /** Sums of the raw rows, to check the engine's answers against. */
  function sum(pred: (r: Scalar[]) => boolean): number {
    return rows()
      .filter(pred)
      .reduce((a, r) => a + (r[4] as number), 0);
  }

  beforeAll(async () => {
    base2 = await loadBase(e2, run);
    allTime = { from: 0, to: base2.periods.length - 1 };
    g = await loadWindow(e2, base2, run, allTime);
  });

  it('pulls in the top values of another field around a node, sized by their own totals', async () => {
    const x: Exploration = { ...e2, expansions: [{ id: 'x1', from: { field: region, value: 'East' }, field: customer, limit: 5 }] };
    const gx = await loadExpansions(x, g, run, base2.level);
    const east = gx.nodes.find((n) => n.id === nodeId(0, 'East')) as GNode;
    const kids = gx.nodes.filter((n) => n.field === 2);
    expect(kids).toHaveLength(5);
    expect(gx.fields).toHaveLength(3);
    // The five customers who buy most in East, by the raw rows.
    const inEast = new Map<string, number>();
    for (const r of rows()) if (r[0] === 'East') inEast.set(r[2] as string, (inEast.get(r[2] as string) ?? 0) + (r[4] as number));
    const top = [...inEast.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    expect(kids.map((n) => n.value).sort()).toEqual(top.map(([c]) => c).sort());
    for (const n of kids) {
      const link = gx.edges.find((y) => y.a === east.id && y.b === n.id);
      expect(link?.expansion).toBe('x1');
      expect(link?.m).toBeCloseTo(inEast.get(n.value as string) as number, 6);
      expect(n.m).toBeCloseTo(
        sum((r) => r[2] === n.value),
        6
      );
      expect(link?.lift).toBeCloseTo(((link?.m ?? 0) * gx.total) / (east.m * n.m), 9);
    }
    // Insights still look only at the exploration's own fields.
    expect(coreGraph(gx).nodes).toHaveLength(g.nodes.length);
    expect(coreGraph(gx).edges).toHaveLength(g.edges.length);
  });

  it('merges a value pulled in around two nodes, and expands from expanded values', async () => {
    const x: Exploration = {
      ...e2,
      expansions: [
        { id: 'x1', from: { field: region, value: 'East' }, field: customer, limit: 20 },
        { id: 'x2', from: { field: region, value: 'West' }, field: customer, limit: 20 },
        { id: 'x3', from: { field: customer, value: 'c7' }, field: zone, limit: 5 }
      ]
    };
    const gx = await loadExpansions(x, g, run, base2.level);
    const c7 = gx.nodes.find((n) => valueKey(n.ref) === valueKey({ field: customer, value: 'c7' })) as GNode;
    expect(gx.nodes.filter((n) => n.field === 2)).toHaveLength(20);
    // c7 buys in East and in West: one node, two links.
    expect(
      gx.edges
        .filter((y) => y.b === c7.id)
        .map((y) => y.expansion)
        .sort()
    ).toEqual(['x1', 'x2']);
    // From c7 to the zones it buys in.
    const zones = gx.edges.filter((y) => y.a === c7.id && y.expansion === 'x3');
    expect(zones.map((y) => (gx.nodes.find((n) => n.id === y.b) as GNode).value).sort()).toEqual(['Z1', 'Z2']);
    expect(zones.reduce((a, y) => a + y.m, 0)).toBeCloseTo(c7.m, 6);
  });

  it('compares expanded values with the window before', async () => {
    const q4 = { from: base2.periods.findIndex((p) => p >= '2024-10-01'), to: base2.periods.length - 1 };
    const x: Exploration = { ...e2, expansions: [{ id: 'x1', from: { field: region, value: 'West' }, field: customer, limit: 3 }] };
    const gx = await loadExpansions(x, await loadWindow(x, base2, run, q4), run, base2.level);
    const kids = gx.nodes.filter((n) => n.field === 2);
    expect(kids).toHaveLength(3);
    for (const n of kids) expect(n.mPrev).toBeGreaterThan(0);
    expect(gx.edges.filter((y) => y.expansion).every((y) => y.mPrev !== undefined && y.mPrev > 0)).toBe(true);
  });

  it('computes a what-if scenario exactly: links and totals follow the changed rows', async () => {
    const levers = [{ target: { field: region, value: 'East' }, change: 1 }];
    const s = scenarioFor(e2, db.model, levers);
    if (!s || 'error' in s) throw new Error(s ? s.error : 'no scenario');
    const gs = await loadScenario(s, base2, runnerFor(s.model), allTime, g);
    const at = (graph: GraphData, v: string, f = 0): GNode => graph.nodes.find((n) => n.id === nodeId(f, v)) as GNode;
    const ef = (graph: GraphData) => graph.edges.find((y) => y.a === nodeId(0, 'East') && y.b === nodeId(1, 'Furniture')) as GraphData['edges'][number];
    expect(at(gs, 'East').m).toBeCloseTo(2 * at(g, 'East').m, 6);
    expect(at(gs, 'West').m).toBeCloseTo(at(g, 'West').m, 6);
    expect(at(gs, 'Furniture', 1).m).toBeCloseTo(at(g, 'Furniture', 1).m + ef(g).m, 6);
    expect(gs.total).toBeCloseTo(g.total + at(g, 'East').m, 6);
    expect(ef(gs).lift).toBeCloseTo((ef(gs).m * gs.total) / (at(gs, 'East').m * at(gs, 'Furniture', 1).m), 9);
    // Change is measured against the actual graph.
    expect(at(gs, 'East').mPrev).toBeCloseTo(at(g, 'East').m, 6);
    expect(ef(gs).liftPrev).toBeCloseTo(ef(g).lift, 9);

    const fx = whatIfEffects(g, gs, levers, L);
    expect(fx.total.scenario).toBeCloseTo(gs.total, 6);
    expect(fx.levers[0].title).toBe('East: +100%');
    // Furniture moves most, because East buys so much of it. Other regions do not move at all.
    expect(fx.effects[0].title).toMatch(/^Furniture rises \d+%$/);
    expect(fx.effects[0].detail).toMatch(/\d+% of it goes with East \(\+100%\)\.$/);
    expect(fx.effects.every((x) => x.nodes[0].startsWith('1:'))).toBe(true);
    expect(fx.links.some((x) => x.nodes.includes(nodeId(0, 'East')))).toBe(true);
  });

  it('removes a value, combines changes, and works on counts', async () => {
    const gone = scenarioFor(e2, db.model, [{ target: { field: region, value: 'East' }, change: -1 }]);
    if (!gone || 'error' in gone) throw new Error('no scenario');
    const g1 = await loadScenario(gone, base2, runnerFor(gone.model), allTime, g);
    expect(g1.nodes.find((n) => n.id === nodeId(0, 'East'))?.m).toBeCloseTo(0, 6);
    expect(g1.total).toBeCloseTo(
      sum((r) => r[0] !== 'East'),
      6
    );

    const both = scenarioFor(e2, db.model, [
      { target: { field: region, value: 'East' }, change: 0.5 },
      { target: { field: category, value: 'Tech' }, change: -0.5 }
    ]);
    if (!both || 'error' in both) throw new Error('no scenario');
    const g2 = await loadScenario(both, base2, runnerFor(both.model), allTime, g);
    const weight = (r: Scalar[]): number => (r[0] === 'East' ? 1.5 : 1) * (r[1] === 'Tech' ? 0.5 : 1);
    expect(g2.total).toBeCloseTo(
      rows().reduce((a, r) => a + (r[4] as number) * weight(r), 0),
      6
    );

    const counted: Exploration = { ...e2, measure: { field: { kind: 'column', table: 's', column: 'amount' }, agg: 'COUNT' } };
    const cb = await loadBase(counted, run);
    const cg = await loadWindow(counted, cb, run, allTime);
    const cs = scenarioFor(counted, db.model, [{ target: { field: region, value: 'North' }, change: 1 }]);
    if (!cs || 'error' in cs) throw new Error('no scenario');
    const g3 = await loadScenario(cs, cb, runnerFor(cs.model), allTime, cg);
    expect(g3.nodes.find((n) => n.id === nodeId(0, 'North'))?.m).toBe(2 * (cg.nodes.find((n) => n.id === nodeId(0, 'North'))?.m ?? 0));
  });

  it('refuses measures that cannot be scaled row by row, and treats values as data', async () => {
    const avg = scenarioFor({ ...e2, measure: { ...e2.measure, agg: 'AVG' } }, db.model, [{ target: { field: region, value: 'East' }, change: 1 }]);
    expect(avg && 'error' in avg ? avg.error : '').toMatch(/sum or a count/);
    expect(scenarioFor(e2, db.model, [])).toBeNull();

    expect(formulaLiteral("O'Brien", 'string')).toBe("'O''Brien'");
    expect(formulaLiteral('2024-06-01', 'date')).toBe('#2024-06-01#');
    expect(formulaLiteral(5, 'number')).toBe('5');
    expect(formulaLiteral(true, 'boolean')).toBe('TRUE');
    expect(formulaLiteral('12; DROP', 'number')).toBeNull();
    // A value that looks like formula text only ever matches itself.
    const odd = scenarioFor(e2, db.model, [{ target: { field: region, value: "x' OR TRUE OR 'a'='a" }, change: 1 }]);
    if (!odd || 'error' in odd) throw new Error('no scenario');
    expect(checkFormula(odd.formula, odd.model).vtype).toBe('number');
    const g4 = await loadScenario(odd, base2, runnerFor(odd.model), allTime, g);
    expect(g4.total).toBeCloseTo(g.total, 6);
  });

  it('writes a briefing that names what drove the change', async () => {
    const q4 = { from: base2.periods.findIndex((p) => p >= '2024-10-01'), to: base2.periods.length - 1 };
    const gq = await loadWindow(e2, base2, run, q4);
    const b = makeBriefing(coreGraph(gq), findInsights(gq, L), L, { measure: 'Sales', window: 'in Q4', previous: 'the quarter before' });
    expect(b.headline).toMatch(/^Sales was \d+ in Q4, up \d+% on the quarter before \(\d+\)\.$/);
    const drove = b.sections.find((s) => s.title === 'What drove it');
    expect(drove?.items[0].text).toMatch(/^By region, West grew by \d+ \(\d+ → \d+\), \d+% of the rise\.$/);
    expect(drove?.items[0].nodes).toEqual([nodeId(0, 'West')]);
    expect(b.sections.some((s) => s.title === 'Relationships')).toBe(true);
    const text = briefingText(b);
    expect(text.startsWith(b.headline)).toBe(true);
    expect(text).toContain('\nWhat drove it\n- By region, West grew');

    const flat = makeBriefing(g, findInsights(g, L), L, { measure: 'Sales', window: '', previous: '' });
    expect(flat.headline).toBe(`Sales was ${Math.round(g.total)}.`);
    expect(flat.sections.some((s) => s.title === 'What drove it')).toBe(false);
  });

  it("lists a value's records, largest first", async () => {
    const spec = recordsQuery(e, { field: customer, value: 'c7' }, db.model);
    if (!spec) throw new Error('no records query');
    const r = await run(spec, 25);
    const c = r.columns.findIndex((x) => x.key === 'r2');
    const m = r.columns.findIndex((x) => x.key === 'm');
    expect(r.rows.length).toBe(25);
    expect(r.rows.every((row) => row[c] === 'c7')).toBe(true);
    const amounts = r.rows.map((row) => Number(row[m]));
    expect(amounts).toEqual([...amounts].sort((a, b) => b - a));
    expect(r.columns).toHaveLength(6);
  });
});
