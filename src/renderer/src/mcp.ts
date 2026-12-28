// Carries out the tools Claude Desktop or ChatGPT calls (see docs/CLAUDE-DESKTOP.md), with the same actions as the
// app's own buttons, so each change shows on screen, goes into undo, and is announced in a toast.
import type { McpCall } from '@shared/api';
import { checkFormula } from '@shared/formula/check';
import { ArgError, chartSpec, findByName, findTable, freeSlot, projectSummary, querySpec, resolveField, uniqueName } from '@shared/mcp/build';
import { isToolName, TOOL_ARGS, type ToolArgs, type ToolName, type ToolResult } from '@shared/mcp/tools';
import type { Dashboard, QueryResult, Scalar } from '@shared/types';
import { applyOpened, importSource, saveProject } from './actions';
import { newId } from './ids';
import { newDashboard, useStore } from './store';

const s = (): ReturnType<typeof useStore.getState> => useStore.getState();

const text = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) }] });

/** The assistant whose tool is being carried out: Claude or ChatGPT. */
let assistant = 'Claude';

/** Tells the person what the assistant just did. */
function announce(what: string): void {
  s().toast('info', `${assistant}: ${what}`);
}

function baseName(path: string): string {
  return (path.split(/[\\/]/).pop() ?? path).replace(/\.[^.]+$/, '');
}

function isAbsolute(path: string): boolean {
  return /^([a-zA-Z]:[\\/]|\\\\|\/)/.test(path);
}

function screenName(): string | undefined {
  const st = s();
  const p = st.project;
  if (st.view === 'worksheet') return p.worksheets.find((w) => w.id === st.worksheetId)?.name;
  if (st.view === 'dashboard') return p.dashboards.find((d) => d.id === st.dashboardId)?.name;
  if (st.view === 'story') return p.stories?.find((x) => x.id === st.storyId)?.name;
  if (st.view === 'data') return p.model.tables.find((t) => t.id === st.tableId)?.name;
  return undefined;
}

async function runQuery(spec: Parameters<typeof window.ontology.query>[0]['spec'], maxRows: number): Promise<QueryResult> {
  return window.ontology.query({ requestId: newId('q'), model: s().project.model, spec, maxRows });
}

function table(r: QueryResult, max = Infinity): { columns: string[]; rows: Scalar[][]; total?: Scalar[][]; truncated?: boolean; warnings?: string[] } {
  return {
    columns: r.columns.map((c) => c.label),
    rows: r.rows.slice(0, max),
    ...(r.total ? { total: r.total } : {}),
    ...(r.truncated || r.rows.length > max ? { truncated: true } : {}),
    ...(r.warnings.length ? { warnings: r.warnings } : {})
  };
}

type Impl = { [N in ToolName]?: (a: ToolArgs<N>) => Promise<ToolResult> };

