import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Engine } from '../../src/main/engine/engine';
import { loadProject } from '../../src/main/project/project';
import type { Runner } from '@shared/explore/graph';
import { listRecords, neighbors, nodeId, Ontology, recordDetails, recordInsights, singular, typeInsights } from '@shared/ontology/ontology';
import type { Project } from '@shared/types';

let engine: Engine;
let project: Project;
let sales: Project;
let run: Runner;
let n = 0;

beforeAll(async () => {
  engine = await Engine.create();
  project = await loadProject(join(__dirname, '..', '..', 'samples', 'recruiting', 'recruiting.ontology'));
  sales = await loadProject(join(__dirname, '..', '..', 'samples', 'sample.ontology'));
  for (const t of project.model.tables) {
    const r = await engine.importTable(t.id, t.source);
    // The column definitions written by the generator match what the engine imports.
    expect(r.columns).toEqual(t.columns);
    expect(r.rowCount).toBe(t.rowCount);
  }
  run = (spec, maxRows) => engine.query({ requestId: `o${++n}`, model: project.model, spec, maxRows });
});

afterAll(() => engine.close());

const scalar = async (sql: string): Promise<number> => {
  const r = await engine.query({
    requestId: `s${++n}`,
    model: project.model,
    spec: {
      chartType: 'kpi',
      columns: [],
      rows: [{ id: 'n', field: { kind: 'column', table: 'applications', column: 'job_order_id' }, role: 'measure', agg: 'COUNTD' }],
      tooltip: [],
      filters: JSON.parse(sql)
    },
    maxRows: 1
  });
  return Number(r.rows[0][0]);
};

