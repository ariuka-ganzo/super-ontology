import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Engine } from '../../src/main/engine/engine';
import { autoExplore } from '@shared/ontology/autoExplore';
import { loadFullGraph } from '@shared/ontology/fullGraph';
import { candidates, judge, nameEvidence, words, type ColumnStats, type Measured } from '@shared/model/discover';
import { Ontology } from '@shared/ontology/ontology';
import type { Model, TableDef } from '@shared/types';

describe('names', () => {
  it('split into words', () => {
    expect(words('CustRef')).toEqual(['cust', 'ref']);
    expect(words('order_no')).toEqual(['order', 'no']);
  });

  it('say how strongly a column points at a table', () => {
    expect(nameEvidence('customer_id', 'Customers', 'id')).toBe(2);
    expect(nameEvidence('cust_ref', 'customers', 'id')).toBe(2);
    expect(nameEvidence('sku', 'products', 'sku')).toBe(2);
    expect(nameEvidence('order_ref', 'orders', 'order_no')).toBe(2);
    expect(nameEvidence('store_code', 'branches', 'code')).toBe(1);
    expect(nameEvidence('shop', 'stores', 'store_code')).toBe(0);
    // "id" alone in both tables says nothing.
    expect(nameEvidence('id', 'customers', 'id')).toBe(0);
  });
});

describe('rules', () => {
  const t = (id: string): TableDef => ({ id, name: id, source: { path: '', format: 'csv' }, columns: [], rowCount: 0 });
  const model: Model = { tables: ['customers', 'orders'].map(t), relationships: [], calcs: [] };
  const s = (table: string, column: string, x: Partial<ColumnStats>): ColumnStats => ({
    table,
    column,
    type: 'integer',
    rows: 1000,
    nonNull: 1000,
    distinct: 1000,
    min: 1,
    max: 1000,
    avgLength: null,
    ...x
  });
  const stats = [
    s('customers', 'id', {}),
    s('orders', 'order_id', { min: 5001, max: 6000 }),
    s('orders', 'buyer', { distinct: 600, min: 1, max: 990 }),
    s('orders', 'qty', { distinct: 9, min: 1, max: 9 }),
    s('orders', 'line_no', { distinct: 1000, min: 1, max: 1000 })
  ];

  it('skip amounts, other numbering schemes and values out of range', () => {
    const c = candidates(model, stats).map((x) => `${x.fromTable}.${x.fromColumn}>${x.toTable}.${x.toColumn}`);
    expect(c).toContain('orders.buyer>customers.id');
    expect(c).not.toContain('orders.qty>customers.id');
    // Unique in both tables: two numbering schemes, not a link.
    expect(c).not.toContain('orders.line_no>customers.id');
    expect(c.some((x) => x.startsWith('customers.id>'))).toBe(false);
  });

  it('rate a link by its data and its name, and say why', () => {
    const m = (fromColumn: string, matched: number, distinct = 600): Measured => ({
      fromTable: 'orders',
      fromColumn,
      toTable: 'customers',
      toColumn: 'id',
      name: nameEvidence(fromColumn, 'customers', 'id'),
      distinct,
      matched,
      rows: 1000,
      matchedRows: 1000 * (matched / distinct)
    });
    const [link] = judge(model, stats, [m('buyer', 600)]);
    expect(link).toMatchObject({ confidence: 'medium', matchRate: 1, cardinality: 'many-to-one' });
    expect(link.reasons[0]).toBe('100% of the 600 different buyer values are found in customers.id');
    expect(link.reasons).toContain('found from the data alone; the names do not say so');
    // Without a name, nearly every value must match.
    expect(judge(model, stats, [m('buyer', 570)])).toEqual([]);
    // With one, a few orphans are allowed.
    expect(judge(model, [...stats, s('orders', 'customer_id', { distinct: 600 })], [m('customer_id', 570)])[0].confidence).toBe('high');
  });
});

