import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Engine } from '../../src/main/engine/engine';
import { loadProject } from '../../src/main/project/project';
import type { Runner } from '@shared/explore/graph';
import { fullGraphTypes, loadFullGraph } from '@shared/ontology/fullGraph';
import { activeFilters, DEFAULT_FILTERS, filterGraph, type FilterEdge, type FilterNode, type GraphFilters } from '@shared/ontology/graphFilter';
import { listRecords, nodeId, Ontology } from '@shared/ontology/ontology';
import type { Project } from '@shared/types';

// A small graph: two candidates applied to one job; Ann was hired, Bob rejected; Cat applied nowhere.
// The job belongs to a client; a city value links Ann and Cat.
const N = (id: string, type: string, label: string, kind: 'record' | 'value' = 'record'): FilterNode => ({ id, type, kind, label });
const E = (id: string, a: string, b: string, link: string, outcome: FilterEdge['outcome'] = null): FilterEdge => ({ id, a, b, link, outcome });
const nodes = [
  N('ann', 'cand', 'Ann Lee'),
  N('bob', 'cand', 'Bob Stone'),
  N('cat', 'cand', 'Cat Moss'),
  N('job', 'job', 'Nurse'),
  N('acme', 'client', 'Acme'),
  N('city', 'cand', 'city: Leeds', 'value')
];
const edges = [
  E('e1', 'ann', 'job', 'applied', 'good'),
  E('e2', 'bob', 'job', 'applied', 'bad'),
  E('e3', 'job', 'acme', 'owns'),
  E('e4', 'ann', 'city', 'city'),
  E('e5', 'cat', 'city', 'city')
];
const ids = (r: { nodes: FilterNode[] }): string[] => r.nodes.map((n) => n.id);
const run = (f: Partial<GraphFilters>, selected: string | null = null): { nodes: FilterNode[]; edges: FilterEdge[] } =>
  filterGraph(nodes, edges, { ...DEFAULT_FILTERS, ...f }, selected);

describe('graph filters', () => {
  it('change nothing by default', () => {
    expect(ids(run({}))).toEqual(ids({ nodes }));
    expect(run({}).edges).toHaveLength(5);
    expect(activeFilters(DEFAULT_FILTERS)).toBe(0);
  });

  it('hide types, shared values and link types, with the links that touch them', () => {
    expect(ids(run({ hiddenTypes: ['client'] }))).not.toContain('acme');
    expect(run({ hiddenTypes: ['client'] }).edges.map((e) => e.id)).not.toContain('e3');
    expect(ids(run({ values: false }))).not.toContain('city');
    expect(run({ hiddenLinks: ['applied'] }).edges.map((e) => e.id)).toEqual(['e3', 'e4', 'e5']);
    expect(activeFilters({ ...DEFAULT_FILTERS, hiddenTypes: ['client'], values: false })).toBe(2);
  });

  it('keep the links by how they turned out', () => {
    const r = run({ outcomes: { good: true, bad: false, other: false } });
    expect(r.edges.map((e) => e.id)).toEqual(['e1']);
  });

  it('search by name, with or without what the matches link to', () => {
    expect(ids(run({ search: 'ann', searchNeighbors: false }))).toEqual(['ann']);
    expect(ids(run({ search: 'ANN' }))).toEqual(['ann', 'job', 'city']);
  });

  it('hide orphans and records with few links', () => {
    expect(ids(run({ hiddenLinks: ['city'], orphans: false }))).toEqual(['ann', 'bob', 'job', 'acme']);
    expect(ids(run({ minLinks: 2 }))).toEqual(['ann', 'job', 'city']);
  });

  it('show a local graph around the selected record, to a depth', () => {
    expect(ids(run({ local: true, depth: 1 }, 'bob'))).toEqual(['bob', 'job']);
    expect(ids(run({ local: true, depth: 2 }, 'bob'))).toEqual(['ann', 'bob', 'job', 'acme']);
    // Without a selection there is nothing to centre on, so the filter waits.
    expect(ids(run({ local: true }))).toHaveLength(6);
  });

  it('keep the selected record even when another filter would hide it', () => {
    expect(ids(run({ search: 'acme', searchNeighbors: false }, 'cat'))).toEqual(['cat', 'acme']);
    expect(ids(run({ minLinks: 3 }, 'cat'))).toEqual(['cat', 'job']);
    expect(ids(run({ minLinks: 4 }, 'cat'))).toEqual(['cat']);
    // Unless its type is hidden.
    expect(ids(run({ hiddenTypes: ['cand'] }, 'cat'))).toEqual(['job', 'acme']);
  });
});

