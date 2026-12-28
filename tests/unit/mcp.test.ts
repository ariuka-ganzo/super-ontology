import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ArgError, chartSpec, freeSlot, projectSummary, querySpec, resolveField, shelfItem, uniqueName } from '@shared/mcp/build';
import { handleMessage, LineReader, SUPPORTED_VERSIONS } from '@shared/mcp/protocol';
import { shelfArg, TOOL_ARGS, toolDefs, type ToolResult } from '@shared/mcp/tools';
import { projectSchema } from '@shared/schema';
import type { Project } from '@shared/types';
import { addToClaude, claudeConfigPaths, isInClaude, removeFromClaude, serverEntry, socketPath } from '../../src/main/mcp/claudeConfig';

function project(): Project {
  return {
    formatVersion: 8,
    name: 'Shop',
    model: {
      tables: [
        {
          id: 't1',
          name: 'Orders',
          source: { path: 'orders.csv', format: 'csv' },
          rowCount: 10,
          columns: [
            { name: 'Order ID', sourceType: 'BIGINT', type: 'integer' },
            { name: 'Region', sourceType: 'VARCHAR', type: 'string' },
            { name: 'Sales', sourceType: 'DOUBLE', type: 'number' },
            { name: 'Order Date', sourceType: 'DATE', type: 'date' },
            { name: 'Store', sourceType: 'VARCHAR', type: 'string' }
          ]
        },
        {
          id: 't2',
          name: 'Stores',
          source: { path: 'stores.csv', format: 'csv' },
          rowCount: 3,
          columns: [
            { name: 'Store', sourceType: 'VARCHAR', type: 'string' },
            { name: 'City', sourceType: 'VARCHAR', type: 'string' }
          ]
        }
      ],
      relationships: [{ id: 'r1', fromTable: 't1', fromColumn: 'Store', toTable: 't2', toColumn: 'Store', cardinality: 'many-to-one' }],
      calcs: [
        { id: 'k1', name: 'Average sale', formula: 'SUM([Sales]) / COUNTD([Order ID])' },
        { id: 'k2', name: 'Big', formula: '[Sales] > 100' }
      ]
    },
    worksheets: [{ id: 'w1', name: 'Sheet 1', spec: { chartType: 'auto', columns: [], rows: [], tooltip: [], filters: [] } }],
    dashboards: [{ id: 'd1', name: 'Dashboard 1', pages: [{ id: 'p1', name: 'Page 1', tiles: [] }] }]
  };
}

let n = 0;
const newId = (prefix: string): string => `${prefix}${++n}`;

