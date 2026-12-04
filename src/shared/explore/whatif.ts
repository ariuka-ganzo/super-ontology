// What-if scenarios for Explore: "what if every row of East changed by +10%?". A scenario re-weights
// rows, so the engine computes it exactly: the measure becomes a calculation that multiplies each row
// by the change of every value the row belongs to, and the graph is rebuilt with that measure. Links,
// shares and lifts then follow from the data itself, not from an estimate. See docs/EXPLORE.md.
import { FormulaError } from '../formula/ast';
import { checkFormula, fieldNode, type VType } from '../formula/check';
import type { Exploration, FieldRef, Lever, Model, Scalar } from '../types';
import { loadExpansions, loadWindow, reloadAmounts, valueKey, type Base, type GEdge, type GNode, type GraphData, type Runner, type TimeWindow } from './graph';
import { pct, times, type Labels } from './insights';

export const WHATIF_CALC_ID = '__whatif';

const esc = (name: string): string => name.replace(/]/g, ']]');

/** A formula reference that resolves to exactly this field. */
export function formulaRef(ref: FieldRef, model: Model): string {
  if (ref.kind === 'calc') {
    const c = model.calcs.find((x) => x.id === ref.id);
    if (!c) throw new FormulaError('A calculation used here no longer exists', 0, 0);
    return `[${esc(c.name)}]`;
  }
  const t = model.tables.find((x) => x.id === ref.table);
  if (!t) throw new FormulaError(`Field ${ref.column} no longer exists`, 0, 0);
  // The table name when no other table shares it, otherwise its id, which formulas also accept.
  const unique = model.tables.filter((x) => x.name.toLowerCase() === t.name.toLowerCase()).length === 1;
  return `[${esc(unique ? t.name : t.id)}].[${esc(ref.column)}]`;
}

const DATE_TEXT = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2})?))?/;

/** A formula literal for a value of a field of type `vtype`, or null when it cannot be written. */
export function formulaLiteral(value: Scalar, vtype: VType): string | null {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
  if (vtype === 'date' || vtype === 'datetime') {
    const m = DATE_TEXT.exec(value);
    return m ? `#${m[1]}${m[2] && vtype === 'datetime' ? ` ${m[2]}` : ''}#` : null;
  }
  if (vtype === 'number') return /^-?\d+(\.\d+)?$/.test(value) ? value : null;
  return `'${value.replace(/'/g, "''")}'`;
}

const factorText = (change: number): string => String(Number((1 + change).toPrecision(12)));

export interface Scenario {
  /** The exploration with its measure replaced by the scenario's. */
  exploration: Exploration;
  /** The model with the scenario's calculation added. Run the scenario's queries against it. */
  model: Model;
  formula: string;
}

/**
 * The scenario for an exploration's levers, or an error saying why it cannot be computed. Only sums and
 * counts can be re-weighted row by row; an average or a distinct count has no meaningful "+10%".
 */
export function scenarioFor(e: Exploration, model: Model, levers: Lever[] = e.whatIf ?? []): Scenario | { error: string } | null {
  if (!levers.length) return null;
  const { agg } = e.measure;
  if (agg !== 'SUM' && agg !== 'COUNT')
    return {
      error: `What-if works when nodes are sized by a sum or a count of rows. This exploration uses ${agg.toLowerCase()}, which cannot be scaled row by row.`
    };
  try {
    const measureNode = fieldNode(e.measure.field, model);
    if (measureNode.level !== 'row')
      return { error: 'What-if needs a measure that adds up row by row, such as a column. This calculation is already an aggregate.' };
    const conditions = levers.map((l) => {
      const ref = formulaRef(l.target.field, model);
      if (l.target.value === null) return `ISNULL(${ref})`;
      const lit = formulaLiteral(l.target.value, fieldNode(l.target.field, model).vtype);
      if (lit === null) throw new FormulaError(`What-if cannot use the value ${String(l.target.value)}`, 0, 0);
      return `${ref} = ${lit}`;
    });
    const factor = conditions.map((c, i) => `(IF ${c} THEN ${factorText(levers[i].change)} ELSE 1 END)`).join(' * ');
    const m = formulaRef(e.measure.field, model);
    const formula = agg === 'SUM' ? `IFNULL(${m}, 0) * ${factor}` : `IF ISNULL(${m}) THEN 0 ELSE ${factor} END`;
    const withCalc: Model = {
      ...model,
      calcs: [...model.calcs.filter((c) => c.id !== WHATIF_CALC_ID), { id: WHATIF_CALC_ID, name: 'What-if scenario', formula }]
    };
    const checked = checkFormula(formula, withCalc, WHATIF_CALC_ID);
    if (checked.level !== 'row' || checked.vtype !== 'number') return { error: 'This what-if scenario cannot be computed for this measure.' };
    return { exploration: { ...e, measure: { field: { kind: 'calc', id: WHATIF_CALC_ID }, agg: 'SUM' } }, model: withCalc, formula };
  } catch (err) {
    if (err instanceof FormulaError) return { error: err.message };
    throw err;
  }
}

/**
 * The graph under a scenario, for the same values as the actual graph. `run` must run queries against
 * `s.model`. Each node's and link's `mPrev`/`liftPrev` hold the actual amounts, so "change" means
 * scenario against actual.
 */
export async function loadScenario(s: Scenario, base: Base, run: Runner, window: TimeWindow | null, actual: GraphData): Promise<GraphData> {
  const e = s.exploration;
  const b = await reloadAmounts(e, base, run);
  const g = await loadWindow(e, b, run, window, false);
  const withExpansions = await loadExpansions(e, { ...g, prevWindow: null, totalPrev: undefined }, run, base.level);
  return againstActual(withExpansions, actual);
}

