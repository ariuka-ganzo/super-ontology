import { DuckDBInstance } from '@duckdb/node-api';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Engine, sourceFileColumn } from '../../src/main/engine/engine';
import { folderFiles, folderFormat, sourceStamp } from '../../src/main/engine/files';
import {
  afterRefresh,
  ago,
  backoffMs,
  CHECK_MS,
  describeRefresh,
  due,
  effectiveRefresh,
  MAX_BACKOFF_MS,
  retryBase,
  type LiveState
} from '@shared/live/refresh';
import type { TableDef, TableSource } from '@shared/types';

let engine: Engine;
let dir: string;

beforeAll(async () => {
  engine = await Engine.create();
  dir = mkdtempSync(join(tmpdir(), 'ontology-live-'));
});

afterAll(() => engine.close());

function folder(name: string, files: Record<string, string>): string {
  const d = join(dir, name);
  mkdirSync(d, { recursive: true });
  for (const [f, text] of Object.entries(files)) writeFileSync(join(d, f), text);
  return d;
}

describe('folder sources', () => {
  it('reads every CSV in a folder as one table, matching columns by name, with the file of each row', async () => {
    const d = folder('csvs', {
      '2026-01.csv': 'region,amount\nNorth,10\nSouth,20\nEast,5\n',
      '2026-02.csv': 'amount,region,note\n7,West,late\n3,North,ok\n',
      'readme.txt': 'not data',
      '~$open.csv': 'lock file',
      '.hidden.csv': 'x\n1\n'
    });
    const source: TableSource = { path: d, format: 'csv', folder: true };
    expect((await folderFiles(source)).map((f) => f.slice(d.length + 1))).toEqual(['2026-01.csv', '2026-02.csv']);
    const r = await engine.importTable('f1', source);
    expect(r.rowCount).toBe(5);
    expect(r.columns.map((c) => c.name)).toEqual(['region', 'amount', 'note', 'source_file']);
    expect(r.stamp).toMatch(/^2:/);
    const p = await engine.preview({ id: 'f1', name: 'f1', source, columns: r.columns, rowCount: r.rowCount }, 10, 0);
    expect(p.rows.map((row) => [row[0], row[3]])).toEqual([
      ['North', '2026-01.csv'],
      ['South', '2026-01.csv'],
      ['East', '2026-01.csv'],
      ['West', '2026-02.csv'],
      ['North', '2026-02.csv']
    ]);
  });

  it('reads folders of Parquet and JSON files', async () => {
    const pq = folder('pq', {});
    const w = await DuckDBInstance.create(':memory:');
    const c = await w.connect();
    for (const n of [1, 2])
      await c.run(`COPY (SELECT range AS id FROM range(${n * 3})) TO '${join(pq, `p${n}.parquet`).replace(/'/g, "''")}' (FORMAT parquet)`);
    c.closeSync();
    expect((await engine.importTable('f2', { path: pq, format: 'parquet', folder: true })).rowCount).toBe(9);
    const js = folder('js', { 'a.json': JSON.stringify([{ id: 1 }]), 'b.jsonl': '{"id": 2, "x": "y"}\n{"id": 3}\n' });
    const r = await engine.importTable('f3', { path: js, format: 'json', folder: true });
    expect(r.rowCount).toBe(3);
    expect(r.columns.map((col) => col.name)).toEqual(['id', 'x', 'source_file']);
  });

  it('picks another name for the file column when the data already has one', () => {
    expect(sourceFileColumn(['a', 'b'])).toBe('source_file');
    expect(sourceFileColumn(['Source_File', 'source_file_2'])).toBe('source_file_3');
  });

  it('explains empty, missing and unsupported folders', async () => {
    const empty = folder('empty', { 'notes.txt': 'hi' });
    await expect(engine.importTable('x', { path: empty, format: 'csv', folder: true })).rejects.toMatchObject({ code: 'missing', message: /has no CSV files/ });
    await expect(engine.importTable('x', { path: join(dir, 'nope'), format: 'csv', folder: true })).rejects.toMatchObject({ code: 'missing' });
    await expect(engine.importTable('x', { path: empty, format: 'excel', folder: true })).rejects.toMatchObject({ code: 'missing', message: /has no Excel files/ });
    await expect(engine.importTable('x', { path: empty, format: 'sqlite', folder: true })).rejects.toMatchObject({ code: 'invalid' });
  });

  it('detects the format with the most files', async () => {
    const d = folder('mixed', { 'a.parquet': '', 'b.parquet': '', 'c.csv': '', 'notes.txt': '' });
    expect(await folderFormat(d)).toBe('parquet');
    expect(await folderFormat(folder('none', { 'a.txt': '' }))).toBeUndefined();
  });
});

