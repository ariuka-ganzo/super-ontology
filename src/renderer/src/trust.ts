// Quality checks and load history in the app (see docs/TRUST.md).
//
// - Every load of a table is recorded (recordLoad) and, for a saved project, kept in its history file.
// - Checks re-run whenever a table's data, its checks or its columns change (startChecksSync); reloads
//   bring their own results, worked out before the engine decides whether to keep the new data.
import type { ImportResult, LoadEntry } from '@shared/api';
import { blocks, describeCheck, healthState, type TableHealth } from '@shared/quality/checks';
import type { Project, QualityCheck, TableDef } from '@shared/types';
import { useStore } from './store';

const s = (): ReturnType<typeof useStore.getState> => useStore.getState();

/** Loads made while the project had no file, saved into its history once it has one. */
let unsaved: LoadEntry[] = [];

export function recordLoad(entry: LoadEntry): void {
  s().addLoads([entry]);
  const path = s().path;
  if (path) void window.ontology.addHistory(path, [entry]).catch(() => undefined);
  else unsaved.push(entry);
}

/** A load entry for a finished import or reload. */
export function loadEntry(table: TableDef, trigger: LoadEntry['trigger'], r: ImportResult, before?: string[]): LoadEntry {
  const columns = r.columns.map((c) => c.name);
  const old = new Set(before ?? []);
  const now = new Set(columns);
  const h = r.health;
  return {
    tableId: table.id,
    at: Date.now(),
    trigger,
    ok: true,
    rows: r.rowCount,
    columns,
    added: before ? columns.filter((c) => !old.has(c)) : undefined,
    removed: before ? before.filter((c) => !now.has(c)) : undefined,
    fingerprint: r.fingerprint ?? null,
    checks: h && h.results.length ? { ...countResults(h), blocked: h.blocked } : undefined
  };
}

export function countResults(h: TableHealth): { passed: number; failed: number; errors: number } {
  return {
    passed: h.results.filter((x) => x.status === 'pass').length,
    failed: h.results.filter((x) => x.status === 'fail').length,
    errors: h.results.filter((x) => x.status === 'error').length
  };
}

/** After opening a project: its saved history, then this open's loads. */
export async function startHistory(path: string | null, opened: LoadEntry[]): Promise<void> {
  unsaved = [];
  const earlier = markFromFile(path ? await window.ontology.loadHistory(path).catch(() => [] as LoadEntry[]) : []);
  s().addLoads([...earlier, ...opened], true);
  if (path) void window.ontology.addHistory(path, opened).catch(() => undefined);
  else unsaved = [...opened];
}

/** After saving: a project saved to a new file takes this session's loads along. */
export async function afterSave(previousPath: string | null, path: string): Promise<void> {
  const entries = previousPath === path ? unsaved : s().loadLog.filter((e) => !earlierOf(e));
  unsaved = [];
  if (entries.length) await window.ontology.addHistory(path, entries).catch(() => undefined);
}

/** Entries loaded from a history file are already in it. */
const fromFile = new WeakSet<LoadEntry>();
function earlierOf(e: LoadEntry): boolean {
  return fromFile.has(e);
}

/** Applies the result of a reload's checks: health, and a warning when a blocking check kept the old data. */
export function applyReloadHealth(table: TableDef, health: TableHealth | undefined, quiet: boolean): void {
  if (!health) return;
  const prev = s().health[table.id];
  s().setHealth(table.id, health);
  if (health.blocked) {
    const reasons = health.results
      .map((r) => ({ r, c: table.checks?.find((c) => c.id === r.checkId) }))
      .filter((x): x is { r: (typeof health.results)[number]; c: QualityCheck } => !!x.c && blocks(x.c, x.r))
      .map((x) => `${describeCheck(x.c, tableName)}: ${x.r.detail}`);
    s().setBlocked(table.id, { at: health.at, reasons });
    s().toast(
      'warning',
      `${table.name}: the new data failed ${reasons.length === 1 ? 'a check' : `${reasons.length} checks`} (${reasons.join('; ')}), so it keeps the data from its last good load.`
    );
  } else {
    s().setBlocked(table.id, null);
    const failed = health.results.filter((r) => r.status === 'fail').length;
    if (failed && !quiet && healthState(prev) !== 'fail')
      s().toast('warning', `${table.name}: ${failed} quality check${failed === 1 ? '' : 's'} failed. See Trust for details.`);
  }
}