/** A scenario graph whose `mPrev`, `liftPrev` and `totalPrev` are the actual graph's amounts. */
export function againstActual(s: GraphData, actual: GraphData): GraphData {
  const nodes = new Map(actual.nodes.map((n) => [n.id, n]));
  const edges = new Map(actual.edges.map((x) => [x.id, x]));
  return {
    ...s,
    totalPrev: actual.total,
    prevWindow: null,
    nodes: s.nodes.map((n) => ({ ...n, mPrev: nodes.get(n.id)?.m ?? 0 })),
    edges: s.edges.map((x) => {
      const a = edges.get(x.id);
      const y: GEdge = { ...x, mPrev: a?.m ?? 0 };
      if (a && a.lift > 0) y.liftPrev = a.lift;
      else delete y.liftPrev;
      return y;
    })
  };
}

export interface Effect {
  id: string;
  title: string;
  detail: string;
  nodes: string[];
  edges: string[];
}

export interface WhatIfEffects {
  total: { actual: number; scenario: number };
  /** The changed values themselves. */
  levers: Effect[];
  /** Other values, largest change first. */
  effects: Effect[];
  /** Links whose strength changes most. */
  links: Effect[];
}

const signed = (v: number, f: (x: number) => string): string => `${v >= 0 ? '+' : '−'}${f(Math.abs(v))}`;

/**
 * What a scenario changes, explained: for each value, its actual and scenario amount and the share of
 * it that goes with the changed values (which is why it moves).
 */
export function whatIfEffects(actual: GraphData, scenario: GraphData, levers: Lever[], L: Labels, limit = 10): WhatIfEffects {
  const byKey = new Map(actual.nodes.map((n) => [valueKey(n.ref), n]));
  const byId = new Map(actual.nodes.map((n) => [n.id, n]));
  const after = new Map(scenario.nodes.map((n) => [n.id, n]));
  const leverIds = new Set<string>();
  const leverOut: Effect[] = levers.map((l, k) => {
    const n = byKey.get(valueKey(l.target));
    const name = n ? L.node(n) : l.target.value === null ? '(blank)' : String(l.target.value);
    if (!n)
      return {
        id: `lv:${k}`,
        title: `${name}: ${signed(l.change, pct)}`,
        detail: 'Not among the values shown, but its rows are changed everywhere.',
        nodes: [],
        edges: []
      };
    leverIds.add(n.id);
    const now = after.get(n.id)?.m ?? n.m;
    return { id: `lv:${k}`, title: `${name}: ${signed(l.change, pct)}`, detail: `${L.amount(n.m)} → ${L.amount(now)}`, nodes: [n.id], edges: [] };
  });

  const T = actual.total;
  const changes: { effect: Effect; size: number }[] = [];
  for (const n of actual.nodes) {
    if (leverIds.has(n.id)) continue;
    const now = after.get(n.id)?.m ?? n.m;
    const d = now - n.m;
    if (Math.abs(d) <= Math.max(1e-9, Math.abs(T) * 0.0005)) continue;
    // Why it moves: the part of it that goes with each changed value.
    const why = actual.edges
      .filter((x) => (x.a === n.id && leverIds.has(x.b)) || (x.b === n.id && leverIds.has(x.a)))
      .sort((x, y) => y.m - x.m)
      .slice(0, 2)
      .map((x) => {
        const other = byId.get(x.a === n.id ? x.b : x.a) as GNode;
        const lever = levers.find((l) => valueKey(l.target) === valueKey(other.ref)) as Lever;
        return { text: `${pct(n.m > 0 ? x.m / n.m : 0)} of it goes with ${L.node(other)} (${signed(lever.change, pct)})`, edge: x.id, node: other.id };
      });
    changes.push({
      effect: {
        id: `ef:${n.id}`,
        title: n.m > 0 ? `${L.node(n)} ${d > 0 ? 'rises' : 'falls'} ${pct(Math.abs(d) / n.m)}` : `${L.node(n)} ${d > 0 ? 'appears' : 'falls'}`,
        detail: `${L.amount(n.m)} → ${L.amount(now)}. ${why.length ? `${why.map((w) => w.text).join('; ')}.` : 'It shares rows with the changed values.'}`,
        nodes: [n.id, ...why.map((w) => w.node)],
        edges: why.map((w) => w.edge)
      },
      size: Math.abs(d)
    });
  }
  changes.sort((a, b) => b.size - a.size);

  const nodeName = (id: string): string => {
    const n = byId.get(id);
    return n ? L.node(n) : '?';
  };
  const links = scenario.edges
    .filter((x) => x.liftPrev !== undefined && x.liftPrev > 0 && x.lift > 0 && x.share >= 0.005)
    .map((x) => ({ x, shift: Math.log(x.lift / (x.liftPrev as number)) }))
    .filter(({ shift }) => Math.abs(shift) >= Math.log(1.1))
    .sort((p, q) => Math.abs(q.shift) * Math.sqrt(q.x.share) - Math.abs(p.shift) * Math.sqrt(p.x.share))
    .slice(0, 4)
    .map(({ x, shift }) => ({
      id: `el:${x.id}`,
      title: `The link between ${nodeName(x.a)} and ${nodeName(x.b)} ${shift > 0 ? 'strengthens' : 'weakens'}`,
      detail: `They would go together ${times(x.lift)} the expected amount, against ${times(x.liftPrev as number)} now.`,
      nodes: [x.a, x.b],
      edges: [x.id]
    }));

  return {
    total: { actual: T, scenario: scenario.total },
    levers: leverOut,
    effects: changes.slice(0, limit).map((c) => c.effect),
    links
  };
}
