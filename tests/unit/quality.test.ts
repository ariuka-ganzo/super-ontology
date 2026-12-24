import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Engine } from '../../src/main/engine/engine';
import { trim, PER_TABLE } from '../../src/main/history';
import { describeCheck, healthState, sameCheck, suggestChecks } from '@shared/quality/checks';
import type { LoadEntry } from '@shared/api';
import type { Model, QualityCheck, TableDef, TableSource } from '@shared/types';

let engine: Engine;
let dir: string;
const src = (f: string): TableSource => ({ path: join(dir, f), format: 'csv' });

async function load(id: string, file: string, checks: QualityCheck[] = []): Promise<TableDef> {
  const r = await engine.importTable(id, src(file));
  return { id, name: id, source: src(file), columns: r.columns, rowCount: r.rowCount, checks };
}

beforeAll(async () => {
  engine = await Engine.create();
  dir = mkdtempSync(join(tmpdir(), 'ontology-quality-'));
  writeFileSync(join(dir, 'stores.csv'), 'store_code,city\nS1,Ulaanbaatar\nS2,Darkhan\nS3,Erdenet\n');
  writeFileSync(
    join(dir, 'staff.csv'),
    [
      'employee_id,name,store_code,salary,hire_date,exit_date',
      'E1,Ann,S1,1200,2024-01-10,',
      'E2,Bat,S2,900,2024-03-01,2024-02-01',
      'E2,Bold,S9,1500,2024-05-01,2024-09-01',
      'E4,,S1,-5,2026-12-20,',
      'E5,Saraa,,2000,2023-06-01,2024-06-01'
    ].join('\n') + '\n'
  );
});

afterAll(() => engine.close());

describe('quality checks', () => {
  it('finds the rows that break each rule, with examples', async () => {
    const stores = await load('stores', 'stores.csv');
    const checks: QualityCheck[] = [
      { id: 'c1', kind: 'required', column: 'name' },
      { id: 'c2', kind: 'unique', columns: ['employee_id'] },
      { id: 'c3', kind: 'foundIn', column: 'store_code', table: 'stores', toColumn: 'store_code' },
      { id: 'c4', kind: 'range', column: 'salary', min: 0, max: 10000 },
      { id: 'c5', kind: 'order', column: 'hire_date', later: 'exit_date' },
      { id: 'c6', kind: 'rows', min: 10 },
      { id: 'c7', kind: 'fresh', column: 'hire_date', days: 7 },
      { id: 'c8', kind: 'required', column: 'gone' },
      { id: 'c9', kind: 'range', column: 'hire_date', min: '2023-01-01' }
    ];
    const staff = await load('staff', 'staff.csv', checks);
    const model: Model = { tables: [stores, staff], relationships: [], calcs: [] };
    const h = await engine.runChecks(model, 'staff', '2026-12-24');
    const by = Object.fromEntries(h.results.map((r) => [r.checkId, r]));
    expect(by.c1).toMatchObject({ status: 'fail', failing: 1, total: 5, detail: '1 of 5 (20%) have no name' });
    expect(by.c1.sample?.columns).toEqual(['name', 'employee_id', 'store_code']);
    expect(by.c1.sample?.rows).toEqual([[null, 'E4', 'S1']]);
    expect(by.c2).toMatchObject({ status: 'fail', failing: 2 });
    expect(by.c2.sample?.rows).toEqual([['E2', 2]]);
    // A blank store code is not an orphan; S9 is.
    expect(by.c3).toMatchObject({ status: 'fail', failing: 1 });
    expect(by.c3.sample?.rows).toEqual([['S9', 1]]);
    expect(by.c4).toMatchObject({ status: 'fail', failing: 1 });
    expect(by.c5).toMatchObject({ status: 'fail', failing: 1, detail: '1 of 5 (20%) have hire_date after exit_date' });
    expect(by.c6).toMatchObject({ status: 'fail', failing: 1, total: 5, detail: '5 rows, expected at least 10 rows' });
    expect(by.c7).toMatchObject({ status: 'pass', detail: 'latest hire_date is 2026-12-20' });
    expect(by.c8).toMatchObject({ status: 'error', detail: 'The column gone is not in the table any more.' });
    expect(by.c9).toMatchObject({ status: 'pass', detail: 'all 5 rows pass' });
    expect(healthState(h)).toBe('fail');
    // Stale data fails the freshness check.
    const later = await engine.runChecks(model, 'staff', '2027-02-01');
    expect(later.results.find((r) => r.checkId === 'c7')?.status).toBe('fail');
  });

  it('keeps the last good data when a blocking check fails on a reload', async () => {
    writeFileSync(join(dir, 'live.csv'), 'id,amount\n1,10\n2,20\n');
    const t = await load('live', 'live.csv', [{ id: 'k', kind: 'required', column: 'amount', block: true }]);
    const model: Model = { tables: [t], relationships: [], calcs: [] };
    const first = await engine.importTable('live', t.source, [], undefined, { model });
    const fp = first.fingerprint;
    expect(first.health?.results[0].status).toBe('pass');
    writeFileSync(join(dir, 'live.csv'), 'id,amount\n1,10\n2,\n3,30\n');
    const bad = await engine.importTable('live', t.source, [], undefined, { model });
    expect(bad.health?.blocked).toBe(true);
    expect(bad.health?.results[0]).toMatchObject({ status: 'fail', failing: 1 });
    expect(bad.rowCount).toBe(2);
    expect(bad.fingerprint).toBe(fp);
    expect(await engine.unsafeRawForTests('SELECT SUM(amount) FROM "t_live"')).toEqual([[30]]);
    // Without blocking, the new data goes in and the failure is reported.
    const loose: Model = { ...model, tables: [{ ...t, checks: [{ id: 'k', kind: 'required', column: 'amount' }] }] };
    const r = await engine.importTable('live', t.source, [], undefined, { model: loose });
    expect(r.health?.blocked).toBeUndefined();
    expect(r.rowCount).toBe(3);
    expect(r.fingerprint).not.toBe(fp);
  });

  it('fingerprints ignore row order but see any change', async () => {
    writeFileSync(join(dir, 'f.csv'), 'a,b\n1,x\n2,y\n');
    const a = await engine.importTable('f', src('f.csv'));
    writeFileSync(join(dir, 'f.csv'), 'a,b\n2,y\n1,x\n');
    const b = await engine.importTable('f', src('f.csv'));
    writeFileSync(join(dir, 'f.csv'), 'a,b\n2,y\n1,z\n');
    const c = await engine.importTable('f', src('f.csv'));
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(c.fingerprint).not.toBe(a.fingerprint);
  });
});

