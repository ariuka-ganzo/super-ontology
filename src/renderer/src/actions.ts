import type { DbTable, LoadEntry, OpenProjectResult, PasswordInput } from '@shared/api';
import { afterSave, applyReloadHealth, countResults, loadEntry, recordLoad, startHistory } from './trust';
import { afterRefresh, effectiveRefresh, retryBase } from '@shared/live/refresh';
import { appendSources } from '@shared/prep/prep';
import type { Project, RefreshSetting, TableDef, TableSource } from '@shared/types';
import { askPassword, type DbImport } from './components/DatabaseDialog';
import { pickSheets } from './components/SheetPicker';
import { newId } from './ids';
import { mergeColumns, queueDependents } from './prepSync';
import { clearQueryCache } from './query';
import { newProject, useStore } from './store';

const s = (): ReturnType<typeof useStore.getState> => useStore.getState();

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function baseName(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  return name.replace(/\.[^.]+$/, '');
}

function uniqueName(name: string, taken: string[]): string {
  const lower = new Set(taken.map((t) => t.toLowerCase()));
  if (!lower.has(name.toLowerCase())) return name;
  for (let i = 2; ; i++) if (!lower.has(`${name} ${i}`.toLowerCase())) return `${name} ${i}`;
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** Imports one source as a new table. */
export async function importSource(src: TableSource, name: string, password?: PasswordInput): Promise<TableDef> {
  const id = newId('t');
  const r = await window.ontology.importTable(id, src, undefined, password);
  const table: TableDef = {
    id,
    name: uniqueName(
      name,
      s().project.model.tables.map((t) => t.name)
    ),
    source: src,
    columns: r.columns,
    rowCount: r.rowCount,
    // A folder is usually one that grows, such as one export per day: a new file is added by itself.
    ...(src.folder ? { refresh: { onChange: true } } : {})
  };
  s().update((p) => {
    p.model.tables.push(table);
    if (p.name === 'Untitled' && p.model.tables.length === 1) p.name = table.name;
  });
  markLoaded(id, r.stamp);
  recordLoad(loadEntry(table, 'import', r));
  s().selectTable(id);
  s().go('data');
  s().toast('info', `Imported ${table.name}: ${r.rowCount.toLocaleString('en-US')} rows in ${(r.elapsedMs / 1000).toFixed(2)} s`);
  return table;
}

/** Imports files into the project as new tables. A workbook with several sheets asks which ones to import. */
export async function importPaths(paths: string[]): Promise<void> {
  for (const path of paths) {
    try {
      const { sheets, ...src } = await window.ontology.sourceFromPath(path);
      if (src.format === 'sqlite') {
        await importSqlite(src);
        continue;
      }
      if (src.format === 'excel' && sheets && sheets.length > 1) {
        const chosen = await pickSheets(fileName(path), sheets, true);
        for (const sheet of chosen) {
          s().setBusy(`Importing ${baseName(path)} (${sheet})…`);
          try {
            await importSource({ ...src, sheet }, `${baseName(path)} (${sheet})`);
          } catch (e) {
            s().toast('error', `Sheet ${sheet}: ${errText(e)}`);
          } finally {
            s().setBusy(null);
          }
        }
        continue;
      }
      const name = src.folder ? fileName(path.replace(/[\\/]+$/, '')) : baseName(path);
      s().setBusy(`Importing ${name}…`);
      await importSource(src, name);
    } catch (e) {
      s().toast('error', errText(e));
    } finally {
      s().setBusy(null);
    }
  }
}

const dbTableLabel = (t: DbTable): string => (t.schema && t.schema !== 'main' ? `${t.schema}.${t.name}` : t.name);

/** Asks which tables of a SQLite file to import, and imports each as its own table. */
async function importSqlite(src: TableSource): Promise<void> {
  s().setBusy(`Reading ${fileName(src.path)}…`);
  let found: DbTable[];
  try {
    found = await window.ontology.listDbTables(src);
  } finally {
    s().setBusy(null);
  }
  if (!found.length) {
    s().toast('warning', `${fileName(src.path)} has no tables.`);
    return;
  }
  const labels = found.map(dbTableLabel);
  const chosen = found.length === 1 ? labels : await pickSheets(fileName(src.path), labels, true, 'table');
  await importDbItems(
    found.filter((t) => chosen.includes(dbTableLabel(t))).map((t) => ({ source: { ...src, table: { schema: t.schema, name: t.name } }, name: t.name }))
  );
}

/** Imports tables from a database (or the result of a query) as new tables. */
export async function importDbItems(items: DbImport[], password?: PasswordInput): Promise<void> {
  for (const item of items) {
    s().setBusy(`Importing ${item.name}…`);
    try {
      await importSource(item.source, item.name, password);
    } catch (e) {
      s().toast('error', `${item.name}: ${errText(e)}`);
    } finally {
      s().setBusy(null);
    }
  }
}

/**
 * The source to use when a table is pointed at a different file. For a workbook, keeps the table's
 * sheet when the new file has a sheet with that name, and otherwise asks. Null when cancelled.
 */
async function sourceForLocatedFile(table: TableDef, path: string): Promise<TableSource | null> {
  const { sheets, ...src } = await window.ontology.sourceFromPath(path);
  if (src.format === 'sqlite') {
    // A moved SQLite file: keep the same table when it is there, otherwise ask.
    const found = await window.ontology.listDbTables(src);
    const want = table.source.table;
    const same = want && found.find((t) => t.name === want.name && (want.schema === undefined || t.schema === want.schema));
    if (same) return { ...src, table: { schema: same.schema, name: same.name } };
    const [label] = await pickSheets(fileName(path), found.map(dbTableLabel), false, 'table');
    const pick = found.find((t) => dbTableLabel(t) === label);
    return pick ? { ...src, table: { schema: pick.schema, name: pick.name } } : null;
  }
  if (src.format !== 'excel' || !sheets || sheets.length < 2) return src;
  if (table.source.sheet && sheets.includes(table.source.sheet)) return { ...src, sheet: table.source.sheet };
  const [sheet] = await pickSheets(fileName(path), sheets, false);
  return sheet ? { ...src, sheet } : null;
}

export async function chooseAndImport(): Promise<void> {
  try {
    const paths = await window.ontology.chooseDataFiles();
    if (paths.length) await importPaths(paths);
  } catch (e) {
    s().toast('error', errText(e));
  }
}

/** Records that a table was just loaded from its source, for automatic refresh. */
export function markLoaded(tableId: string, stamp: string | null): void {
  s().setLive(tableId, afterRefresh(undefined, Date.now(), { stamp }, 0));
}

/** Reloads that are running, per table, so two reloads of one table never overlap. */
const inflight = new Map<string, Promise<ReloadOutcome>>();

export type ReloadOutcome = 'ok' | 'failed' | 'password' | 'skipped';

export interface ReloadOptions {
  /**
   * A background refresh: no busy overlay, no undo entry, no "unsaved" mark and no toast when all is
   * well. A failure keeps the data from the last load and is reported once, not on every retry. A
   * server whose password is needed is not asked for it.
   */
  quiet?: boolean;
}

/**
 * Reloads a table from its source file, folder or database and explains any column changes. For a
 * server whose password is not saved (or no longer works), asks for it and tries again.
 */
export async function reloadTable(tableId: string, newPath?: string, password?: PasswordInput, opts: ReloadOptions = {}): Promise<ReloadOutcome> {
  const running = inflight.get(tableId);
  if (running) {
    if (opts.quiet) return 'skipped';
    await running.catch(() => undefined);
  }
  const p = reloadNow(tableId, newPath, password, opts);
  inflight.set(tableId, p);
  try {
    return await p;
  } finally {
    if (inflight.get(tableId) === p) inflight.delete(tableId);
  }
}

async function reloadNow(tableId: string, newPath: string | undefined, password: PasswordInput | undefined, opts: ReloadOptions): Promise<ReloadOutcome> {
  const table = s().project.model.tables.find((t) => t.id === tableId);
  if (!table) return 'skipped';
  const quiet = !!opts.quiet;
  let askFor: string | null = null;
  let outcome: ReloadOutcome = 'ok';
  try {
    let source = table.source;
    if (newPath) {
      const located = await sourceForLocatedFile(table, newPath);
      if (!located) return 'skipped';
      source = located;
    }
    if (quiet) s().setRefreshing(tableId, true);
    else s().setBusy(`Reloading ${table.name}…`);
    // With checks, the engine runs them on the new data and keeps the old data if a blocking one fails.
    const guard = table.checks?.length ? { model: s().project.model } : undefined;
    const r = await window.ontology.importTable(tableId, source, table.steps, password, guard);
    recordLoad(
      loadEntry(
        table,
        quiet ? 'refresh' : 'reload',
        r,
        table.columns.map((c) => c.name)
      )
    );
    applyReloadHealth(table, r.health, quiet);
    const before = new Set(table.columns.map((c) => c.name));
    const after = new Set(r.columns.map((c) => c.name));
    const added = [...after].filter((c) => !before.has(c));
    const removed = [...before].filter((c) => !after.has(c));
    s().update(
      (p) => {
        const t = p.model.tables.find((x) => x.id === tableId);
        if (!t) return;
        t.source = source;
        t.columns = mergeColumns(t.columns, r.columns);
        t.rowCount = r.rowCount;
      },
      quiet ? { history: false, dirty: false } : undefined
    );
    markLoaded(tableId, r.stamp);
    s().setTableError(tableId, null);
    s().setStepError(tableId, r.stepError ?? null);
    clearQueryCache();
    s().dataChanged();
    queueDependents(tableId);
    if (added.length || removed.length) {
      const parts = [];
      if (removed.length) parts.push(`removed: ${removed.join(', ')}. Views and calculations that use them will show an error until you fix them`);
      if (added.length) parts.push(`added: ${added.join(', ')}`);
      s().toast('warning', `The columns of ${table.name} changed since the last load. ${parts.join('; ')}.`);
    } else if (!quiet && !r.health?.blocked) s().toast('info', `Reloaded ${table.name}: ${r.rowCount.toLocaleString('en-US')} rows`);
  } catch (e) {
    const err = e as Error & { code?: string };
    outcome = err.code === 'password' ? 'password' : 'failed';
    recordLoad({ tableId, at: Date.now(), trigger: quiet ? 'refresh' : 'reload', ok: false, error: err.message });
    if (quiet) {
      // The engine keeps the last good data, so views go on working; say so once.
      const prev = s().live[tableId];
      s().setLive(tableId, afterRefresh(prev, Date.now(), { error: err.message }, retryBase(effectiveRefresh(table))));
      if (!prev?.failures)
        s().toast(
          'warning',
          `${table.name} could not be refreshed, so it shows the data from the last load. ${err.message}${outcome === 'password' ? ' Click Reload to enter it.' : ''}`
        );
    } else {
      s().setTableError(tableId, err.message);
      if (outcome === 'password') askFor = err.message;
      else s().toast('error', err.code === 'missing' ? `${err.message} Use "Locate file" to point to its new location.` : err.message);
    }
  } finally {
    if (quiet) s().setRefreshing(tableId, false);
    else s().setBusy(null);
  }
  if (askFor !== null) {
    const k = table.source.connection;
    const typed = await askPassword(`Password for ${table.name}`, k ? `${askFor} (${k.database} on ${k.host})` : askFor);
    if (typed) return reloadNow(tableId, newPath, typed, opts);
  }
  return outcome;
}

/** Reloads every table, then asks for any server passwords that are needed. */
export async function refreshAll(): Promise<void> {
  const tables = s().project.model.tables;
  if (!tables.length) return;
  s().setBusy(`Refreshing ${tables.length === 1 ? tables[0].name : `${tables.length} tables`}…`);
  const outcomes = new Map<string, ReloadOutcome>();
  try {
    // Tables that append others go last, so they read fresh data.
    const ordered = [...tables.filter((t) => !appendSources(t.steps).length), ...tables.filter((t) => appendSources(t.steps).length)];
    for (const t of ordered) outcomes.set(t.id, await reloadTable(t.id, undefined, undefined, { quiet: true }));
  } finally {
    s().setBusy(null);
  }
  const ok = [...outcomes.values()].filter((o) => o === 'ok').length;
  if (ok === tables.length) s().toast('info', `Refreshed ${tables.length === 1 ? tables[0].name : `all ${tables.length} tables`}`);
  for (const [id, o] of outcomes) if (o === 'password') await reloadTable(id);
}

/** Sets how a table keeps itself up to date. */
export function setRefresh(tableId: string, refresh: RefreshSetting | undefined): void {
  s().update((p) => {
    const t = p.model.tables.find((x) => x.id === tableId);
    if (!t) return;
    if (refresh) t.refresh = refresh;
    else delete t.refresh;
  });
  // A new setting gets a fresh start after earlier failures.
  const st = s().live[tableId];
  if (st?.failures) s().setLive(tableId, { ...st, failures: 0, retryAt: undefined });
}

export async function locateTable(tableId: string): Promise<void> {
  const table = s().project.model.tables.find((t) => t.id === tableId);
  if (table?.source.folder) {
    const folder = await window.ontology.chooseFolder();
    if (folder) await reloadTable(tableId, folder);
    return;
  }
  const paths = await window.ontology.chooseDataFiles();
  if (paths[0]) await reloadTable(tableId, paths[0]);
}

/** Asks for a folder and imports its files as one table. */
export async function chooseAndImportFolder(): Promise<void> {
  try {
    const folder = await window.ontology.chooseFolder();
    if (folder) await importPaths([folder]);
  } catch (e) {
    s().toast('error', errText(e));
  }
}

export async function removeTable(tableId: string): Promise<void> {
  s().update((p) => {
    p.model.tables = p.model.tables.filter((t) => t.id !== tableId);
    p.model.relationships = p.model.relationships.filter((r) => r.fromTable !== tableId && r.toTable !== tableId);
  });
  s().setTableError(tableId, null);
  await window.ontology.dropTable(tableId).catch(() => undefined);
}

function confirmDiscard(): boolean {
  return !s().dirty || window.confirm('You have unsaved changes. Discard them?');
}

export function applyOpened(r: OpenProjectResult): void {
  clearQueryCache();
  const errors = Object.fromEntries(r.tableErrors.map((e) => [e.tableId, e.message]));
  const stepErrors = Object.fromEntries(r.stepErrors.map((e) => [e.tableId, { stepId: e.stepId, message: e.message }]));
  s().load(r.project, r.path, errors, stepErrors);
  const now = Date.now();
  for (const [id, h] of Object.entries(r.health ?? {})) s().setHealth(id, h);
  const opened: LoadEntry[] = r.project.model.tables.map((t) => {
    const h = r.health?.[t.id];
    return t.id in r.stamps
      ? {
          tableId: t.id,
          at: now,
          trigger: 'open',
          ok: true,
          rows: t.rowCount,
          columns: t.columns.map((c) => c.name),
          fingerprint: r.fingerprints?.[t.id] ?? null,
          checks: h?.results.length ? countResults(h) : undefined
        }
      : { tableId: t.id, at: now, trigger: 'open', ok: false, error: errors[t.id] ?? 'Not loaded' };
  });
  void startHistory(r.path, opened);
  const failing = Object.values(r.health ?? {}).filter((h) => h.results.some((x) => x.status === 'fail')).length;
  if (failing) s().toast('warning', `${failing === 1 ? 'A table fails' : `${failing} tables fail`} quality checks. See Trust for details.`);
  for (const t of r.project.model.tables) {
    if (t.id in r.stamps) markLoaded(t.id, r.stamps[t.id] ?? null);
    // A table that could not be loaded is retried by automatic refresh once its source is back.
    else s().setLive(t.id, afterRefresh(undefined, now, { error: errors[t.id] ?? 'Not loaded' }, retryBase(effectiveRefresh(t))));
  }
  s().go(r.project.dashboards.some((d) => d.pages.some((p) => p.tiles.length)) ? 'dashboard' : 'worksheet');
  for (const e of r.tableErrors) s().toast('error', e.message);
  for (const e of r.stepErrors) s().toast('error', `A cleaning step could not be applied. ${e.message}`);
  for (const c of r.changed) {
    const t = r.project.model.tables.find((x) => x.id === c.tableId);
    s().toast(
      'warning',
      `The columns of ${t?.name ?? 'a table'} changed since the project was saved (added: ${c.added.join(', ') || 'none'}; removed: ${c.removed.join(', ') || 'none'}).`
    );
  }
}

export async function openProject(path?: string): Promise<void> {
  if (!confirmDiscard()) return;
  s().setBusy('Opening project…');
  try {
    const r = await window.ontology.openProject(path);
    if (r) applyOpened(r);
  } catch (e) {
    s().toast('error', errText(e));
  } finally {
    s().setBusy(null);
  }
}

export async function openSample(skipConfirm = false, which: 'sales' | 'recruiting' | 'workforce' = 'sales'): Promise<void> {
  if (!skipConfirm && !confirmDiscard()) return;
  s().setBusy('Opening sample project…');
  try {
    applyOpened(await window.ontology.openSample(which));
  } catch (e) {
    s().toast('error', errText(e));
  } finally {
    s().setBusy(null);
  }
}

export function newProjectAction(): void {
  if (!confirmDiscard()) return;
  clearQueryCache();
  const p: Project = newProject();
  s().load(p, null);
  void startHistory(null, []);
  s().go('data');
}

export async function saveProject(saveAs = false): Promise<void> {
  try {
    const before = s().path;
    const path = await window.ontology.saveProject(s().project, before, saveAs);
    if (path) {
      s().markSaved(path);
      void afterSave(before, path);
      s().toast('info', `Saved ${path}`);
    }
  } catch (e) {
    s().toast('error', errText(e));
  }
}