describe('records view', () => {
  it('reads tables as types of records with keys and names', () => {
    const o = new Ontology(project.model);
    const keyed = Object.fromEntries(o.types.map((t) => [t.id, [t.key, t.label, t.one]]));
    expect(keyed).toEqual({
      candidates: ['candidate_id', 'candidate_name', 'Candidate'],
      job_orders: ['job_order_id', 'job_title', 'Job order'],
      applications: ['application_id', 'application_id', 'Application'],
      clients: ['client_id', 'client_name', 'Client']
    });
    expect(singular('Companies')).toBe('Company');
    expect(singular('Addresses')).toBe('Address');
    expect(singular('Status')).toBe('Status');
  });

  it('links candidates to job orders through applications, and follows the rest', () => {
    const o = new Ontology(project.model);
    const on = o.links.filter((l) => l.on).map((l) => l.name);
    expect(on).toEqual(['Candidates — Job orders, through Applications', 'Job orders — Clients']);
    // The joining table's own links are there, just not followed until turned on.
    expect(o.links.filter((l) => l.kind === 'direct' && !l.on)).toHaveLength(2);
    expect(o.links.some((l) => l.kind === 'value' && l.aCol === 'city' && !l.on)).toBe(true);
    // Settings override the defaults.
    const custom = new Ontology(project.model, { links: { 'rel:app_job': true }, valueLinks: ['candidates.city'], types: { clients: { label: 'industry' } } });
    expect(custom.links.find((l) => l.id === 'rel:app_job')?.on).toBe(true);
    expect(custom.links.find((l) => l.id === 'val:candidates.city')?.on).toBe(true);
    expect(custom.type('clients')?.label).toBe('industry');
  });

  it('dives from a candidate to the job orders they applied to, with each application', async () => {
    const o = new Ontology(project.model);
    const via = o.links.find((l) => l.kind === 'via')!;
    const { items: firstCandidates } = await listRecords(o, run, 'candidates', 3);
    expect(firstCandidates).toHaveLength(3);
    const cand = { kind: 'record' as const, type: 'candidates', key: firstCandidates[0].key };
    const r = await neighbors(o, run, cand, via, 50);
    const expected = await scalar(
      JSON.stringify([{ id: 'c', kind: 'values', field: { kind: 'column', table: 'applications', column: 'candidate_id' }, values: [cand.key] }])
    );
    expect(r.total).toBe(expected);
    expect(r.items.length).toBe(expected);
    expect(r.items[0].ref).toMatchObject({ kind: 'record', type: 'job_orders' });
    expect(r.items[0].props?.status).toMatch(/Applied|Screening|Interview|Offer|Hired|Rejected/);
    expect(r.items[0].props?.applied_date).toBeTruthy();

    // Then from that job order: its candidates (including this one) and its client.
    const job = r.items[0].ref;
    const back = await neighbors(o, run, job, via, 500);
    expect(back.items.map((x) => nodeId(x.ref))).toContain(nodeId(cand));
    const client = await neighbors(
      o,
      run,
      job,
      o.links.find((l) => l.id === 'rel:job_client')!,
      10
    );
    expect(client.total).toBe(1);
    expect(client.items[0].ref).toMatchObject({ type: 'clients' });
    const jobs = await neighbors(
      o,
      run,
      client.items[0].ref,
      o.links.find((l) => l.id === 'rel:job_client')!,
      500
    );
    expect(jobs.items.map((x) => nodeId(x.ref))).toContain(nodeId(job));
  });

  it('applies filters to the records a link reaches', async () => {
    const hiredOnly = new Ontology(project.model, {
      filters: { applications: [{ id: 'f', kind: 'values', field: { kind: 'column', table: 'applications', column: 'status' }, values: ['Hired'] }] }
    });
    const via = hiredOnly.links.find((l) => l.kind === 'via')!;
    const { items } = await listRecords(hiredOnly, run, 'job_orders', 220);
    let seen = 0;
    for (const j of items.slice(0, 40)) {
      const r = await neighbors(hiredOnly, run, { kind: 'record', type: 'job_orders', key: j.key }, via, 100);
      for (const x of r.items) expect(x.props?.status).toBe('Hired');
      seen += r.items.length;
    }
    expect(seen).toBeGreaterThan(0);
  });

  it('shares values as nodes when a value link is on', async () => {
    const o = new Ontology(project.model, { valueLinks: ['candidates.city'] });
    const link = o.links.find((l) => l.id === 'val:candidates.city')!;
    const { items } = await listRecords(o, run, 'candidates', 1);
    const r = await neighbors(o, run, { kind: 'record', type: 'candidates', key: items[0].key }, link, 10);
    expect(r.items).toHaveLength(1);
    expect(r.items[0].ref.kind).toBe('value');
    const same = await neighbors(o, run, r.items[0].ref, link, 500);
    expect(same.total).toBeGreaterThan(10);
    expect(same.items.map((x) => nodeId(x.ref))).toContain(nodeId({ kind: 'record', type: 'candidates', key: items[0].key }));
  });

  it('answers questions about a record and a type', async () => {
    const o = new Ontology(project.model);
    const t = await typeInsights(o, run, 'job_orders');
    expect(t.count).toBe(220);
    const cands = t.leaders.find((l) => l.title === 'Candidates')!;
    expect(cands.items.length).toBe(5);
    expect(cands.items[0].count).toBeGreaterThanOrEqual(cands.items[4].count);
    expect(cands.average).toBeGreaterThan(1);
    expect(t.breakdowns.map((b) => b.column)).toContain('status');
    expect(t.trend?.counts.length).toBeGreaterThan(6);

    const top = cands.items[0];
    const ins = await recordInsights(o, run, 'job_orders', top.key);
    const c = ins.find((x) => x.title === 'Candidates')!;
    expect(c.total).toBe(top.count);
    expect(c.rank).toBe(1);
    expect(c.of).toBe(220);
    expect(c.average).toBeCloseTo(cands.average, 6);
    const status = c.breakdowns.find((b) => b.column === 'status')!;
    expect(status.items.reduce((s, x) => s + x.count, 0)).toBe(c.total);
    const client = ins.find((x) => x.title === 'Clients')!;
    expect(client.total).toBe(1);
    expect(client.rank).toBeUndefined();

    const details = await recordDetails(o, run, 'job_orders', top.key);
    expect(details.rows).toHaveLength(1);
    expect(details.columns).toContain('salary');

    // Hire rates are worked out where an outcome column says "Hired".
    const clients = await typeInsights(o, run, 'clients');
    const leader = clients.leaders.find((l) => l.title === 'Job orders')!;
    const byClient = await recordInsights(o, run, 'clients', leader.items[0].key);
    expect(byClient.find((x) => x.title === 'Job orders')?.rank).toBe(1);
    const cand = await typeInsights(o, run, 'candidates');
    const someone = cand.leaders.find((l) => l.title === 'Job orders')!.items[0];
    const mine = await recordInsights(o, run, 'candidates', someone.key);
    const st = mine.find((x) => x.title === 'Job orders')!.breakdowns.find((b) => b.column === 'status');
    expect(st).toBeTruthy();
  });

  it('reads the sales sample: customers and products linked through orders', () => {
    const o = new Ontology(sales.model);
    expect(o.type('orders')?.key).toBe('order_id');
    expect(o.links.filter((l) => l.on).map((l) => l.name)).toEqual(['Customers — Products, through Orders']);
  });
});
