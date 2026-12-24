// Filters for Explore's records graph, the same for the full graph and the explored one: which records
// and links are drawn. Modelled on the graph filters of note apps (Obsidian, Logseq) and graph tools
// (Neo4j Bloom, Gephi): search, types, link types, orphans, a minimum number of links and a local
// graph around one record. What they leave out is dimmed, or hidden; they never change the data.
// See docs/EXPLORE.md.

export interface GraphFilters {
  /** What happens to records and links the filters leave out: dimmed in place, or hidden. */
  rest: 'dim' | 'hide';
  /** Keep records whose name contains this text (case ignored). */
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
}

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
  depth: 1
};

export interface FilterNode {
  id: string;
  type: string;
  kind: 'record' | 'value';
  label: string;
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
    (f.local ? 1 : 0)
  );
}

/**
 * The records and links left after the filters, in their original order. The selected record stays
 * whenever its type is shown, so the panel and the graph never disagree about what is selected.
 */
export function filterGraph<N extends FilterNode, E extends FilterEdge>(
  nodes: N[],
  edges: E[],
  f: GraphFilters,
  selected: string | null = null
): { nodes: N[]; edges: E[] } {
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

  const q = f.search.trim().toLowerCase();
  if (q) {
    const hits = new Set(nodes.filter((n) => keep.has(n.id) && n.label.toLowerCase().includes(q)).map((n) => n.id));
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
