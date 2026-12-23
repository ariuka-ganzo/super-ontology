// Auto-explore: the records graph explores itself. It starts at the records that link to the most
// others and follows every link outward, wave by wave, as someone diving by hand would, until it has
// drawn as many records as asked for. Each wave is a few grouped queries however many records it
// reaches, so it works on tables of hundreds of thousands of rows: only what is drawn is ever read.
// See docs/AUTO-EXPLORE.md.
import type { Runner } from '../explore/graph';
import type { FilterDef, Scalar } from '../types';
import { fullGraphTypes, type FullEdge, type FullNode } from './fullGraph';
import {
  bridgeColumns,
  countItem,
  dimItem,
  isIn,
  labelOf,
  listRecords,
  nodeId,
  spec,
  typeInsights,
  type LinkType,
  type NodeRef,
  type Ontology,
  type Side
} from './ontology';

export interface AutoExploreOptions {
  /** Records to draw at most. */
  budget: number;
  /** Records followed from each record along each link, at most, so one busy record does not take the whole budget. */
  fanout?: number;
  /** Where to start; by default the records of the busiest type that link to the most others. */
  seeds?: { ref: NodeRef; label: string }[];
  /** Set `stopped` to end after the current query. */
  signal?: { stopped: boolean };
}

export interface Wave {
  /** 0 for the starting records. */
  wave: number;
  nodes: FullNode[];
  edges: FullEdge[];
  /** Records drawn so far, this wave included. */
  records: number;
  links: number;
  /** Set on the last wave: why it stopped. */
  done?: 'budget' | 'complete' | 'stopped';
}

export const AUTO_BUDGETS = [500, 1000, 2500, 5000];
const FANOUT = 25;
/** Values per query, so a filter never grows too large. */
const CHUNK = 1000;
const ROW_LIMIT = 50_000;