describe('Claude connection: names to fields', () => {
  it('finds columns by name, in any case, and calculations', () => {
    const p = project();
    expect(resolveField(p, { column: 'sales' })).toEqual({ kind: 'column', table: 't1', column: 'Sales' });
    expect(resolveField(p, { table: 'stores', column: 'Store' })).toEqual({ kind: 'column', table: 't2', column: 'Store' });
    expect(resolveField(p, { column: 'Average sale' })).toEqual({ kind: 'calc', id: 'k1' });
  });

  it('explains what is wrong, so Claude can fix the call', () => {
    const p = project();
    expect(() => resolveField(p, { column: 'Store' })).toThrow(/Several tables have a column "Store": "Orders", "Stores"/);
    expect(() => resolveField(p, { column: 'Profit' })).toThrow(ArgError);
    expect(() => resolveField(p, { table: 'Orders', column: 'Profit' })).toThrow(/Its columns: "Order ID", "Region"/);
    expect(() => resolveField(p, { table: 'Customers', column: 'x' })).toThrow(/Tables: "Orders", "Stores"/);
  });

  it('picks roles, aggregations and date levels as the app does', () => {
    const p = project();
    const parse = (a: object): ReturnType<typeof shelfItem> => shelfItem(p, shelfArg.parse(a), newId);
    expect(parse({ column: 'Sales' })).toMatchObject({ role: 'measure', agg: 'SUM' });
    expect(parse({ column: 'Order ID' })).toMatchObject({ role: 'dimension' }); // an id does not add up
    expect(parse({ column: 'Region', agg: 'COUNTD' })).toMatchObject({ role: 'measure', agg: 'COUNTD' });
    expect(parse({ column: 'Order Date' })).toMatchObject({ role: 'dimension', dateLevel: 'month' });
    expect(parse({ column: 'Order Date', dateLevel: 'year' })).toMatchObject({ dateLevel: 'year' });
    const avg = parse({ column: 'Average sale' });
    expect(avg.role).toBe('measure');
    expect(avg.agg).toBeUndefined(); // already adds up
  });

  it('builds a chart that the project file accepts', () => {
    const p = project();
    const a = TOOL_ARGS.create_chart.parse({
      name: 'Sales by region',
      chartType: 'bar',
      columns: [{ column: 'Region' }],
      rows: [{ column: 'Sales' }],
      filters: [
        { column: 'Region', values: ['East'], exclude: true },
        { column: 'Order Date', min: '2025-01-01' }
      ],
      sort: { column: 'Sales' },
      showTotal: true
    });
    const spec = chartSpec(p, a, newId);
    expect(spec.chartType).toBe('bar');
    expect(spec.filters.map((f) => f.kind)).toEqual(['values', 'range']);
    expect(spec.sort).toEqual({ itemId: spec.rows[0].id, dir: 'desc' });
    expect(spec.showTotal).toBe(true);
    p.worksheets.push({ id: 'w2', name: 'Sales by region', spec });
    expect(() => projectSchema.parse(p)).not.toThrow();
    expect(() => chartSpec(p, TOOL_ARGS.create_chart.parse({}), newId)).toThrow(/at least one field/);
    expect(() => chartSpec(p, TOOL_ARGS.create_chart.parse({ rows: [{ column: 'Sales' }], sort: { column: 'City' } }), newId)).toThrow(/sort/);
    expect(() => chartSpec(p, TOOL_ARGS.create_chart.parse({ rows: [{ column: 'Sales' }], filters: [{ column: 'Region' }] }), newId)).toThrow(/needs values/);
  });

  it('builds queries with dimensions across and measures as values', () => {
    const spec = querySpec(project(), TOOL_ARGS.query_data.parse({ dimensions: [{ column: 'Sales' }], measures: [{ column: 'Region' }] }), newId);
    expect(spec.chartType).toBe('table');
    expect(spec.columns[0]).toMatchObject({ role: 'dimension' }); // a number asked for as a dimension stays one
    expect(spec.rows[0]).toMatchObject({ role: 'measure', agg: 'COUNTD' });
  });

  it('places tiles in the first free spot', () => {
    expect(freeSlot([], 6, 6)).toEqual({ x: 0, y: 0, w: 6, h: 6 });
    expect(freeSlot([{ x: 0, y: 0, w: 6, h: 6 }], 6, 6)).toEqual({ x: 6, y: 0, w: 6, h: 6 });
    expect(freeSlot([{ x: 0, y: 0, w: 12, h: 2 }], 6, 4)).toEqual({ x: 0, y: 2, w: 6, h: 4 });
    expect(
      freeSlot(
        [
          { x: 0, y: 0, w: 6, h: 6 },
          { x: 6, y: 0, w: 6, h: 6 }
        ],
        12,
        3
      )
    ).toEqual({ x: 0, y: 6, w: 12, h: 3 });
  });

  it('summarizes the project by name, without ids', () => {
    const p = project();
    p.worksheets[0].spec = chartSpec(p, TOOL_ARGS.create_chart.parse({ columns: [{ column: 'Region' }], rows: [{ column: 'Sales' }] }), newId);
    const sum = projectSummary(p, { view: 'worksheet', name: 'Sheet 1', path: null, dirty: true }) as Record<string, unknown>;
    expect(sum['onScreen']).toBe('worksheet: Sheet 1');
    expect(sum['links']).toEqual(['Orders.Store -> Stores.Store (many-to-one)']);
    expect(sum['worksheets']).toEqual([{ name: 'Sheet 1', chartType: 'auto', columns: ['Region'], rows: ['SUM(Sales)'] }]);
    expect(JSON.stringify(sum)).not.toMatch(/"t1"|"k1"/);
    expect(uniqueName('Chart', ['chart', 'Chart 2'])).toBe('Chart 3');
  });
});

