// Explore's full graph: every record of every type (up to a limit per type) and every link between them
// along the links that are on, loaded in a few grouped queries rather than one dive at a time.
// The records view's filters (graphFilter.ts) then narrow what is drawn. See docs/EXPLORE.md.
import type { Runner } from '../explore/graph';
import type { Scalar } from '../types';
import {
  bridgeColumns,
  count,
  countItem,
  dimItem,
  labelOf,
  listRecords,
  nodeId,
  spec,
  type LinkType,
  type NodeRef,
  type ObjectType,
  type Ontology
} from './ontology';

/** Records loaded per type, unless asked otherwise. */
export const FULL_PER_TYPE = 1000;
/** Links drawn at most, so a link that pairs everything with everything cannot freeze the graph. */
export const FULL_EDGE_LIMIT = 40_000;
/** Rows read per query that maps records to the values their links join on. */
const ROW_LIMIT = 200_000;

export interface FullNode {
  id: string;
  ref: NodeRef;
  label: string;
}

export interface FullEdge {
  link: string;
  /** Node ids. */
  a: string;
  b: string;
  /** Details of a link through a joining table, as in a dive. */
  props?: Record<string, Scalar>;
  rows?: number;
}

export interface FullGraph {
  nodes: FullNode[];
  edges: FullEdge[];
  /** Per type: records loaded and records there are (after the type's filters). */
  types: { type: string; loaded: number; total: number }[];
  /** Whether links were left out because there were more than FULL_EDGE_LIMIT. */
  edgesTruncated: boolean;
}

/**
 * The types drawn as records: every record type except joining tables whose rows already are the
 * details of a link that is on (applications between candidates and job orders).
 */
export function fullGraphTypes(o: Ontology): ObjectType[] {
  const bridges = new Set(o.links.filter((l) => l.on && l.kind === 'via').map((l) => l.bridge));
  return o.recordTypes.filter((t) => !bridges.has(t.id));
}

const k = (v: Scalar): string => JSON.stringify(v);

/**
 * `extra`: per type, keys of records to load besides the first `perType` (the ones a search found
 * among records past the limit), so they are drawn with their links.
 */
