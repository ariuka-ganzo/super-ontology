import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Engine } from '../../src/main/engine/engine';
import { loadProject } from '../../src/main/project/project';
import { blockedOn, checkFirewall, kindOf } from '../../src/main/share/firewall';
import { ShareServer } from '../../src/main/share/server';
import { findCloudflared, tunnelUrl } from '../../src/main/share/tunnel';
import { WHATIF_CALC_ID } from '@shared/explore/whatif';
import { dashboardFields, ShareDenied, sharedProject, viewerModel, type ShareScope } from '@shared/share/share';
import type { Project, VizSpec } from '@shared/types';

const SAMPLE = join(__dirname, '..', '..', 'samples', 'sample.ontology');
let project: Project;
let engine: Engine;
let dir: string;

beforeAll(async () => {
  project = await loadProject(SAMPLE);
  engine = await Engine.create();
  for (const t of project.model.tables) await engine.importTable(t.id, t.source, t.steps ?? []);
  dir = mkdtempSync(join(tmpdir(), 'share-'));
  mkdirSync(join(dir, 'renderer', 'assets'), { recursive: true });
  writeFileSync(join(dir, 'renderer', 'index.html'), '<!doctype html><title>app</title>');
  writeFileSync(join(dir, 'renderer', 'assets', 'app.js'), 'console.log(1)');
  writeFileSync(join(dir, 'secret.txt'), 'outside the app');
}, 60_000);

afterAll(() => {
  engine.close();
  rmSync(dir, { recursive: true, force: true });
});

const dashboardsOnly: ShareScope = { dashboardIds: ['overview'], explore: false };
const spec = (field: { table: string; column: string }, agg?: 'SUM'): VizSpec => ({
  chartType: 'table',
  columns: [{ id: 'a', field: { kind: 'column', ...field }, role: agg ? 'measure' : 'dimension', agg }],
  rows: [],
  tooltip: [],
  filters: []
});

describe('what a link shares', () => {
  it('sends viewers the shared dashboards and their worksheets, without where the data comes from', () => {
    const p = sharedProject(project, dashboardsOnly);
    expect(p.dashboards.map((d) => d.id)).toEqual(['overview']);
    // "Running total by quarter" is on no dashboard, so it stays here.
    expect(p.worksheets.map((w) => w.id).sort()).toEqual(['category', 'custvalue', 'heat', 'kpis', 'ratio', 'segment', 'top', 'trend']);
    expect(p.model.tables.every((t) => t.source.path === '' && !t.source.connection && !t.source.query)).toBe(true);
    expect(p.explorations).toEqual([]);
    const explored = {
      ...project,
      explorations: [
        {
          id: 'e',
          name: 'E',
          fields: [],
          measure: { field: { kind: 'column' as const, table: 'orders', column: 'sales' }, agg: 'SUM' as const },
          topN: 8,
          links: 'both' as const,
          colorBy: 'field' as const
        }
      ]
    };
    expect(sharedProject(explored, { dashboardIds: [], explore: true }).explorations?.length).toBe(1);
    expect(sharedProject(explored, dashboardsOnly).explorations).toEqual([]);
  });

  it('lets a dashboards-only link read only the fields its dashboards use', () => {
    const allowed = dashboardFields(project, dashboardsOnly);
    expect(allowed.has('c:orders:sales')).toBe(true);
    expect(() =>
      viewerModel(project.model, dashboardsOnly, allowed, { model: project.model, spec: spec({ table: 'orders', column: 'sales' }, 'SUM') })
    ).not.toThrow();
    // The dashboards never show unit prices, nor do they filter by them.
    expect(() => viewerModel(project.model, dashboardsOnly, allowed, { model: project.model, spec: spec({ table: 'orders', column: 'unit_price' }) })).toThrow(
      ShareDenied
    );
    const sneaky = {
      ...spec({ table: 'orders', column: 'sales' }, 'SUM'),
      filters: [{ id: 'f', kind: 'range' as const, field: { kind: 'column' as const, table: 'orders', column: 'unit_price' }, min: 100 }]
    };
    expect(() => viewerModel(project.model, dashboardsOnly, allowed, { model: project.model, spec: sneaky })).toThrow(ShareDenied);
  });

  it("runs viewers' queries on the owner's model, taking only a what-if calculation from them", () => {
    const scope = { dashboardIds: [], explore: true };
    const theirs = {
      ...project.model,
      tables: [],
      calcs: [
        { id: 'profit_ratio', name: 'Profit ratio', formula: '1' },
        { id: WHATIF_CALC_ID, name: 'What-if scenario', formula: '[sales] * 2' }
      ]
    };
    const m = viewerModel(project.model, scope, new Set(), { model: theirs, spec: spec({ table: 'orders', column: 'sales' }) });
    expect(m.tables).toBe(project.model.tables);
    expect(m.calcs.find((c) => c.id === 'profit_ratio')?.formula).toBe(project.model.calcs.find((c) => c.id === 'profit_ratio')?.formula);
    expect(m.calcs.find((c) => c.id === WHATIF_CALC_ID)?.formula).toBe('[sales] * 2');
  });
});