describe('the full graph', () => {
  let engine: Engine;
  const open = async (file: string): Promise<{ o: Ontology; run: Runner; project: Project }> => {
    const project = await loadProject(file);
    for (const t of project.model.tables) await engine.importTable(t.id, t.source, t.steps ?? []);
    let n = 0;
    const run: Runner = (spec, maxRows) => engine.query({ requestId: `f${++n}`, model: project.model, spec, maxRows });
    return { o: new Ontology(project.model, project.ontology ?? {}), run, project };
  };

  beforeAll(async () => {
    engine = await Engine.create();
  });
  afterAll(() => engine.close());

  it('loads every record and link of the workforce sample, up to a limit per type', async () => {
    const { o, run } = await open(join(__dirname, '..', '..', 'samples', 'workforce', 'workforce.ontology'));
    const fg = await loadFullGraph(o, run, 1000);
    const ids = new Set(fg.nodes.map((n) => n.id));
    expect(ids.size).toBe(fg.nodes.length);
    // Every link joins two records that are there.
    for (const e of fg.edges) {
      expect(ids.has(e.a)).toBe(true);
      expect(ids.has(e.b)).toBe(true);
    }
    const info = new Map(fg.types.map((t) => [o.type(t.type)?.name, t]));
    expect(info.get('Stores')).toMatchObject({ loaded: 24, total: 24 });
    // Exited employees are appended to employees, so they are among its records.
    expect(info.get('Employees')).toMatchObject({ loaded: 840, total: 840 });
    const candidates = [...info.values()].find((t) => t.total > 1000);
    expect(candidates?.loaded).toBe(1000);
    // Weekly hours are a series, not records.
    expect(fg.types.some((t) => o.type(t.type)?.show !== 'records')).toBe(false);
    // Each employee works at one store.
    const stores = new Set(fg.nodes.filter((n) => n.ref.kind === 'record' && o.type(n.ref.type)?.name === 'Stores').map((n) => n.id));
    const employees = fg.nodes.filter((n) => n.ref.kind === 'record' && o.type(n.ref.type)?.name === 'Employees');
    const atStore = new Set(fg.edges.flatMap((e) => (stores.has(e.a) ? [e.b] : stores.has(e.b) ? [e.a] : [])));
    expect(employees.filter((n) => atStore.has(n.id)).length).toBe(employees.length);
    expect(fg.edgesTruncated).toBe(false);
  });

  it('also loads records a search found past the limit per type', async () => {
    const { o, run } = await open(join(__dirname, '..', '..', 'samples', 'workforce', 'workforce.ontology'));
    const small = await loadFullGraph(o, run, 10);
    const big = small.types.find((t) => t.total > 10);
    expect(big).toBeDefined();
    const all = await listRecords(o, run, big!.type, 5000);
    const last = all.items[all.items.length - 1];
    const id = (key: unknown): string => nodeId({ kind: 'record', type: big!.type, key: key as never });
    expect(small.nodes.some((n) => n.id === id(last.key))).toBe(false);
    const more = await loadFullGraph(o, run, 10, { [big!.type]: [last.key, all.items[0].key] });
    expect(more.nodes.filter((n) => n.id === id(last.key))).toHaveLength(1);
    // A key already among the first records is not loaded twice.
    expect(more.nodes.filter((n) => n.id === id(all.items[0].key))).toHaveLength(1);
    expect(more.types.find((t) => t.type === big!.type)?.loaded).toBe(11);
  });

  it('draws a joining table as links with their details, not as records', async () => {
    const { o, run } = await open(join(__dirname, '..', '..', 'samples', 'recruiting', 'recruiting.ontology'));
    const via = o.links.find((l) => l.on && l.kind === 'via');
    expect(via).toBeDefined();
    expect(fullGraphTypes(o).map((t) => t.id)).not.toContain(via?.bridge);
    const fg = await loadFullGraph(o, run, 5000);
    const applied = fg.edges.filter((e) => e.link === via?.id);
    expect(applied.length).toBeGreaterThan(0);
    expect(applied.every((e) => e.props && (e.rows ?? 0) >= 1)).toBe(true);
  });
});
