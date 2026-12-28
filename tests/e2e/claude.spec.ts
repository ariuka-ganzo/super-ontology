import { expect, test } from '@playwright/test';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, ROOT, shot } from './helpers';

/** Where the app listens, as it saved it next to its tool list. */
const socketOf = (toolsFile: string): string => (JSON.parse(readFileSync(toolsFile, 'utf8')) as { socket: string }).socket;

/** A pretend Claude Desktop: starts the bridge the way Claude does and talks MCP through it. */
class Client {
  private buf = '';
  private nextId = 1;
  private readonly waiting = new Map<number, (msg: Record<string, unknown>) => void>();

  constructor(readonly proc: ChildProcessWithoutNullStreams) {
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      this.buf += chunk;
      let nl: number;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const msg = JSON.parse(this.buf.slice(0, nl)) as Record<string, unknown>;
        this.buf = this.buf.slice(nl + 1);
        this.waiting.get(msg['id'] as number)?.(msg);
      }
    });
  }

  static start(execPath: string, bridge: string, socket: string, toolsFile: string, extra: string[] = []): Client {
    const proc = spawn(execPath, [bridge, '--socket', socket, '--tools', toolsFile, '--launch', '[]', ...extra], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    });
    return new Client(proc);
  }

  request(method: string, params?: object): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  notify(method: string): void {
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
  }

  async tool(name: string, args: object = {}): Promise<{ content: { type: string; text?: string; data?: string }[]; isError?: boolean }> {
    const r = await this.request('tools/call', { name, arguments: args });
    return r['result'] as { content: { type: string; text?: string; data?: string }[]; isError?: boolean };
  }

  async json(name: string, args: object = {}): Promise<Record<string, unknown>> {
    const r = await this.tool(name, args);
    expect(r.isError, r.content[0]?.text).toBeFalsy();
    return JSON.parse(r.content[0].text!) as Record<string, unknown>;
  }

  close(): void {
    this.proc.stdin.end();
    this.proc.kill();
  }
}

test('Claude Desktop: makes a chart and a dashboard through the bridge', async () => {
  const s = await launch({ firstRun: false, files: [join(ROOT, 'samples', 'sample.ontology')], env: { ONTOLOGY_CLAUDE: '1' } });
  let client: Client | null = null;
  try {
    const { app, page, userData } = s;
    await expect(page.locator('nav').getByText('Sales by category')).toBeVisible();
    const { execPath, appPath } = await app.evaluate(({ app: a }) => ({ execPath: process.execPath, appPath: a.getAppPath() }));
    const bridge = join(appPath.replace(/app\.asar$/, 'app.asar.unpacked'), 'out', 'main', 'mcp-bridge.js');
    expect(existsSync(bridge)).toBe(true);
    const toolsFile = join(userData, 'claude-tools.json');
    await expect.poll(() => existsSync(toolsFile)).toBe(true);
    client = Client.start(execPath, bridge, socketOf(toolsFile), toolsFile);

    const init = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect((init['result'] as { serverInfo: { name: string } }).serverInfo.name).toBe('super-ontology');
    client.notify('notifications/initialized');
    const list = await client.request('tools/list');
    expect((list['result'] as { tools: { name: string }[] }).tools.map((t) => t.name)).toContain('create_chart');

    // Claude looks at the project first.
    const project = await client.json('get_project');
    expect((project['tables'] as { name: string }[]).map((t) => t.name)).toEqual(['Orders', 'Customers', 'Products']);

    // A question answered with numbers, through the model's links (sales by customer segment).
    const q = await client.json('query_data', {
      dimensions: [{ column: 'segment' }],
      measures: [{ column: 'sales' }],
      sort: { column: 'sales', direction: 'desc' }
    });
    expect(q['columns']).toEqual(['segment', 'Sum of sales']);
    const rows = q['rows'] as [string, number][];
    expect(rows.length).toBeGreaterThan(1);
    expect(rows[0][1]).toBeGreaterThanOrEqual(rows[1][1]);

    // A chart, shown in the app.
    const chart = await client.json('create_chart', {
      name: 'Sales by channel',
      chartType: 'bar',
      columns: [{ column: 'channel' }],
      rows: [{ column: 'sales' }],
      showTotal: true
    });
    expect(chart['worksheet']).toBe('Sales by channel');
    await expect(page.locator('nav').getByText('Sales by channel')).toBeVisible();
    await expect(page.getByTestId('chart-box').getByTestId('echart')).toBeVisible();
    await expect(page.getByTestId('show-total')).toBeChecked();
    await expect(page.getByText('Claude: made the chart Sales by channel')).toBeVisible();

    // Mistakes come back as explanations, not failures of the connection.
    const bad = await client.tool('create_chart', { rows: [{ column: 'revenue' }] });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toMatch(/No column or calculation named "revenue"/);

    // On a dashboard of its own.
    const added = await client.tool('add_to_dashboard', { worksheet: 'Sales by channel', dashboard: 'Claude board' });
    expect(added.content[0].text).toMatch(/new dashboard/);
    await expect(page.locator('.react-grid-item')).toHaveCount(1);

    // Claude can see the window.
    const pic = await client.tool('screenshot');
    expect(pic.content[0].type).toBe('image');
    expect(pic.content[0].data!.startsWith('iVBORw0KGgo')).toBe(true); // PNG
    await shot(page, 'claude-dashboard');

    // And every change can be undone.
    await client.tool('undo');
    const after = await client.json('get_project');
    expect((after['dashboards'] as { name: string; pages: { tiles: string[] }[] }[]).some((d) => d.name === 'Claude board')).toBe(false);
    expect(s.errors).toEqual([]);
  } finally {
    client?.close();
    await s.app.close();
  }
});

