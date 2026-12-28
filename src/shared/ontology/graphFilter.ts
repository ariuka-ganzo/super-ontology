// Filters for Explore's records graph, the same for the full graph and the explored one: which records
// and links are drawn. Modelled on the graph filters of note apps (Obsidian, Logseq) and graph tools
// (Neo4j Bloom, Gephi): search, types, link types, orphans, a minimum number of links and a local
// graph around one record. What they leave out is dimmed, or hidden; they never change the data.
// See docs/EXPLORE.md.

export interface GraphFilters {
  /** What happens to records and links the filters leave out: dimmed in place, or hidden. */
  rest: 'dim' | 'hide';
  /** Keep records whose name or identifier contains this text (case ignored). */
  search: string;
  /** With a search, also keep the records linked to a match. */
  searchNeighbors: boolean;
  /** Record types not drawn. */
  hiddenTypes: string[];
  /** Whether shared values (the "same city" nodes) are drawn. */
  values: boolean;
  /** Link types not drawn. */
  hiddenLinks: string[];
  /** Links by how they turned out ("Hired", "Rejected"), for links whose details say so. */
  outcomes: { good: boolean; bad: boolean; other: boolean };
  /** Whether records with no links drawn are shown. */
  orphans: boolean;
  /** Only records with at least this many links drawn (0 for all). */
  minLinks: number;
  /** Only records within `depth` links of the selected record. */
  local: boolean;
  depth: number;
  /** A path between two records: only what lies on a path from one to the other is kept. */
  pathFrom: string | null;
  pathTo: string | null;
  /** The shortest paths only, or every path up to `pathMax` links long. */
  pathMode: 'shortest' | 'all';
  pathMax: number;
}

export const PATH_MAX_LIMIT = 8;
/** Beyond this many paths, "all paths" shows the ones it found so far and says so. */
export const PATH_LIMIT = 5000;
const PATH_STEPS = 400_000;

export const DEFAULT_FILTERS: GraphFilters = {
  rest: 'dim',
  search: '',
  searchNeighbors: true,
  hiddenTypes: [],
  values: true,
  hiddenLinks: [],
  outcomes: { good: true, bad: true, other: true },
  orphans: true,
  minLinks: 0,
  local: false,
  depth: 1,
  pathFrom: null,
  pathTo: null,
  pathMode: 'shortest',
  pathMax: 4
};

/** Whether the path filter is on: both ends are chosen, and they differ. */
export function pathOn(f: GraphFilters): boolean {
  return !!f.pathFrom && !!f.pathTo && f.pathFrom !== f.pathTo;
}

export interface PathResult {
  found: boolean;
  /** Links on the shortest path (0 when there is none). */
  length: number;
  /** How many paths the graph shows: shortest ones, or all up to the limit. */
  paths: number;
  /** "All paths" stopped at PATH_LIMIT paths, so there are more. */
  capped: boolean;
  /** The longest path drawn, in links. */
  limit: number;
  nodes: Set<string>;
  edges: Set<string>;
}

/** Distances in links from `start` to every record it reaches. */
function distances(adj: Map<string, { edge: string; to: string }[]>, start: string): Map<string, number> {
  const d = new Map([[start, 0]]);
  let ring = [start];
  while (ring.length) {
    const next: string[] = [];
    for (const u of ring)
      for (const { to } of adj.get(u) ?? [])
        if (!d.has(to)) {
          d.set(to, (d.get(u) as number) + 1);
          next.push(to);
        }
    ring = next;
  }
  return d;
}

/**
 * The records and links on paths between two records, links read both ways. "shortest" keeps every
 * shortest path; "all" keeps every path that visits no record twice, up to `max` links (or the
 * shortest length, if that is longer).
 */
export function findPaths(edges: { id: string; a: string; b: string }[], from: string, to: string, mode: 'shortest' | 'all', max: number): PathResult {
  const none: PathResult = { found: false, length: 0, paths: 0, capped: false, limit: 0, nodes: new Set(), edges: new Set() };
  const adj = new Map<string, { edge: string; to: string }[]>();
  const add = (u: string, v: string, edge: string): void => {
    const list = adj.get(u);
    if (list) list.push({ edge, to: v });
    else adj.set(u, [{ edge, to: v }]);
  };
  for (const e of edges) {
    if (e.a === e.b) continue;
    add(e.a, e.b, e.id);
    add(e.b, e.a, e.id);
  }
  const dA = distances(adj, from);
  const length = dA.get(to);
  if (length === undefined || from === to) return none;
  const dB = distances(adj, to);
  const nodes = new Set<string>();
  const kept = new Set<string>();

  if (mode === 'shortest') {
    // A link is on a shortest path when the way to it, it, and the way on add up to the shortest length.
    const ways = new Map([[from, 1]]);
    const order = [...dA.entries()].filter(([n, d]) => d + (dB.get(n) ?? Infinity) === length).sort((x, y) => x[1] - y[1]);
    for (const [u, du] of order) {
      nodes.add(u);
      for (const { edge, to: v } of adj.get(u) ?? [])
        if (dA.get(v) === du + 1 && du + 1 + (dB.get(v) ?? Infinity) === length) {
          kept.add(edge);
          ways.set(v, (ways.get(v) ?? 0) + (ways.get(u) ?? 0));
        }
    }
    return { found: true, length, paths: ways.get(to) ?? 0, capped: false, limit: length, nodes, edges: kept };
  }

  // Every simple path up to the limit, walked depth first; a record is only entered when the rest of
  // the way from it can still fit.
  const limit = Math.max(length, Math.min(PATH_MAX_LIMIT, max));
  const onPath = new Set([from]);
  const stackNodes = [from];
  const stackEdges: string[] = [];
  let paths = 0;
  let steps = 0;
  let capped = false;
  const walk = (u: string): void => {
    for (const { edge, to: v } of adj.get(u) ?? []) {
      if (capped) return;
      if (++steps > PATH_STEPS) {
        capped = true;
        return;
      }
      if (onPath.has(v) || stackEdges.length + 1 + (dB.get(v) ?? Infinity) > limit) continue;
      if (v === to) {
        paths++;
        for (const n of stackNodes) nodes.add(n);
        nodes.add(to);
        for (const x of stackEdges) kept.add(x);
        kept.add(edge);
        if (paths >= PATH_LIMIT) capped = true;
        continue;
      }
      onPath.add(v);
      stackNodes.push(v);
      stackEdges.push(edge);
      walk(v);
      stackEdges.pop();
      stackNodes.pop();
      onPath.delete(v);
    }
  };
  walk(from);
  return { found: true, length, paths, capped, limit, nodes, edges: kept };
}