export async function loadFullGraph(o: Ontology, run: Runner, perType = FULL_PER_TYPE, extra: Record<string, Scalar[]> = {}): Promise<FullGraph> {
  const types = fullGraphTypes(o);
  const shown = new Set(types.map((t) => t.id));
  const loaded = await Promise.all(
    types.map(async (t) => {
      const more = extra[t.id] ?? [];
      const [list, total, added] = await Promise.all([
        listRecords(o, run, t.id, perType),
        count(run, t.id, t.key, o.filters(t.id)),
        more.length ? listRecords(o, run, t.id, more.length, more) : Promise.resolve({ items: [] })
      ]);
      const seen = new Set(list.items.map((it) => k(it.key)));
      return { t, items: [...list.items, ...added.items.filter((it) => !seen.has(k(it.key)))], total };
    })
  );

  const nodes: FullNode[] = [];
  /** Per type, the loaded records' keys by their JSON. */
  const keys = new Map<string, Map<string, Scalar>>();
  for (const { t, items } of loaded) {
    const m = new Map<string, Scalar>();
    for (const it of items) {
      const ref: NodeRef = { kind: 'record', type: t.id, key: it.key };
      m.set(k(it.key), it.key);
      nodes.push({ id: nodeId(ref), ref, label: it.label });
    }
    keys.set(t.id, m);
  }

  // For a type and a column: which loaded records have each value. Queried once per pair.
  const maps = new Map<string, Promise<Map<string, Scalar[]>>>();
  const byValue = (typeId: string, column: string): Promise<Map<string, Scalar[]>> => {
    const id = `${typeId}\u0000${column}`;
    let p = maps.get(id);
    if (!p) {
      p = (async () => {
        const t = o.type(typeId);
        const mine = keys.get(typeId);
        const out = new Map<string, Scalar[]>();
        if (!t || !mine) return out;
        if (column === t.key) {
          for (const [json, key] of mine) out.set(json, [key]);
          return out;
        }
        const r = await run(spec([dimItem('k', t.id, t.key), dimItem('v', t.id, column)], [countItem(t.id, t.key, 'COUNT')], o.filters(t.id)), ROW_LIMIT);
        for (const [key, v] of r.rows) {
          if (v === null || v === undefined || !mine.has(k(key))) continue;
          const list = out.get(k(v));
          if (list) list.push(key);
          else out.set(k(v), [key]);
        }
        return out;
      })();
      maps.set(id, p);
    }
    return p;
  };

  const edges = new Map<string, FullEdge>();
  let edgesTruncated = false;
  const add = (link: LinkType, a: string, b: string, props?: Record<string, Scalar>, rows?: number): void => {
    if (a === b) return;
    const id = `${link.id}|${a < b ? `${a}|${b}` : `${b}|${a}`}`;
    const hit = edges.get(id);
    if (hit) {
      if (rows) hit.rows = (hit.rows ?? 0) + rows;
      return;
    }
    if (edges.size >= FULL_EDGE_LIMIT) {
      edgesTruncated = true;
      return;
    }
    edges.set(id, { link: link.id, a, b, ...(props ? { props } : {}), ...(rows ? { rows } : {}) });
  };
  const rid = (type: string, key: Scalar): string => nodeId({ kind: 'record', type, key });
  const valueNodes = new Map<string, FullNode>();

  for (const l of o.links.filter((x) => x.on)) {
    if (!shown.has(l.a) || !shown.has(l.b)) continue;
    if (l.kind === 'value') {
      const m = await byValue(l.a, l.aCol);
      for (const [json, recs] of m) {
        const value = JSON.parse(json) as Scalar;
        const ref: NodeRef = { kind: 'value', type: l.a, column: l.aCol, value };
        const vid = nodeId(ref);
        if (!valueNodes.has(vid)) valueNodes.set(vid, { id: vid, ref, label: `${l.aCol}: ${labelOf(value)}` });
        for (const key of recs) add(l, rid(l.a, key), vid);
      }
      continue;
    }
    const [ma, mb] = await Promise.all([byValue(l.a, l.aCol), byValue(l.b, l.bCol)]);
    if (l.kind === 'direct') {
      for (const [v, as] of ma) {
        const bs = mb.get(v);
        if (bs) for (const a of as) for (const b of bs) add(l, rid(l.a, a), rid(l.b, b));
      }
      continue;
    }
    // Through a joining table: one link per pair of records, with the joining row's details.
    const bridge = o.type(l.bridge as string);
    if (!bridge) continue;
    const viaA = l.viaA as string;
    const viaB = l.viaB as string;
    const props = bridgeColumns(o, bridge.id, [viaA, viaB]);
    const r = await run(
      spec(
        [dimItem('a', bridge.id, viaA), dimItem('b', bridge.id, viaB), ...props.map((p, i) => dimItem(`p${i}`, bridge.id, p))],
        [countItem(bridge.id, viaA, 'COUNT')],
        o.filters(bridge.id)
      ),
      ROW_LIMIT
    );
    for (const row of r.rows) {
      const as = ma.get(k(row[0]));
      const bs = mb.get(k(row[1]));
      if (!as || !bs) continue;
      const details = Object.fromEntries(props.map((p, i) => [p, row[i + 2]]));
      const n = Number(row[row.length - 1] ?? 1);
      for (const a of as) for (const b of bs) add(l, rid(l.a, a), rid(l.b, b), details, n);
    }
  }

  return {
    nodes: [...nodes, ...valueNodes.values()],
    edges: [...edges.values()],
    types: loaded.map(({ t, items, total }) => ({ type: t.id, loaded: items.length, total })),
    edgesTruncated
  };
}