const tools: Impl = {
  async get_project() {
    const st = s();
    return text(projectSummary(st.project, { view: st.view, name: screenName(), path: st.path, dirty: st.dirty }));
  },

  async preview_table(a) {
    const t = findTable(s().project, a.table);
    const r = await window.ontology.preview(t, a.limit, a.offset);
    return text({ table: t.name, totalRows: r.total, columns: r.columns, rows: r.rows });
  },

  async profile_column(a) {
    const p = s().project;
    const ref = resolveField(p, a);
    if (ref.kind !== 'column') throw new ArgError('Only columns of tables can be profiled, not calculations.');
    const t = p.model.tables.find((x) => x.id === ref.table)!;
    return text({ table: t.name, ...(await window.ontology.profile(t, ref.column)) });
  },

  async query_data(a) {
    const spec = querySpec(s().project, a, newId);
    return text(table(await runQuery(spec, a.limit)));
  },

  async create_chart(a) {
    const p = s().project;
    const spec = chartSpec(p, a, newId);
    let id: string;
    let name: string;
    if (a.worksheet) {
      const ws = findByName(p.worksheets, a.worksheet, 'worksheet');
      id = ws.id;
      name = a.name
        ? uniqueName(
            a.name,
            p.worksheets.filter((w) => w.id !== ws.id).map((w) => w.name)
          )
        : ws.name;
      s().update((d) => {
        const w = d.worksheets.find((x) => x.id === id)!;
        w.spec = spec;
        w.name = name;
      });
    } else {
      id = newId('w');
      name = uniqueName(
        a.name ?? 'Chart',
        p.worksheets.map((w) => w.name)
      );
      s().update((d) => {
        d.worksheets.push({ id, name, spec });
      });
    }
    s().go('worksheet', id);
    announce(`${a.worksheet ? 'changed' : 'made'} the chart ${name}`);
    // Run it once, so a chart that cannot be drawn is reported now and Claude sees the numbers.
    const r = await runQuery(spec, 1000);
    return text({ worksheet: name, chartType: spec.chartType, data: table(r, 30), tip: 'Call screenshot to see the chart.' });
  },

  async add_to_dashboard(a) {
    const p = s().project;
    const ws = findByName(p.worksheets, a.worksheet, 'worksheet');
    let dash: Dashboard | undefined = a.dashboard
      ? p.dashboards.find((d) => d.name.trim().toLowerCase() === a.dashboard!.trim().toLowerCase())
      : p.dashboards[0];
    const created = !dash;
    if (!dash) dash = newDashboard(a.dashboard ?? 'Dashboard 1');
    const dashId = dash.id;
    const pageId = (s().dashboardId === dashId && s().pageId) || dash.pages[0].id;
    s().update((d) => {
      if (created) d.dashboards.push(dash!);
      const page = d.dashboards.find((x) => x.id === dashId)!.pages.find((x) => x.id === pageId)!;
      page.tiles.push({
        id: newId('x'),
        kind: 'worksheet',
        worksheetId: ws.id,
        layout: freeSlot(
          page.tiles.map((t) => t.layout),
          a.width,
          a.height
        )
      });
    });
    s().go('dashboard', dashId);
    s().setPage(pageId);
    announce(`added ${ws.name} to ${dash.name}`);
    return text(`Added "${ws.name}" to the dashboard "${dash.name}"${created ? ', a new dashboard' : ''}.`);
  },

  async add_calculation(a) {
    const p = s().project;
    if (p.model.calcs.some((c) => c.name.trim().toLowerCase() === a.name.trim().toLowerCase()))
      throw new ArgError(`A calculation named "${a.name}" already exists.`);
    let r: ReturnType<typeof checkFormula>;
    try {
      r = checkFormula(a.formula, p.model);
    } catch (e) {
      throw new ArgError(`The formula has an error: ${(e as Error).message}`);
    }
    s().update((d) => {
      d.model.calcs.push({ id: newId('k'), name: a.name.trim(), formula: a.formula });
    });
    announce(`added the calculation ${a.name}`);
    return text(`Saved "${a.name}" (${r.vtype}${r.level === 'agg' ? ', adds up by itself' : ''}). Use it by name in charts and queries.`);
  },

  async open_view(a) {
    const p = s().project;
    if (a.view === 'data' && a.name) s().selectTable(findTable(p, a.name).id);
    let id: string | undefined;
    if (a.name && a.view === 'worksheet') id = findByName(p.worksheets, a.name, 'worksheet').id;
    if (a.name && a.view === 'dashboard') id = findByName(p.dashboards, a.name, 'dashboard').id;
    if (a.name && a.view === 'story') id = findByName(p.stories ?? [], a.name, 'story').id;
    if (a.name && a.view === 'explore') id = findByName(p.explorations ?? [], a.name, 'exploration').id;
    s().go(a.view, id);
    return text(`Showing ${a.view}${screenName() ? `: ${screenName()}` : ''}.`);
  },

  async import_file(a) {
    if (!isAbsolute(a.path)) throw new ArgError('Give the full path of the file, such as C:\\Data\\sales.xlsx.');
    const { sheets, ...src } = await window.ontology.sourceFromPath(a.path);
    let name =
      a.name ??
      (src.folder
        ? (a.path
            .replace(/[\\/]+$/, '')
            .split(/[\\/]/)
            .pop() ?? 'Folder')
        : baseName(a.path));
    if (src.format === 'sqlite') {
      const found = await window.ontology.listDbTables(src);
      const pick = a.table ? found.find((t) => t.name.toLowerCase() === a.table!.toLowerCase()) : found.length === 1 ? found[0] : undefined;
      if (!pick) throw new ArgError(`Say which table to import with "table". Tables in this file: ${found.map((t) => t.name).join(', ') || 'none'}.`);
      src.table = { schema: pick.schema, name: pick.name };
      if (!a.name) name = pick.name;
    } else if (a.sheet) {
      if (src.format !== 'excel') throw new ArgError('Only Excel files have sheets.');
      if (sheets && !sheets.includes(a.sheet)) throw new ArgError(`No sheet "${a.sheet}". Sheets: ${sheets.join(', ')}.`);
      src.sheet = a.sheet;
      if (!a.name) name = `${name} (${a.sheet})`;
    }
    s().setBusy(`Importing ${name}…`);
    try {
      const t = await importSource(src, name);
      announce(`imported ${t.name}`);
      return text({
        table: t.name,
        rows: t.rowCount,
        columns: t.columns.map((c) => `${c.name} (${c.override ?? c.type})`),
        ...(sheets && sheets.length > 1 && !a.sheet ? { note: `Imported the first sheet. Other sheets: ${sheets.slice(1).join(', ')}.` } : {})
      });
    } finally {
      s().setBusy(null);
    }
  },

  async open_project(a) {
    if (!a.path && !a.sample) throw new ArgError('Give the path of a project file, or a sample.');
    if (a.path && !isAbsolute(a.path)) throw new ArgError('Give the full path of the project file.');
    if (s().dirty && !a.discardChanges)
      throw new ArgError('The open project has unsaved changes. Ask the person whether to save them first, or call again with discardChanges: true.');
    s().setBusy('Opening project…');
    try {
      const r = a.sample ? await window.ontology.openSample(a.sample) : await window.ontology.openProject(a.path);
      if (!r) throw new Error('The project was not opened.');
      applyOpened(r);
      announce(`opened ${r.project.name}`);
      return tools.get_project!({});
    } finally {
      s().setBusy(null);
    }
  },

  async save_project() {
    await saveProject(false);
    const st = s();
    return text(st.dirty ? 'The project was not saved: the person cancelled, or saving failed (see the app).' : `Saved to ${st.path}.`);
  },

  async undo() {
    if (!s().past.length) return text('There is nothing to undo.');
    s().undo();
    announce('undid the last change');
    return text('Undone.');
  }
};

function argError(e: { issues: { path: PropertyKey[]; message: string }[] }): string {
  return e.issues.map((i) => `${i.path.map(String).join('.') || 'arguments'}: ${i.message}`).join('; ');
}

async function execute(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  if (!isToolName(name)) throw new ArgError(`Unknown tool ${name}`);
  const parsed = TOOL_ARGS[name].safeParse(args);
  if (!parsed.success) throw new ArgError(`Invalid arguments. ${argError(parsed.error)}`);
  const impl = tools[name] as ((a: unknown) => Promise<ToolResult>) | undefined;
  if (!impl) throw new ArgError(`${name} is not available here.`);
  return impl(parsed.data);
}

async function run(call: McpCall): Promise<void> {
  let result: ToolResult;
  assistant = call.client || 'Claude';
  try {
    result = await execute(call.name, call.args);
  } catch (e) {
    result = { content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true };
  }
  await window.ontology.mcpReply(call.callId, { result });
}

/** Starts carrying out Claude's tools. Returns a function that stops it. */
export function startMcp(): () => void {
  return window.ontology.onMcpCall((call) => void run(call));
}