describe('source stamps', () => {
  it('change when a file changes, and are null when it is gone', async () => {
    const file = join(dir, 'stamp.csv');
    writeFileSync(file, 'a\n1\n');
    const source: TableSource = { path: file, format: 'csv' };
    const first = await sourceStamp(source);
    expect(first).not.toBeNull();
    expect(await sourceStamp(source)).toBe(first);
    writeFileSync(file, 'a\n1\n2\n');
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect(await sourceStamp(source)).not.toBe(first);
    rmSync(file);
    expect(await sourceStamp(source)).toBeNull();
  });

  it('change when a file is added to a folder', async () => {
    const d = folder('grow', { 'a.csv': 'x\n1\n' });
    const source: TableSource = { path: d, format: 'csv', folder: true };
    const first = await sourceStamp(source);
    writeFileSync(join(d, 'b.csv'), 'x\n2\n');
    expect(await sourceStamp(source)).not.toBe(first);
    expect(await sourceStamp({ ...source, path: join(dir, 'gone') })).toBeNull();
  });

  it('include the SQLite write-ahead log, and are null for servers', async () => {
    const db = join(dir, 'x.db');
    writeFileSync(db, '');
    const source: TableSource = { path: db, format: 'sqlite' };
    const first = await sourceStamp(source);
    writeFileSync(`${db}-wal`, 'log');
    expect(await sourceStamp(source)).not.toBe(first);
    expect(await sourceStamp({ path: 'postgres://h/db', format: 'postgres' })).toBeNull();
  });
});

describe('refresh decisions', () => {
  const file = (refresh?: TableDef['refresh']): TableDef => ({
    id: 't',
    name: 't',
    source: { path: '/a.csv', format: 'csv' },
    columns: [],
    rowCount: 0,
    refresh
  });
  const loaded: LiveState = { loadedAt: 0, stamp: 's1', seen: 's1', failures: 0 };

  it('drops options a source does not support', () => {
    expect(effectiveRefresh(file())).toBeUndefined();
    expect(effectiveRefresh(file({ onChange: false }))).toBeUndefined();
    const server: TableDef = { ...file({ onChange: true, everyMinutes: 5 }), source: { path: 'pg', format: 'postgres' } };
    expect(effectiveRefresh(server)).toEqual({ everyMinutes: 5 });
  });

  it('reloads a changed file only once it has stopped changing', () => {
    const r = { onChange: true };
    expect(due(r, loaded, 10, 's1').reason).toBeNull();
    // First sight of a new stamp: remember it, but wait in case the file is still being written.
    const first = due(r, loaded, 10, 's2');
    expect(first).toEqual({ reason: null, seen: 's2' });
    expect(due(r, { ...loaded, seen: 's2' }, 20, 's3').reason).toBeNull();
    expect(due(r, { ...loaded, seen: 's3' }, 30, 's3').reason).toBe('changed');
    // A file that is gone is not reloaded.
    expect(due(r, { ...loaded, seen: null }, 30, null).reason).toBeNull();
  });

  it('reloads on a timer', () => {
    const r = { everyMinutes: 5 };
    expect(due(r, loaded, 4 * 60_000).reason).toBeNull();
    expect(due(r, loaded, 5 * 60_000).reason).toBe('timer');
    expect(due(undefined, loaded, 99 * 60_000).reason).toBeNull();
  });

  it('backs off after failures, and starts again after a success', () => {
    const r = { everyMinutes: 1 };
    const base = retryBase(r);
    expect(base).toBe(60_000);
    let st = afterRefresh(loaded, 1000, { error: 'down' }, base);
    expect(st).toMatchObject({ failures: 1, retryAt: 61_000, error: 'down', stamp: 's1' });
    expect(due(r, st, 60_000).reason).toBeNull();
    expect(due(r, st, 61_000).reason).toBe('timer');
    st = afterRefresh(st, 61_000, { error: 'down' }, base);
    expect(st.retryAt).toBe(61_000 + 120_000);
    expect(backoffMs(20, base)).toBe(MAX_BACKOFF_MS);
    expect(backoffMs(3, 2 * 60 * 60_000)).toBe(2 * 60 * 60_000);
    expect(afterRefresh(st, 500_000, { stamp: 'n' }, base)).toEqual({ loadedAt: 500_000, stamp: 'n', seen: 'n', failures: 0 });
    expect(retryBase({ onChange: true })).toBe(CHECK_MS * 5);
  });

  it('describes settings and times in words', () => {
    expect(describeRefresh(undefined)).toBe('Off');
    expect(describeRefresh({ onChange: true, everyMinutes: 60 })).toBe('when the source changes and every hour');
    expect(ago(10_000)).toBe('just now');
    expect(ago(5 * 60_000)).toBe('5 min ago');
    expect(ago(3 * 3600_000)).toBe('3 h ago');
    expect(ago(50 * 3600_000)).toBe('2 days ago');
  });
});