test('ChatGPT: the same bridge, with the notes naming ChatGPT', async () => {
  const s = await launch({ firstRun: false, files: [join(ROOT, 'samples', 'sample.ontology')], env: { ONTOLOGY_CLAUDE: '1' } });
  let client: Client | null = null;
  try {
    const { app, page, userData } = s;
    await expect(page.locator('nav').getByText('Sales by category')).toBeVisible();
    const { execPath, appPath } = await app.evaluate(({ app: a }) => ({ execPath: process.execPath, appPath: a.getAppPath() }));
    const bridge = join(appPath.replace(/app\.asar$/, 'app.asar.unpacked'), 'out', 'main', 'mcp-bridge.js');
    const toolsFile = join(userData, 'claude-tools.json');
    await expect.poll(() => existsSync(toolsFile)).toBe(true);
    // As ChatGPT starts it: the entry Help > Connect to ChatGPT writes adds --client ChatGPT.
    client = Client.start(execPath, bridge, socketOf(toolsFile), toolsFile, ['--client', 'ChatGPT']);
    await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex-mcp-client', version: '1' } });
    client.notify('notifications/initialized');
    await client.json('create_chart', { name: 'Sales by region', chartType: 'bar', columns: [{ column: 'region' }], rows: [{ column: 'sales' }] });
    await expect(page.getByText('ChatGPT: made the chart Sales by region')).toBeVisible();
    expect(s.errors).toEqual([]);
  } finally {
    client?.close();
    await s.app.close();
  }
});

test('Claude Desktop: the bridge starts without the app, from the saved tool list', async () => {
  const s = await launch({ firstRun: false, env: { ONTOLOGY_CLAUDE: '1' } });
  const { execPath, appPath } = await s.app.evaluate(({ app: a }) => ({ execPath: process.execPath, appPath: a.getAppPath() }));
  const toolsFile = join(s.userData, 'claude-tools.json');
  await expect.poll(() => existsSync(toolsFile)).toBe(true);
  await s.app.close();
  const bridge = join(appPath.replace(/app\.asar$/, 'app.asar.unpacked'), 'out', 'main', 'mcp-bridge.js');
  // The app is closed and the bridge may not start it: opening Claude must not open Super Ontology.
  const client = Client.start(execPath, bridge, socketOf(toolsFile), toolsFile);
  try {
    const init = await client.request('initialize', { protocolVersion: '2025-03-26' });
    expect((init['result'] as { protocolVersion: string }).protocolVersion).toBe('2025-03-26');
    const list = await client.request('tools/list');
    expect((list['result'] as { tools: unknown[] }).tools.length).toBeGreaterThan(10);
    expect(await client.request('ping')).toEqual({ jsonrpc: '2.0', id: 3, result: {} });
  } finally {
    client.close();
  }
});
