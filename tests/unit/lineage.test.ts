import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadProject } from '../../src/main/project/project';
import { buildLineage, fieldColumns, impact, nodeId, reach, sensitiveUses, sourceLabel } from '@shared/lineage/lineage';
import { ShareDenied, sharedProject, viewerModel, withoutHidden, type ShareScope } from '@shared/share/share';
import type { Project, VizSpec } from '@shared/types';

const SAMPLE = join(__dirname, '..', '..', 'samples', 'sample.ontology');
let project: Project;

beforeAll(async () => {
  project = await loadProject(SAMPLE);
});

const spec = (field: VizSpec['columns'][number]['field']): VizSpec => ({
  chartType: 'table',
  columns: [{ id: 'a', field, role: 'dimension' }],
  rows: [],
  tooltip: [],
  filters: []
});

describe('lineage', () => {
  it('links sources to tables to worksheets to dashboards', () => {
    const g = buildLineage(project);
    const kinds = (k: string): string[] => g.nodes.filter((n) => n.kind === k).map((n) => n.ref ?? n.id);
    expect(kinds('source')).toEqual(['orders', 'customers', 'products']);
    expect(kinds('table')).toEqual(['orders', 'customers', 'products']);
    expect(kinds('worksheet')).toContain('kpis');
    expect(kinds('dashboard')).toContain('overview');
    expect(g.edges).toContainEqual({ from: nodeId.source('orders'), to: nodeId.table('orders') });
    // The records view reads every table that is shown as records.
    expect(g.edges).toContainEqual({ from: nodeId.table('customers'), to: nodeId.records });
    // Everything on the overview dashboard is downstream of orders.
    expect(reach(g, nodeId.table('orders'), 'down')).toContain(nodeId.dashboard('overview'));
    expect(reach(g, nodeId.dashboard('overview'), 'up')).toContain(nodeId.source('orders'));
    expect(impact(g, nodeId.table('orders')).dashboard).toBeGreaterThan(0);
  });

  it('follows calculations to the columns they read', () => {
    const cols = fieldColumns({ kind: 'calc', id: 'days_to_ship' }, project.model);
    expect([...(cols.get('orders') ?? [])].sort()).toEqual(['order_date', 'ship_date']);
    const g = buildLineage(project);
    const uses = sensitiveUses(g, ['customers.customer_name']);
    expect([...uses.keys()].every((k) => k.startsWith('worksheet:') || k.startsWith('dashboard:') || k.startsWith('explore:'))).toBe(true);
  });

  it('shows what a running share serves', () => {
    const g = buildLineage(project, { dashboardIds: ['overview'], explore: false });
    expect(g.nodes.find((n) => n.kind === 'share')?.sub).toBe('Hides sensitive fields');
    expect(g.edges).toContainEqual({ from: nodeId.dashboard('overview'), to: nodeId.share });
  });

  it('names sources in plain words', () => {
    expect(sourceLabel({ path: 'C:\\data\\orders.csv', format: 'csv' })).toEqual({ label: 'orders.csv', sub: 'CSV file' });
    expect(
      sourceLabel({ path: '', format: 'mysql', table: { name: 'staff' }, connection: { id: 'k', host: 'db', port: 3306, database: 'hr', user: 'r' } })
    ).toEqual({
      label: 'staff',
      sub: 'MySQL: hr on db'
    });
  });
});

describe('sensitive fields in shared links', () => {
  const withPrivacy = (): Project => ({ ...project, privacy: { sensitive: ['orders.order_date', 'customers.customer_name'] } });
  const scope: ShareScope = { dashboardIds: ['overview'], explore: true };

  it('leaves hidden columns, and calculations that read them, out of what viewers receive', () => {
    const p = sharedProject(withPrivacy(), scope);
    expect(p.model.tables.find((t) => t.id === 'orders')?.columns.some((c) => c.name === 'order_date')).toBe(false);
    expect(p.model.tables.find((t) => t.id === 'customers')?.columns.some((c) => c.name === 'customer_name')).toBe(false);
    expect(p.model.calcs.some((c) => c.id === 'days_to_ship')).toBe(false);
    expect(p.model.calcs.some((c) => c.id === 'profit_ratio')).toBe(true);
    expect(p.model.tables.every((t) => t.checks === undefined)).toBe(true);
    // Shown when the share allows it.
    const open = sharedProject(withPrivacy(), { ...scope, sensitive: true });
    expect(open.model.tables.find((t) => t.id === 'orders')?.columns.some((c) => c.name === 'order_date')).toBe(true);
  });

  it('refuses viewer queries that read a hidden column, directly or through a calculation', () => {
    const p = withPrivacy();
    const hidden = p.privacy?.sensitive ?? [];
    const ask = (field: VizSpec['columns'][number]['field']): unknown =>
      viewerModel(p.model, scope, new Set(), { model: { calcs: [] }, spec: spec(field) }, hidden);
    expect(() => ask({ kind: 'column', table: 'customers', column: 'customer_name' })).toThrow(ShareDenied);
    expect(() => ask({ kind: 'calc', id: 'days_to_ship' })).toThrow(ShareDenied);
    const m = ask({ kind: 'column', table: 'customers', column: 'city' }) as Project['model'];
    expect(m.tables.find((t) => t.id === 'customers')?.columns.some((c) => c.name === 'customer_name')).toBe(false);
    // Shown when the share allows it.
    expect(() =>
      viewerModel(
        p.model,
        { ...scope, sensitive: true },
        new Set(),
        { model: { calcs: [] }, spec: spec({ kind: 'column', table: 'customers', column: 'customer_name' }) },
        []
      )
    ).not.toThrow();
  });

  it('changes nothing when no field is sensitive', () => {
    expect(withoutHidden(project.model, [])).toBe(project.model);
  });
});