function tableName(id: string): string {
  return s().project.model.tables.find((t) => t.id === id)?.name ?? id;
}

/** Re-runs the checks of the given tables (all tables with checks when omitted). */
export async function rerunChecks(ids?: string[]): Promise<void> {
  const project = s().project;
  const tables = project.model.tables.filter((t) => (ids ? ids.includes(t.id) : true));
  for (const t of tables) {
    if (!t.checks?.length) {
      if (s().health[t.id]) s().setHealth(t.id, null);
      continue;
    }
    if (s().tableErrors[t.id]) continue;
    try {
      const h = await window.ontology.runChecks(project.model, t.id);
      // The project may have changed meanwhile; only keep results for checks that still exist.
      const now = s().project.model.tables.find((x) => x.id === t.id);
      if (!now) continue;
      const ids = new Set((now.checks ?? []).map((c) => c.id));
      s().setHealth(t.id, { ...h, results: h.results.filter((r) => ids.has(r.checkId)) });
    } catch {
      // The engine reports a broken check as a result; anything else is retried on the next change.
    }
  }
}

/**
 * What a table's checks depend on: the checks, its columns and row count, and the data of the tables
 * its checks look into.
 */
function signature(p: Project, t: TableDef): string {
  const others = (t.checks ?? []).flatMap((c) => (c.kind === 'foundIn' ? [c.table] : []));
  const sig = (x: TableDef | undefined): string => (x ? `${x.id}:${x.rowCount}:${x.columns.map((c) => `${c.name}/${c.override ?? ''}`).join(',')}` : '-');
  return JSON.stringify([t.checks, sig(t), others.map((id) => sig(p.model.tables.find((x) => x.id === id)))]);
}

/** Keeps every table's check results current. Returns a function that stops it. */
export function startChecksSync(): () => void {
  const seen = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dataVersion = s().dataVersion;
  let loads = s().loads;
  const run = (): void => {
    const p = s().project;
    const changed: string[] = [];
    for (const t of p.model.tables) {
      const sig = `${signature(p, t)}|${dataVersion}`;
      if (seen.get(t.id) !== sig) changed.push(t.id);
      seen.set(t.id, sig);
    }
    for (const id of [...seen.keys()]) if (!p.model.tables.some((t) => t.id === id)) seen.delete(id);
    if (changed.length) void rerunChecks(changed);
  };
  const unsub = useStore.subscribe((st, prev) => {
    if (st.loads !== loads) {
      // A project was opened: its results came with it.
      loads = st.loads;
      dataVersion = st.dataVersion;
      seen.clear();
      for (const t of st.project.model.tables) seen.set(t.id, `${signature(st.project, t)}|${dataVersion}`);
      return;
    }
    if (st.project === prev.project && st.dataVersion === prev.dataVersion) return;
    dataVersion = st.dataVersion;
    clearTimeout(timer);
    timer = setTimeout(run, 250);
  });
  return () => {
    clearTimeout(timer);
    unsub();
  };
}

/** Marks entries read from a history file. */
export function markFromFile(entries: LoadEntry[]): LoadEntry[] {
  for (const e of entries) fromFile.add(e);
  return entries;
}

// ------------------------------------------------------------------ sensitive fields

export const fieldId = (tableId: string, column: string): string => `${tableId}.${column}`;

export function isSensitive(p: Project, tableId: string, column: string): boolean {
  return (p.privacy?.sensitive ?? []).includes(fieldId(tableId, column));
}

export function setSensitive(tableId: string, column: string, on: boolean): void {
  s().update((p) => {
    const id = fieldId(tableId, column);
    const list = new Set(p.privacy?.sensitive ?? []);
    if (on) list.add(id);
    else list.delete(id);
    p.privacy = { ...p.privacy, sensitive: [...list].sort() };
    if (!p.privacy.sensitive?.length) delete p.privacy;
  });
}