describe('check helpers', () => {
  const table = (id: string, cols: [string, TableDef['columns'][number]['type']][], checks?: QualityCheck[]): TableDef => ({
    id,
    name: id,
    source: { path: '', format: 'csv' },
    columns: cols.map(([name, type]) => ({ name, type, sourceType: '' })),
    rowCount: 0,
    checks
  });

  it('suggests checks from links and dates', () => {
    const stores = table('stores', [['store_code', 'string']]);
    const staff = table(
      'staff',
      [
        ['employee_id', 'string'],
        ['store_code', 'string'],
        ['hire_date', 'date'],
        ['exit_date', 'date']
      ],
      [{ id: 'x', kind: 'rows', min: 1 }]
    );
    const model: Model = {
      tables: [stores, staff],
      relationships: [{ id: 'r', fromTable: 'staff', fromColumn: 'store_code', toTable: 'stores', toColumn: 'store_code', cardinality: 'many-to-one' }],
      calcs: []
    };
    expect(suggestChecks(staff, model)).toEqual([
      { kind: 'foundIn', column: 'store_code', table: 'stores', toColumn: 'store_code' },
      { kind: 'order', column: 'hire_date', later: 'exit_date' }
    ]);
    expect(suggestChecks(stores, model)).toEqual([
      { kind: 'required', column: 'store_code' },
      { kind: 'unique', columns: ['store_code'] },
      { kind: 'rows', min: 1 }
    ]);
  });

  it('describes checks in plain words', () => {
    const name = (id: string): string => (id === 's' ? 'Stores' : id);
    expect(describeCheck({ id: '', kind: 'foundIn', column: 'store', table: 's', toColumn: 'code' }, name)).toBe('store is found in Stores.code');
    expect(describeCheck({ id: '', kind: 'range', column: 'pay', min: 0, max: 10000 })).toBe('pay is between 0 and 10,000');
    expect(describeCheck({ id: '', kind: 'unique', columns: ['a', 'b'] })).toBe('a + b together are unique');
    expect(describeCheck({ id: '', kind: 'fresh', column: 'day', days: 1 })).toBe('latest day is at most 1 day old');
    expect(sameCheck({ id: 'a', kind: 'required', column: 'x', block: true }, { id: 'b', kind: 'required', column: 'x' })).toBe(true);
  });

  it('keeps the newest history entries of each table', () => {
    const e = (tableId: string, at: number): LoadEntry => ({ tableId, at, trigger: 'refresh', ok: true });
    const many = [...Array.from({ length: PER_TABLE + 5 }, (_, i) => e('a', i)), e('b', 3)];
    const kept = trim(many);
    expect(kept.filter((x) => x.tableId === 'a')).toHaveLength(PER_TABLE);
    expect(kept.find((x) => x.tableId === 'a')).toEqual(e('a', 5));
    expect(kept.map((x) => x.at)).toEqual([...kept.map((x) => x.at)].sort((x, y) => x - y));
    expect(kept.some((x) => x.tableId === 'b')).toBe(true);
  });
});