describe('the share server', () => {
  let server: ShareServer;
  let base: string;
  let changes = 0;

  beforeAll(async () => {
    server = new ShareServer({ engine, rendererDir: join(dir, 'renderer'), cloudflared: () => null, onChange: () => changes++ });
    const s = await server.start('local', dashboardsOnly, project);
    base = s.localUrl ?? '';
  });
  afterAll(() => server.stop());

  const post = (body: unknown): Promise<Response> =>
    fetch(`${base}api/query`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  it('answers only under its secret link', async () => {
    expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{24}\/$/);
    const origin = new URL(base).origin;
    expect((await fetch(`${origin}/`)).status).toBe(404);
    expect((await fetch(`${origin}/wrong-token-wrong-token1/`)).status).toBe(404);
    const noSlash = await fetch(base.slice(0, -1), { redirect: 'manual' });
    expect(noSlash.status).toBe(302);
    const page = await fetch(base);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(page.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await (await fetch(`${base}assets/app.js`)).text()).toBe('console.log(1)');
    // Nothing outside the app's own files.
    expect((await fetch(`${base}..%2F..%2Fsecret.txt`)).status).toBe(404);
    expect((await fetch(`${base}%2e%2e/secret.txt`)).status).toBe(404);
  });

  it('serves the shared project and runs dashboard queries', async () => {
    const shared = (await (await fetch(`${base}api/shared`)).json()) as { project: Project };
    expect(shared.project.dashboards[0].name).toBe('Sales overview');
    expect(JSON.stringify(shared.project)).not.toContain('orders.csv');

    const ws = project.worksheets.find((w) => w.id === 'category');
    const r = await post({ requestId: 'v1', model: shared.project.model, spec: ws?.spec });
    expect(r.status).toBe(200);
    const result = (await r.json()) as { rows: unknown[][] };
    expect(result.rows.length).toBeGreaterThan(0);

    expect((await post({ requestId: 'v2', model: shared.project.model, spec: spec({ table: 'orders', column: 'unit_price' }) })).status).toBe(403);
    expect((await post({ nonsense: true })).status).toBe(400);
    const bad = await fetch(`${base}api/query`, { method: 'POST', body: '{not json' });
    expect(bad.status).toBe(400);
  });

  it("tells viewers when the owner's project or data changed", async () => {
    const v0 = (await (await fetch(`${base}api/version`)).json()) as { version: number; dataVersion: number };
    // A change outside what is shared does not count.
    server.setProject({ ...project, worksheets: project.worksheets.map((w) => (w.id === 'running' ? { ...w, name: 'Renamed' } : w)) });
    const v1 = (await (await fetch(`${base}api/version`)).json()) as { version: number; dataVersion: number };
    expect(v1.version).toBe(v0.version);
    server.setProject({ ...project, dashboards: project.dashboards.map((d) => ({ ...d, name: 'Renamed overview' })) });
    server.dataChanged();
    const v2 = (await (await fetch(`${base}api/version`)).json()) as { version: number; dataVersion: number };
    expect(v2.version).toBe(v0.version + 1);
    expect(v2.dataVersion).toBe(v0.dataVersion + 1);
    expect(server.status().viewers).toBe(1);
  });

  it('ends the link when sharing stops, and a new share has a new link', async () => {
    const old = base;
    const s = await server.stop('because');
    expect(s).toMatchObject({ running: false, ended: 'because' });
    await expect(fetch(`${old}api/version`)).rejects.toThrow();
    const again = await server.start('local', dashboardsOnly, project);
    expect(again.localUrl).not.toBe(old);
    base = again.localUrl ?? '';
    expect(changes).toBeGreaterThan(0);
  });

  it('warns when the firewall keeps other devices out of the network link, and fixes it', async () => {
    let allowed: string[] = [];
    const s = new ShareServer({
      engine,
      rendererDir: join(dir, 'renderer'),
      cloudflared: () => null,
      firewall: {
        check: async () => ({ networks: ['Public'], blocked: allowed.includes('Public') ? [] : ['Public'] }),
        allow: async (kinds) => void (allowed = kinds)
      }
    });
    try {
      const first = await s.start('network', dashboardsOnly, project);
      expect(first.firewall).toBeUndefined();
      await new Promise((r) => setTimeout(r, 20));
      expect(s.status().firewall).toEqual({ networks: ['Public'], blocked: ['Public'] });
      const after = await s.allowFirewall();
      expect(allowed).toEqual(['Public']);
      expect(after.firewall?.blocked).toEqual([]);
      // Only the network link listens beyond this computer.
      const local = await s.start('local', dashboardsOnly, project);
      expect(local.firewall).toBeUndefined();
    } finally {
      await s.stop();
    }
  });

  it('says why when it cannot get cloudflared for an internet link', async () => {
    const s = new ShareServer({ engine, rendererDir: join(dir, 'renderer'), cloudflared: () => null });
    await s.start('internet', dashboardsOnly, project);
    await new Promise((r) => setTimeout(r, 20));
    expect(s.status()).toMatchObject({ tunnel: 'failed', cloudflared: false });
    expect(s.status().error).toMatch(/cloudflared/);
    expect(s.status().internetUrl).toBeUndefined();
    await s.stop();
  });
});