const json = (v: Scalar): string => JSON.stringify(v);
const chunks = <T>(xs: T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

const distinct = (vals: Scalar[]): Scalar[] => [...new Map(vals.filter((v) => v !== null && v !== undefined).map((v) => [json(v), v])).values()];

interface Reached {
  from: Scalar;
  to: Scalar;
  label: string;
  props?: Record<string, Scalar>;
  rows?: number;
}

/** For records of a type, the values of one of its columns: value → the records that have it. */
async function valuesOf(o: Ontology, run: Runner, typeId: string, keys: Scalar[], column: string): Promise<Map<string, Scalar[]>> {
  const t = o.type(typeId);
  const out = new Map<string, Scalar[]>();
  if (!t) return out;
  if (column === t.key) {
    for (const k of keys) out.set(json(k), [k]);
    return out;
  }
  const results = await Promise.all(
    chunks(keys, CHUNK).map((part) =>
      run(
        spec([dimItem('k', t.id, t.key), dimItem('v', t.id, column)], [countItem(t.id, t.key, 'COUNT')], [isIn('k', t.id, t.key, part), ...o.filters(t.id)]),
        ROW_LIMIT
      )
    )
  );
  for (const r of results) {
    for (const [k, v] of r.rows) {
      if (v === null || v === undefined) continue;
      const list = out.get(json(v));
      if (list) list.push(k);
      else out.set(json(v), [k]);
    }
  }
  return out;
}

/** Records of `other` whose `column` has one of the values, with their key and name. */
async function recordsWith(
  o: Ontology,
  run: Runner,
  typeId: string,
  column: string,
  values: Scalar[],
  /** Look records up by this column instead (their key, when only those already drawn matter). */
  by = column
): Promise<{ key: Scalar; label: string; value: Scalar }[]> {
  const t = o.type(typeId);
  if (!t) return [];
  const out: { key: Scalar; label: string; value: Scalar }[] = [];
  const cols = [dimItem('k', t.id, t.key), dimItem('l', t.id, t.label), dimItem('v', t.id, column)];
  const results = await Promise.all(
    chunks(values, CHUNK).map((part) => {
      const filters: FilterDef[] = [isIn('v', t.id, by, part), ...o.filters(t.id)];
      return run(spec(cols, [countItem(t.id, t.key, 'COUNT')], filters), ROW_LIMIT);
    })
  );
  for (const r of results) for (const [k, l, v] of r.rows) if (k !== null && k !== undefined) out.push({ key: k, label: labelOf(l), value: v });
  return out;
}

/**
 * Everything one side of a link reaches from some records of a type, in a few queries. With `only`, just
 * the records with those keys: a busy store then costs its links to what is drawn, not its every order.
 */
async function reach(o: Ontology, run: Runner, typeId: string, keys: Scalar[], link: LinkType, s: Side, only?: Scalar[]): Promise<Reached[]> {
  if (only && !only.length) return [];
  const from = await valuesOf(o, run, typeId, keys, s.fromCol);
  if (!from.size) return [];
  const values = [...from.keys()].map((v) => JSON.parse(v) as Scalar);
  const out: Reached[] = [];
  if (link.kind === 'direct') {
    const others = only ? recordsWith(o, run, s.other, s.toCol, only, o.type(s.other)?.key) : recordsWith(o, run, s.other, s.toCol, values);
    for (const r of await others) for (const f of from.get(json(r.value)) ?? []) out.push({ from: f, to: r.key, label: r.label });
    return out;
  }
  // Through a joining table: its rows for these records, then the records they point at.
  const bridge = link.bridge as string;
  const viaFrom = s.viaFrom as string;
  const viaTo = s.viaTo as string;
  const props = bridgeColumns(o, bridge, [viaFrom, viaTo]);
  const pairs = new Map<string, { from: Scalar; to: Scalar; props: Record<string, Scalar>; rows: number }>();
  // The records already drawn, when only those matter, and the values the joining table knows them by.
  const drawn = only ? await recordsWith(o, run, s.other, s.toCol, only, o.type(s.other)?.key) : null;
  const toDrawn = drawn ? [isIn('b', bridge, viaTo, distinct(drawn.map((r) => r.value)))] : [];
  const results = await Promise.all(
    chunks(values, CHUNK).map((part) =>
      run(
        spec(
          [dimItem('a', bridge, viaFrom), dimItem('b', bridge, viaTo), ...props.map((p, i) => dimItem(`p${i}`, bridge, p))],
          [countItem(bridge, viaFrom, 'COUNT')],
          [isIn('a', bridge, viaFrom, part), ...toDrawn, ...o.filters(bridge)]
        ),
        ROW_LIMIT
      )
    )
  );
  for (const r of results) {
    for (const row of r.rows) {
      if (row[0] === null || row[1] === null) continue;
      const id = `${json(row[0])}|${json(row[1])}`;
      const n = Number(row[row.length - 1] ?? 1);
      const hit = pairs.get(id);
      if (hit) hit.rows += n;
      else pairs.set(id, { from: row[0], to: row[1], props: Object.fromEntries(props.map((p, i) => [p, row[i + 2]])), rows: n });
    }
  }
  const byValue = new Map<string, { key: Scalar; label: string }[]>();
  for (const r of drawn ?? (await recordsWith(o, run, s.other, s.toCol, distinct([...pairs.values()].map((p) => p.to))))) {
    const list = byValue.get(json(r.value));
    if (list) list.push(r);
    else byValue.set(json(r.value), [r]);
  }
  for (const p of pairs.values())
    for (const f of from.get(json(p.from)) ?? [])
      for (const r of byValue.get(json(p.to)) ?? []) out.push({ from: f, to: r.key, label: r.label, props: p.props, rows: p.rows });
  return out;
}

/** The type to start from: the one with the most links that are on. */
export function startType(o: Ontology): string | null {
  const types = fullGraphTypes(o);
  const shown = new Set(types.map((t) => t.id));
  const degree = (id: string): number => o.linksOf(id).filter((l) => l.on && l.kind !== 'value' && o.sides(l, id).some((s) => shown.has(s.other))).length;
  const ranked = [...types].sort((a, b) => degree(b.id) - degree(a.id) || a.index - b.index);
  return ranked[0] && degree(ranked[0].id) > 0 ? ranked[0].id : (ranked[0]?.id ?? null);
}

/** Explores the records graph outward from its busiest records, one wave at a time. */
export async function* autoExplore(o: Ontology, run: Runner, opts: AutoExploreOptions): AsyncGenerator<Wave> {
  const budget = Math.max(1, opts.budget);
  const fanout = opts.fanout ?? FANOUT;
  const shown = new Set(fullGraphTypes(o).map((t) => t.id));
  const known = new Map<string, FullNode>();
  const edges = new Set<string>();
  const stopped = (): boolean => !!opts.signal?.stopped;

  let seeds = opts.seeds ?? [];
  if (!seeds.length) {
    const hub = startType(o);
    if (!hub) return;
    const lead = (await typeInsights(o, run, hub)).leaders[0];
    const items = lead?.items.length ? lead.items : (await listRecords(o, run, hub, 5)).items;
    seeds = items.slice(0, 5).map((x) => ({ ref: { kind: 'record', type: hub, key: x.key } as NodeRef, label: x.label }));
  }
  const first: FullNode[] = [];
  for (const s of seeds.slice(0, budget)) {
    const id = nodeId(s.ref);
    if (known.has(id)) continue;
    const n = { id, ref: s.ref, label: s.label };
    known.set(id, n);
    first.push(n);
  }
  let frontier = first;
  yield { wave: 0, nodes: first, edges: [], records: known.size, links: 0, ...(stopped() ? { done: 'stopped' as const } : {}) };

  for (let wave = 1; frontier.length && !stopped(); wave++) {
    const nodes: FullNode[] = [];
    const found: FullEdge[] = [];
    const byType = new Map<string, Scalar[]>();
    const add = (m: Map<string, Scalar[]>, ref: NodeRef): void => {
      if (ref.kind !== 'record') return;
      const list = m.get(ref.type);
      if (list) list.push(ref.key);
      else m.set(ref.type, [ref.key]);
    };
    for (const n of frontier) add(byType, n.ref);
    // With the budget spent, only links among the records drawn are left to find.
    const full = known.size >= budget;
    const drawn = new Map<string, Scalar[]>();
    if (full) for (const n of known.values()) add(drawn, n.ref);
    // All of a wave's queries run together; their answers are taken in order, so the graph is the same every time.
    const asked = [...byType].flatMap(([typeId, keys]) =>
      o
        .linksOf(typeId)
        .filter((link) => link.on && link.kind !== 'value')
        .flatMap((link) =>
          o
            .sides(link, typeId)
            .filter((s) => shown.has(s.other))
            .map(async (s) => ({ typeId, link, s, reached: await reach(o, run, typeId, keys, link, s, full ? (drawn.get(s.other) ?? []) : undefined) }))
        )
    );
    for (const { typeId, link, s, reached } of await Promise.all(asked)) {
      const per = new Map<string, number>();
      for (const r of reached) {
        const a = nodeId({ kind: 'record', type: typeId, key: r.from });
        const ref: NodeRef = { kind: 'record', type: s.other, key: r.to };
        const b = nodeId(ref);
        if (a === b) continue;
        if (!known.has(b)) {
          // Each record brings in a limited number of new records, and the budget is never exceeded.
          const taken = per.get(a) ?? 0;
          if (taken >= fanout || known.size >= budget) continue;
          per.set(a, taken + 1);
          const n = { id: b, ref, label: r.label };
          known.set(b, n);
          nodes.push(n);
        }
        const id = `${link.id}|${a < b ? `${a}|${b}` : `${b}|${a}`}`;
        if (edges.has(id)) continue;
        edges.add(id);
        found.push({ link: link.id, a, b, ...(r.props ? { props: r.props } : {}), ...(r.rows ? { rows: r.rows } : {}) });
      }
    }
    frontier = nodes;
    // Once the budget is reached, one more wave adds only the links among the records drawn.
    const done = stopped() ? 'stopped' : !nodes.length ? (known.size >= budget ? 'budget' : 'complete') : undefined;
    yield { wave, nodes, edges: found, records: known.size, links: edges.size, ...(done ? { done } : {}) };
  }
}