export interface FilterNode {
  id: string;
  type: string;
  kind: 'record' | 'value';
  label: string;
  /** The record's identifier as text (an employee code), so a search finds it by that too. */
  key?: string;
  /** Every other value of the record, in lower case ("unit: cu100"), so a search finds it by any of them. */
  text?: string;
}

export interface FilterEdge {
  id: string;
  a: string;
  b: string;
  link: string;
  outcome: 'good' | 'bad' | null;
}

/** How many filters differ from the defaults, for the button's badge. */
export function activeFilters(f: GraphFilters): number {
  return (
    (f.search.trim() ? 1 : 0) +
    (f.hiddenTypes.length ? 1 : 0) +
    (f.values ? 0 : 1) +
    (f.hiddenLinks.length ? 1 : 0) +
    (f.outcomes.good && f.outcomes.bad && f.outcomes.other ? 0 : 1) +
    (f.orphans ? 0 : 1) +
    (f.minLinks > 0 ? 1 : 0) +
    (f.local ? 1 : 0) +
    (pathOn(f) ? 1 : 0)
  );
}

/**
 * The records and links left after the filters, in their original order. The selected record stays
 * whenever its type is shown, so the panel and the graph never disagree about what is selected.
 * A path between two records takes over from the search, the local graph and the link counts: it
 * keeps what lies on the paths, through the types and links the other filters leave.
 */
export function filterGraph<N extends FilterNode, E extends FilterEdge>(
  nodes: N[],
  edges: E[],
  f: GraphFilters,
  selected: string | null = null
): { nodes: N[]; edges: E[]; path?: PathResult } {
  // Nothing to leave out (the usual case, and every step of an auto-explore).
  if (activeFilters(f) === 0) return { nodes, edges };
  const hiddenTypes = new Set(f.hiddenTypes);
  const hiddenLinks = new Set(f.hiddenLinks);
  let keep = new Set(nodes.filter((n) => (n.kind === 'value' ? f.values && !hiddenTypes.has(n.type) : !hiddenTypes.has(n.type))).map((n) => n.id));
  const outcomeOk = (e: E): boolean => (e.outcome === 'good' ? f.outcomes.good : e.outcome === 'bad' ? f.outcomes.bad : f.outcomes.other);
  let es = edges.filter((e) => !hiddenLinks.has(e.link) && outcomeOk(e) && keep.has(e.a) && keep.has(e.b));
  const pinned = selected && keep.has(selected) ? selected : null;

  const neighbours = (ids: Set<string>): Set<string> => {
    const out = new Set(ids);
    for (const e of es) {
      if (ids.has(e.a)) out.add(e.b);
      if (ids.has(e.b)) out.add(e.a);
    }
    return out;
  };
  const restrict = (ids: Set<string>): void => {
    keep = ids;
    es = es.filter((e) => keep.has(e.a) && keep.has(e.b));
  };

  if (pathOn(f)) {
    const from = f.pathFrom as string;
    const to = f.pathTo as string;
    const path = findPaths(keep.has(from) && keep.has(to) ? es : [], from, to, f.pathMode, f.pathMax);
    // With no path, the two records still show, so it is clear which they are.
    const ids = path.found ? path.nodes : new Set([from, to].filter((x) => keep.has(x)));
    return { nodes: nodes.filter((n) => ids.has(n.id)), edges: es.filter((e) => path.edges.has(e.id)), path };
  }

  const q = f.search.trim().toLowerCase();
  if (q) {
    const hits = new Set(
      nodes.filter((n) => keep.has(n.id) && (n.label.toLowerCase().includes(q) || !!n.key?.toLowerCase().includes(q) || !!n.text?.includes(q))).map((n) => n.id)
    );
    if (pinned) hits.add(pinned);
    restrict(f.searchNeighbors ? neighbours(hits) : hits);
  }

  if (f.local && pinned) {
    let ring = new Set([pinned]);
    for (let d = 0; d < Math.max(1, f.depth); d++) ring = neighbours(ring);
    restrict(ring);
  }

  if (f.minLinks > 0 || !f.orphans) {
    const degree = new Map<string, number>();
    for (const e of es) {
      degree.set(e.a, (degree.get(e.a) ?? 0) + 1);
      degree.set(e.b, (degree.get(e.b) ?? 0) + 1);
    }
    const min = Math.max(f.minLinks, f.orphans ? 0 : 1);
    restrict(new Set([...keep].filter((id) => id === pinned || (degree.get(id) ?? 0) >= min)));
  }

  return { nodes: nodes.filter((n) => keep.has(n.id)), edges: es };
}