describe('the firewall check', () => {
  it("reads Windows' network kinds", () => {
    expect(kindOf('Public')).toBe('Public');
    expect(kindOf('Private')).toBe('Private');
    expect(kindOf('DomainAuthenticated')).toBe('Domain');
    expect(kindOf('Something')).toBeNull();
  });

  it('blocks where no rule allows the app, or a rule blocks it', () => {
    expect(blockedOn(['Public'], ['Public', 'Private'], [])).toEqual(['Public']);
    expect(blockedOn(['Public'], ['Public'], [{ action: 'Allow', profile: 'Private' }])).toEqual(['Public']);
    expect(blockedOn(['Public', 'Private'], ['Public', 'Private'], [{ action: 'Allow', profile: 'Private, Public' }])).toEqual([]);
    expect(blockedOn(['Public'], ['Public'], [{ action: 'Allow', profile: 'Any' }])).toEqual([]);
    // A block rule wins over an allow rule, as in Windows.
    expect(
      blockedOn(
        ['Private'],
        ['Private'],
        [
          { action: 'Allow', profile: 'Any' },
          { action: 'Block', profile: 'Private' }
        ]
      )
    ).toEqual(['Private']);
    // With that network's firewall off, nothing is blocked.
    expect(blockedOn(['Public'], ['Private'], [])).toEqual([]);
  });

  it('says nothing off Windows', async () => {
    expect(await checkFirewall('/usr/bin/x', 'linux')).toBeNull();
  });
});

describe('the internet link', () => {
  it("reads the tunnel's address from cloudflared's output", () => {
    const out = [
      '2026-12-21T10:00:00Z INF Requesting new quick Tunnel on trycloudflare.com...',
      '2026-12-21T10:00:02Z INF +--------------------------------------------------------------------------------------------+',
      '2026-12-21T10:00:02Z INF |  https://brave-otter-lamp-quiet.trycloudflare.com                                          |',
      '2026-12-21T10:00:02Z INF +--------------------------------------------------------------------------------------------+'
    ].join('\n');
    expect(tunnelUrl(out)).toBe('https://brave-otter-lamp-quiet.trycloudflare.com');
    expect(tunnelUrl('INF Requesting new quick Tunnel on trycloudflare.com...')).toBeNull();
    expect(tunnelUrl('failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp: no such host')).toBeNull();
  });

  it('finds cloudflared where its installers put it', () => {
    const bin = join(dir, 'Program Files', 'cloudflared');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'cloudflared.exe'), '');
    expect(findCloudflared({ PATH: '', ProgramFiles: join(dir, 'Program Files') }, 'win32')).toBe(join(bin, 'cloudflared.exe'));
    expect(findCloudflared({ PATH: '', CLOUDFLARED_PATH: join(bin, 'cloudflared.exe') }, 'win32')).toBe(join(bin, 'cloudflared.exe'));
    expect(findCloudflared({ PATH: join(dir, 'nowhere') }, 'win32')).toBeNull();
  });
});