describe('Claude connection: protocol', () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const opts = {
    version: '9.9.9',
    callTool: async (name: string, args: Record<string, unknown>): Promise<ToolResult> => {
      calls.push({ name, args });
      if (name === 'undo') throw new Error('Nothing to undo');
      return { content: [{ type: 'text', text: 'ok' }] };
    }
  };

  it('starts a session in the version the client asks for, when supported', async () => {
    const r = (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, opts)) as {
      result: { protocolVersion: string; serverInfo: { version: string }; capabilities: object };
    };
    expect(r.result.protocolVersion).toBe('2025-03-26');
    expect(r.result.serverInfo.version).toBe('9.9.9');
    expect(r.result.capabilities).toEqual({ tools: { listChanged: false } });
    const r2 = (await handleMessage({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } }, opts)) as {
      result: { protocolVersion: string };
    };
    expect(r2.result.protocolVersion).toBe(SUPPORTED_VERSIONS[0]);
  });

  it('lists every tool with a JSON Schema for its arguments', async () => {
    const r = (await handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, opts)) as { result: { tools: ReturnType<typeof toolDefs> } };
    const names = r.result.tools.map((t) => t.name);
    expect(names).toEqual(Object.keys(TOOL_ARGS));
    const chart = r.result.tools.find((t) => t.name === 'create_chart')!;
    expect(chart.inputSchema['type']).toBe('object');
    expect(chart.inputSchema).not.toHaveProperty('$schema');
    expect(r.result.tools.find((t) => t.name === 'query_data')!.annotations.readOnlyHint).toBe(true);
    expect(chart.annotations.readOnlyHint).toBe(false);
    // Arguments with defaults are optional for the client.
    expect((r.result.tools.find((t) => t.name === 'preview_table')!.inputSchema['required'] as string[]) ?? []).toEqual(['table']);
  });

  it('calls tools, and reports failures as tool errors', async () => {
    const ok = (await handleMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_project', arguments: { a: 1 } } }, opts)) as {
      result: ToolResult;
    };
    expect(ok.result.content[0]).toEqual({ type: 'text', text: 'ok' });
    expect(calls.at(-1)).toEqual({ name: 'get_project', args: { a: 1 } });
    const bad = (await handleMessage({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'undo' } }, opts)) as { result: ToolResult };
    expect(bad.result).toEqual({ content: [{ type: 'text', text: 'Nothing to undo' }], isError: true });
    const unknown = (await handleMessage({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'format_disk' } }, opts)) as {
      error: { code: number };
    };
    expect(unknown.error.code).toBe(-32602);
  });

  it('answers pings and unknown methods, and not notifications', async () => {
    expect(await handleMessage({ jsonrpc: '2.0', id: 7, method: 'ping' }, opts)).toEqual({ jsonrpc: '2.0', id: 7, result: {} });
    expect(await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, opts)).toBeNull();
    expect(await handleMessage({ jsonrpc: '2.0', id: 8, result: {} }, opts)).toBeNull();
    expect(((await handleMessage({ jsonrpc: '2.0', id: 9, method: 'sampling/x' }, opts)) as { error: { code: number } }).error.code).toBe(-32601);
    expect(((await handleMessage([1], opts)) as { error: { code: number } }).error.code).toBe(-32600);
  });

  it('splits a stream into messages, across chunks', () => {
    const got: unknown[] = [];
    const bad: string[] = [];
    const r = new LineReader(
      (m) => got.push(m),
      (l) => bad.push(l)
    );
    r.push('{"a":1}\r\n{"b"');
    r.push(':2}\n\nnot json\n{"c":');
    expect(got).toEqual([{ a: 1 }, { b: 2 }]);
    expect(bad).toEqual(['not json']);
    r.push('3}\n');
    expect(got).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }]);
  });
});

