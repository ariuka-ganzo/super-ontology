import { describe, expect, it } from 'vitest';
import { activeFilters, DEFAULT_FILTERS, filterGraph, findPaths, PATH_LIMIT, type FilterEdge, type FilterNode } from '@shared/ontology/graphFilter';

// A - B - D, A - C - D (two shortest paths of 2), A - E - F - D (a longer one), G alone, and a dead end X off B.
const node = (id: string, type = 'person'): FilterNode => ({ id, type, kind: 'record', label: `Name ${id}` });
const edge = (a: string, b: string, link = 'knows'): FilterEdge => ({ id: `${a}-${b}`, a, b, link, outcome: null });
const nodes = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'X'].map((id) => node(id));
const edges = [edge('A', 'B'), edge('B', 'D'), edge('A', 'C'), edge('C', 'D'), edge('A', 'E'), edge('E', 'F'), edge('F', 'D', 'works'), edge('B', 'X')];

describe('paths between two records', () => {
  it('keeps every shortest path and counts them', () => {
    const r = findPaths(edges, 'A', 'D', 'shortest', 4);
    expect(r).toMatchObject({ found: true, length: 2, paths: 2, capped: false });
    expect([...r.nodes].sort()).toEqual(['A', 'B', 'C', 'D']);
    expect([...r.edges].sort()).toEqual(['A-B', 'A-C', 'B-D', 'C-D']);
  });

  it('reads links both ways', () => {
    expect(findPaths(edges, 'D', 'A', 'shortest', 4)).toMatchObject({ found: true, length: 2, paths: 2 });
  });

  it('finds every path up to the limit, and no dead ends', () => {
    const r = findPaths(edges, 'A', 'D', 'all', 3);
    expect(r).toMatchObject({ found: true, length: 2, paths: 3, limit: 3 });
    expect([...r.nodes].sort()).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
    expect(r.nodes.has('X')).toBe(false);
    // Up to 2 links is only the shortest ones.
    expect(findPaths(edges, 'A', 'D', 'all', 2).paths).toBe(2);
  });

  it('takes a limit shorter than the shortest path as the shortest length', () => {
    expect(findPaths(edges, 'A', 'D', 'all', 1)).toMatchObject({ found: true, paths: 2, limit: 2 });
  });

  it('says when there is no path', () => {
    expect(findPaths(edges, 'A', 'G', 'shortest', 4)).toMatchObject({ found: false, paths: 0 });
    expect(findPaths(edges, 'A', 'A', 'all', 4).found).toBe(false);
  });

  it('stops at the path limit on a dense graph', () => {
    // A full graph on 12 records has far more than PATH_LIMIT simple paths of up to 8 links.
    const ids = Array.from({ length: 12 }, (_, i) => `n${i}`);
    const dense = ids.flatMap((a, i) => ids.slice(i + 1).map((b) => edge(a, b)));
    const r = findPaths(dense, 'n0', 'n1', 'all', 8);
    expect(r.capped).toBe(true);
    expect(r.paths).toBeLessThanOrEqual(PATH_LIMIT);
  });
});

describe('the search', () => {
  it('finds a record by its identifier as well as its name', () => {
    const coded = nodes.map((n) => ({ ...n, key: n.id === 'G' ? '2603104' : undefined }));
    const r = filterGraph(coded, edges, { ...DEFAULT_FILTERS, search: '2603104', searchNeighbors: false });
    expect(r.nodes.map((n) => n.id)).toEqual(['G']);
    expect(filterGraph(coded, edges, { ...DEFAULT_FILTERS, search: '260310', searchNeighbors: false }).nodes.map((n) => n.id)).toEqual(['G']);
    expect(filterGraph(coded, edges, { ...DEFAULT_FILTERS, search: 'name g', searchNeighbors: false }).nodes.map((n) => n.id)).toEqual(['G']);
  });

  it('finds a record by any of its other values', () => {
    const withText = nodes.map((n) => ({ ...n, text: n.id === 'G' ? 'unit: cu100\nstore: cu417' : undefined }));
    expect(filterGraph(withText, edges, { ...DEFAULT_FILTERS, search: 'CU100', searchNeighbors: false }).nodes.map((n) => n.id)).toEqual(['G']);
  });
});

describe('the path filter', () => {
  const f = { ...DEFAULT_FILTERS, pathFrom: 'A', pathTo: 'D' };

  it('counts as a filter only with two different ends', () => {
    expect(activeFilters(f)).toBe(1);
    expect(activeFilters({ ...DEFAULT_FILTERS, pathFrom: 'A' })).toBe(0);
    expect(activeFilters({ ...DEFAULT_FILTERS, pathFrom: 'A', pathTo: 'A' })).toBe(0);
  });

  it('keeps only what is on the paths', () => {
    const r = filterGraph(nodes, edges, f);
    expect(r.nodes.map((n) => n.id)).toEqual(['A', 'B', 'C', 'D']);
    expect(r.edges).toHaveLength(4);
    expect(r.path?.paths).toBe(2);
  });

  it('goes through the links the other filters leave', () => {
    const r = filterGraph(nodes, edges, { ...f, pathMode: 'all', pathMax: 3, hiddenLinks: ['works'] });
    // F - D is a "works" link, so the long way round is gone.
    expect(r.path?.paths).toBe(2);
    expect(r.nodes.map((n) => n.id)).not.toContain('E');
  });

  it('ignores the search while a path is shown', () => {
    const r = filterGraph(nodes, edges, { ...f, search: 'Name G' });
    expect(r.nodes.map((n) => n.id)).toEqual(['A', 'B', 'C', 'D']);
  });

  it('still shows the two records when nothing joins them', () => {
    const r = filterGraph(nodes, edges, { ...f, pathTo: 'G' });
    expect(r.path?.found).toBe(false);
    expect(r.nodes.map((n) => n.id)).toEqual(['A', 'G']);
    expect(r.edges).toHaveLength(0);
  });

  it('finds no path when an end is a hidden type', () => {
    const typed = nodes.map((n) => (n.id === 'D' ? { ...n, type: 'place' } : n));
    const r = filterGraph(typed, edges, { ...f, hiddenTypes: ['place'] });
    expect(r.path?.found).toBe(false);
    expect(r.nodes.map((n) => n.id)).toEqual(['A']);
  });
});