describe('a marketplace of 526,240 rows', () => {
  let engine: Engine;
  let dir: string;
  let model: Model;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ontology-market-'));
    execFileSync(process.execPath, [join(__dirname, '..', '..', 'scripts', 'generate-marketplace.mjs'), dir]);
    engine = await Engine.create();
    const tables: TableDef[] = [];
    for (const name of ['customers', 'stores', 'products', 'orders', 'order_lines', 'employees', 'returns']) {
      const source = { path: join(dir, `${name}.csv`), format: 'csv' as const };
      const r = await engine.importTable(name, source);
      tables.push({ id: name, name, source, columns: r.columns, rowCount: r.rowCount });
    }
    model = { tables, relationships: [], calcs: [] };
  }, 120_000);

  afterAll(() => {
    engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('finds every link, including those only the data shows, and none of the traps', async () => {
    const d = await engine.discoverLinks(model);
    expect(d.rows).toBe(526_240);
    const found = d.links.filter((l) => l.confidence !== 'low').map((l) => `${l.fromTable}.${l.fromColumn} > ${l.toTable}.${l.toColumn} (${l.confidence})`);
    expect(found.sort()).toEqual(
      [
        'employees.reports_to > employees.emp_no (medium)',
        'employees.works_at > stores.store_code (medium)',
        'order_lines.item > products.sku (medium)',
        'order_lines.order_ref > orders.order_no (high)',
        'orders.cust_ref > customers.id (high)',
        'orders.shop > stores.store_code (medium)',
        'returns.order_no > orders.order_no (high)'
      ].sort()
    );
    expect(d.links.every((l) => l.cardinality === 'many-to-one')).toBe(true);
    expect(d.elapsedMs).toBeLessThan(15_000);

    // With the links in the model, the full graph has the whole marketplace's shape.
    const withLinks: Model = {
      ...model,
      relationships: d.links
        .filter((l) => l.confidence !== 'low')
        .map((l, i) => ({
          id: `r${i}`,
          fromTable: l.fromTable,
          fromColumn: l.fromColumn,
          toTable: l.toTable,
          toColumn: l.toColumn,
          cardinality: l.cardinality
        }))
    };
    let n = 0;
    const o = new Ontology(withLinks, {});
    const fg = await loadFullGraph(o, (spec, maxRows) => engine.query({ requestId: `m${++n}`, model: withLinks, spec, maxRows }), 2000);
    expect(fg.edges.length).toBeGreaterThan(2000);
    expect(new Set(fg.edges.map((e) => e.link)).size).toBeGreaterThanOrEqual(5);
  }, 120_000);

  it('explores outward from the busiest records, every record linked, within the budget', async () => {
    const d = await engine.discoverLinks(model);
    const withLinks: Model = {
      ...model,
      relationships: d.links.map((l, i) => ({
        id: `r${i}`,
        fromTable: l.fromTable,
        fromColumn: l.fromColumn,
        toTable: l.toTable,
        toColumn: l.toColumn,
        cardinality: l.cardinality
      }))
    };
    let n = 0;
    const o = new Ontology(withLinks, {});
    const started = Date.now();
    const nodes = new Set<string>();
    const edges: { a: string; b: string; link: string }[] = [];
    const waves: number[] = [];
    let last = '';
    for await (const w of autoExplore(o, (spec, maxRows) => engine.query({ requestId: `a${++n}`, model: withLinks, spec, maxRows }), { budget: 2500 })) {
      for (const x of w.nodes) nodes.add(x.id);
      edges.push(...w.edges);
      waves.push(w.nodes.length);
      if (w.done) last = w.done;
    }
    expect(last).toBe('budget');
    expect(nodes.size).toBe(2500);
    expect(waves.length).toBeGreaterThanOrEqual(3);
    // Every record drawn is linked to another, and every link joins records drawn.
    const linked = new Set(edges.flatMap((e) => [e.a, e.b]));
    expect([...nodes].filter((id) => !linked.has(id))).toEqual([]);
    expect(edges.every((e) => nodes.has(e.a) && nodes.has(e.b))).toBe(true);
    expect(new Set(edges.map((e) => e.link)).size).toBeGreaterThanOrEqual(5);
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 120_000);
});