describe("Claude connection: Claude Desktop's settings", () => {
  const entry = serverEntry('C:\\App\\Super Ontology.exe', 'C:\\App\\bridge.js', '\\\\.\\pipe\\x', 'C:\\data\\tools.json', ['C:\\App\\Super Ontology.exe']);

  it('adds its entry and keeps everything else, then removes it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-config-'));
    const file = join(dir, 'Claude', 'claude_desktop_config.json');
    await addToClaude(file, entry); // no file yet
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ mcpServers: { 'super-ontology': entry } });

    const other = { command: 'uv', args: ['run', 'x'], env: { KEY: 'secret' } };
    writeFileSync(file, `\uFEFF${JSON.stringify({ mcpServers: { other }, preferences: { theme: 'dark' } })}`);
    await addToClaude(file, entry);
    const after = JSON.parse(readFileSync(file, 'utf8'));
    expect(after).toEqual({ mcpServers: { other, 'super-ontology': entry }, preferences: { theme: 'dark' } });
    expect(await isInClaude(file)).toBe(true);
    // The settings as they were before are kept once.
    expect(readFileSync(`${file}.before-super-ontology`, 'utf8')).toContain('"other"');

    expect(await removeFromClaude(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ mcpServers: { other }, preferences: { theme: 'dark' } });
    expect(await removeFromClaude(file)).toBe(false);
    expect(await isInClaude(file)).toBe(false);
  });

  it('leaves a settings file it cannot read alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-config-'));
    const file = join(dir, 'claude_desktop_config.json');
    writeFileSync(file, '{ "mcpServers": { oops');
    await expect(addToClaude(file, entry)).rejects.toThrow(/not valid JSON/);
    expect(readFileSync(file, 'utf8')).toBe('{ "mcpServers": { oops');
  });

  it('runs the bridge with the app in Node mode', () => {
    expect(entry.env).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
    expect(entry.args.slice(0, 5)).toEqual(['C:\\App\\bridge.js', '--socket', '\\\\.\\pipe\\x', '--tools', 'C:\\data\\tools.json']);
    expect(JSON.parse(entry.args[6])).toEqual(['C:\\App\\Super Ontology.exe']);
  });

  it('knows where Claude Desktop keeps its settings, and where the app listens', () => {
    const win = claudeConfigPaths({ APPDATA: 'C:\\Users\\a\\AppData\\Roaming', LOCALAPPDATA: join(tmpdir(), 'no-such-folder') }, 'win32');
    expect(win).toEqual([join('C:\\Users\\a\\AppData\\Roaming', 'Claude', 'claude_desktop_config.json')]);
    expect(claudeConfigPaths({}, 'darwin')[0]).toMatch(/Library[\\/]Application Support[\\/]Claude[\\/]claude_desktop_config\.json$/);
    expect(claudeConfigPaths({ XDG_CONFIG_HOME: '/home/a/.config' }, 'linux')[0]).toBe(join('/home/a/.config', 'Claude', 'claude_desktop_config.json'));
    const a = socketPath('C:\\Users\\a\\AppData\\Roaming\\Super Ontology', 'win32');
    expect(a).toMatch(/^\\\\\.\\pipe\\super-ontology-mcp-[0-9a-f]{12}$/);
    expect(socketPath('C:\\Users\\a\\AppData\\Roaming\\super ontology', 'win32')).toBe(a); // Windows paths ignore case
    expect(socketPath('/tmp/other', 'win32')).not.toBe(a);
    expect(socketPath('/Users/a/Library/Application Support/Super Ontology', 'darwin').length).toBeLessThan(104);
  });
});
