import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadProject, saveProject, toAbsolutePath, toStoredPath } from '../../src/main/project/project';
import { FORMAT_VERSION, type Project } from '@shared/types';

function sample(dataPath: string): Project {
  return {
    formatVersion: FORMAT_VERSION,
    name: 'Test',
    model: {
      tables: [
        {
          id: 't1',
          name: 'Sales',
          source: { path: dataPath, format: 'csv' },
          rowCount: 2,
          columns: [{ name: 'a', sourceType: 'BIGINT', type: 'integer' }],
          refresh: { onChange: true }
        },
        {
          id: 't2',
          name: 'Daily',
          source: { path: join(dataPath, '..', 'daily'), format: 'parquet', folder: true },
          rowCount: 0,
          columns: [],
          refresh: { everyMinutes: 15 }
        }
      ],
      relationships: [],
      calcs: [{ id: 'c1', name: 'Double', formula: '[a] * 2' }]
    },
    worksheets: [
      {
        id: 'w1',
        name: 'Sheet 1',
        spec: {
          chartType: 'bar',
          columns: [],
          rows: [{ id: 'i1', field: { kind: 'column', table: 't1', column: 'a' }, role: 'measure', agg: 'SUM' }],
          tooltip: [],
          filters: []
        }
      }
    ],
    dashboards: [
      {
        id: 'd1',
        name: 'Dash',
        pages: [{ id: 'p1', name: 'Page 1', tiles: [{ id: 'x', kind: 'worksheet', worksheetId: 'w1', layout: { x: 0, y: 0, w: 6, h: 4 } }] }]
      }
    ],
    explorations: [
      {
        id: 'e1',
        name: 'Links',
        fields: [{ kind: 'column', table: 't1', column: 'a' }],
        measure: { field: { kind: 'column', table: 't1', column: 'a' }, agg: 'SUM' },
        time: { kind: 'column', table: 't1', column: 'a' },
        topN: 25,
        links: 'surprising',
        colorBy: 'change',
        expansions: [
          {
            id: 'x1',
            from: { field: { kind: 'column', table: 't1', column: 'a' }, value: 'East' },
            field: { kind: 'column', table: 't1', column: 'a' },
            limit: 15
          }
        ],
        whatIf: [{ target: { field: { kind: 'column', table: 't1', column: 'a' }, value: 3 }, change: -0.5 }]
      }
    ],
    ontology: {
      types: { t1: { label: 'a' } },
      links: { 'rel:r1': false },
      valueLinks: ['t1.a'],
      filters: { t1: [{ id: 'f1', kind: 'values', field: { kind: 'column', table: 't1', column: 'a' }, values: ['East'] }] }
    }
  };
}

describe('project files', () => {
  it('saves pretty-printed JSON with relative paths and loads it back', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ontology-proj-'));
    const file = join(dir, 'p.ontology');
    const data = join(dir, 'data', 'sales.csv');
    await saveProject(sample(data), file);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('\n  "formatVersion": 6,');
    expect(JSON.parse(text).model.tables[0].source.path).toBe('data/sales.csv');
    expect(JSON.parse(text).model.tables[1].source.path).toBe('data/daily');
    const loaded = await loadProject(file);
    expect(loaded.model.tables[0].source.path).toBe(data);
    expect(loaded.model.tables[0].refresh).toEqual({ onChange: true });
    expect(loaded.model.tables[1]).toMatchObject({ source: { path: join(dir, 'data', 'daily'), folder: true }, refresh: { everyMinutes: 15 } });
    expect(loaded.worksheets[0].spec.rows[0].agg).toBe('SUM');
    expect(loaded.explorations?.[0]).toMatchObject({ name: 'Links', topN: 25, links: 'surprising', time: { kind: 'column', column: 'a' } });
    expect(loaded.explorations?.[0].expansions?.[0]).toMatchObject({ id: 'x1', limit: 15, from: { value: 'East' } });
    expect(loaded.ontology).toEqual(sample(data).ontology);
    expect(loaded.explorations?.[0].whatIf).toEqual([{ target: { field: { kind: 'column', table: 't1', column: 'a' }, value: 3 }, change: -0.5 }]);
    // No temporary files left behind.
    expect(readdirSync(dir).filter((f) => f.endsWith('.ontology-tmp'))).toEqual([]);
  });

  it('refuses newer format versions and never overwrites them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ontology-proj-'));
    const file = join(dir, 'future.ontology');
    const future = JSON.stringify({ formatVersion: FORMAT_VERSION + 1, something: 'new' });
    writeFileSync(file, future);
    await expect(loadProject(file)).rejects.toMatchObject({ code: 'newer' });
    await expect(saveProject(sample(join(dir, 'x.csv')), file)).rejects.toMatchObject({ code: 'newer' });
    expect(readFileSync(file, 'utf8')).toBe(future);
  });

  it('rejects files that are not valid projects', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ontology-proj-'));
    writeFileSync(join(dir, 'a.ontology'), 'not json');
    await expect(loadProject(join(dir, 'a.ontology'))).rejects.toThrow(/not JSON/);
    writeFileSync(join(dir, 'b.ontology'), JSON.stringify({ formatVersion: 1, name: 'x' }));
    await expect(loadProject(join(dir, 'b.ontology'))).rejects.toThrow(/not a valid Super Ontology project/);
  });

  it('keeps paths absolute when they cannot be made relative', () => {
    if (process.platform === 'win32') {
      expect(toStoredPath('C:\\p\\x.ontology', 'D:\\data\\a.csv')).toBe('D:\\data\\a.csv');
    }
    expect(toAbsolutePath('/p/x.ontology', '/abs/a.csv')).toBe('/abs/a.csv');
    expect(toStoredPath(join(tmpdir(), 'x.ontology'), join(tmpdir(), 'a', 'b.csv'))).toBe('a/b.csv');
  });
});
