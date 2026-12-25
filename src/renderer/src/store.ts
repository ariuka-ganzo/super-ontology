import { create } from 'zustand';
import type { Dashboard, FilterDef, Project, ThemeName, VizSpec, Worksheet } from '@shared/types';
import { FORMAT_VERSION } from '@shared/types';
import type { LiveState } from '@shared/live/refresh';
import type { LoadEntry, ShareStatus } from '@shared/api';
import type { TableHealth } from '@shared/quality/checks';
import { newId } from './ids';

export type View = 'data' | 'model' | 'explore' | 'worksheet' | 'dashboard' | 'story' | 'trust';

export interface Toast {
  id: string;
  kind: 'info' | 'error' | 'warning';
  text: string;
}

export interface StepError {
  stepId: string;
  message: string;
}

export interface CrossFilter {
  tileId: string;
  filters: FilterDef[];
  label: string;
  /** Row index of the selected mark in the source tile, for highlighting. */
  key: string;
}

export function emptySpec(): VizSpec {
  return { chartType: 'auto', columns: [], rows: [], tooltip: [], filters: [] };
}

export function newWorksheet(name: string): Worksheet {
  return { id: newId('w'), name, spec: emptySpec() };
}

export function newDashboard(name: string): Dashboard {
  return { id: newId('d'), name, pages: [{ id: newId('p'), name: 'Page 1', tiles: [] }] };
}

export function newProject(): Project {
  return {
    formatVersion: FORMAT_VERSION,
    name: 'Untitled',
    model: { tables: [], relationships: [], calcs: [] },
    worksheets: [newWorksheet('Sheet 1')],
    dashboards: [newDashboard('Dashboard 1')]
  };
}

const HISTORY_LIMIT = 100;

interface State {
  project: Project;
  path: string | null;
  dirty: boolean;
  past: Project[];
  future: Project[];
  view: View;
  worksheetId: string | null;
  explorationId: string | null;
  dashboardId: string | null;
  pageId: string | null;
  storyId: string | null;
  tableId: string | null;
  theme: ThemeName;
  tableErrors: Record<string, string>;
  /** Per table, the first cleaning step that could not be applied. */
  stepErrors: Record<string, StepError>;
  /** Goes up whenever the engine's data for a table changes, so views of the data reload. */
  dataVersion: number;
  toasts: Toast[];
  crossFilters: Record<string, CrossFilter | undefined>;
  busy: string | null;
  /** Per table, what is known about its last load from its source. Not saved. */
  live: Record<string, LiveState>;
  /** Tables being reloaded right now. */
  refreshing: Record<string, boolean>;
  /** Explore shows records and their links, or patterns among values. Not saved. */
  exploreMode: 'records' | 'patterns';
  /** Whether the records graph is drawn flat or in 3D. Remembered on this computer. */
  recordsDims: '2d' | '3d';
  /** A shared view in a browser: dashboards cannot be edited. Not saved. */
  readOnly: boolean;
  /** Whether and how the project is shared right now. Not saved. */
  share: ShareStatus | null;
  /** Goes up whenever a project is opened or a new one started, replacing the current one. */
  loads: number;
  /** Per table, how its quality checks went on the data loaded now. Not saved. */
  health: Record<string, TableHealth>;
  /** Per table, the last reload that a blocking check stopped, while the table still keeps older data. */
  blocked: Record<string, { at: number; reasons: string[] }>;
  /** Loads of tables, oldest first: this session's and, for a saved project, earlier ones. */
  loadLog: LoadEntry[];

  /**
   * Applies a change to the project. Changes are undoable unless `history` is false, and mark the
   * project unsaved unless `dirty` is false.
   */
  update(fn: (p: Project) => void, opts?: { history?: boolean; dirty?: boolean }): void;
  undo(): void;
  redo(): void;
  load(project: Project, path: string | null, tableErrors?: Record<string, string>, stepErrors?: Record<string, StepError>): void;
  markSaved(path: string): void;
  go(view: View, id?: string | null): void;
  setPage(pageId: string): void;
  selectTable(id: string | null): void;
  setTheme(t: ThemeName): void;
  toast(kind: Toast['kind'], text: string): void;
  dismiss(id: string): void;
  setTableError(id: string, message: string | null): void;
  setStepError(tableId: string, error: StepError | null): void;
  dataChanged(): void;
  setCrossFilter(pageId: string, cf: CrossFilter | undefined): void;
  setBusy(text: string | null): void;
  setLive(tableId: string, state: LiveState | null): void;
  setRefreshing(tableId: string, on: boolean): void;
  setExploreMode(mode: 'records' | 'patterns'): void;
  setRecordsDims(dims: '2d' | '3d'): void;
  setShare(status: ShareStatus | null): void;
  setHealth(tableId: string, h: TableHealth | null): void;
  setBlocked(tableId: string, b: { at: number; reasons: string[] } | null): void;
  addLoads(entries: LoadEntry[], replace?: boolean): void;
}

export const useStore = create<State>((set, get) => ({
  project: newProject(),
  path: null,
  dirty: false,
  past: [],
  future: [],
  view: 'data',
  worksheetId: null,
  explorationId: null,
  dashboardId: null,
  pageId: null,
  storyId: null,
  tableId: null,
  theme: initialTheme(),
  tableErrors: {},
  stepErrors: {},
  dataVersion: 0,
  toasts: [],
  crossFilters: {},
  busy: null,
  exploreMode: 'records',
  recordsDims: localStorage.getItem('ontology.recordsDims') === '2d' ? '2d' : '3d',
  live: {},
  refreshing: {},
  readOnly: false,
  share: null,
  loads: 0,
  health: {},
  blocked: {},
  loadLog: [],

  update(fn, opts) {
    const prev = get().project;
    const next = structuredClone(prev);
    fn(next);
    if (opts?.history === false) {
      set({ project: next, dirty: opts.dirty === false ? get().dirty : true });
      return;
    }
    set({ project: next, dirty: true, past: [...get().past, prev].slice(-HISTORY_LIMIT), future: [] });
  },
  undo() {
    const { past, project, future } = get();
    const prev = past[past.length - 1];
    if (!prev) return;
    set({ project: prev, past: past.slice(0, -1), future: [project, ...future], dirty: true });
  },
  redo() {
    const { past, project, future } = get();
    const next = future[0];
    if (!next) return;
    set({ project: next, past: [...past, project], future: future.slice(1), dirty: true });
  },
  load(project, path, tableErrors = {}, stepErrors = {}) {
    const ws = project.worksheets[0]?.id ?? null;
    const db = project.dashboards[0];
    set({
      loads: get().loads + 1,
      project,
      path,
      dirty: false,
      past: [],
      future: [],
      tableErrors,
      stepErrors,
      live: {},
      refreshing: {},
      health: {},
      blocked: {},
      loadLog: [],
      crossFilters: {},
      worksheetId: ws,
      explorationId: project.explorations?.[0]?.id ?? null,
      dashboardId: db?.id ?? null,
      pageId: db?.pages[0]?.id ?? null,
      storyId: project.stories?.[0]?.id ?? null,
      tableId: project.model.tables[0]?.id ?? null
    });
  },
  markSaved(path) {
    set({ path, dirty: false });
  },
  go(view, id) {
    if (view === 'worksheet') set({ view, worksheetId: id ?? get().worksheetId ?? get().project.worksheets[0]?.id ?? null });
    else if (view === 'dashboard') {
      const dashId = id ?? get().dashboardId ?? get().project.dashboards[0]?.id ?? null;
      const dash = get().project.dashboards.find((d) => d.id === dashId);
      const pageId = dash?.pages.some((p) => p.id === get().pageId) ? get().pageId : (dash?.pages[0]?.id ?? null);
      set({ view, dashboardId: dashId, pageId });
    } else if (view === 'story') set({ view, storyId: id ?? get().storyId ?? get().project.stories?.[0]?.id ?? null });
    else if (view === 'explore') set({ view, explorationId: id ?? get().explorationId ?? get().project.explorations?.[0]?.id ?? null });
    else set({ view });
  },
  setPage(pageId) {
    set({ pageId });
  },
  selectTable(id) {
    set({ tableId: id });
  },
  setTheme(theme) {
    try {
      localStorage.setItem('ontology-theme', theme);
    } catch {
      // Storage can be unavailable; the theme still applies for this session.
    }
    // The theme is a per-user preference, so it is not saved in (or loaded from) project files.
    set({ theme });
  },
  toast(kind, text) {
    const id = newId('t');
    set({ toasts: [...get().toasts, { id, kind, text }].slice(-5) });
    if (kind !== 'error') setTimeout(() => get().dismiss(id), 6000);
  },
  dismiss(id) {
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
  },
  setTableError(id, message) {
    const next = { ...get().tableErrors };
    if (message) next[id] = message;
    else delete next[id];
    set({ tableErrors: next });
  },
  setStepError(tableId, error) {
    const next = { ...get().stepErrors };
    if (error) next[tableId] = error;
    else delete next[tableId];
    set({ stepErrors: next });
  },
  dataChanged() {
    set({ dataVersion: get().dataVersion + 1 });
  },
  setCrossFilter(pageId, cf) {
    set({ crossFilters: { ...get().crossFilters, [pageId]: cf } });
  },
  setBusy(busy) {
    set({ busy });
  },
  setLive(tableId, state) {
    const next = { ...get().live };
    if (state) next[tableId] = state;
    else delete next[tableId];
    set({ live: next });
  },
  setRefreshing(tableId, on) {
    const next = { ...get().refreshing };
    if (on) next[tableId] = true;
    else delete next[tableId];
    set({ refreshing: next });
  },
  setRecordsDims(dims) {
    localStorage.setItem('ontology.recordsDims', dims);
    set({ recordsDims: dims });
  },
  setShare(share) {
    set({ share });
  },
  setHealth(tableId, h) {
    const next = { ...get().health };
    if (h) next[tableId] = h;
    else delete next[tableId];
    set({ health: next });
  },
  setBlocked(tableId, b) {
    const next = { ...get().blocked };
    if (b) next[tableId] = b;
    else delete next[tableId];
    set({ blocked: next });
  },
  addLoads(entries, replace) {
    const all = [...(replace ? [] : get().loadLog), ...entries].sort((a, b) => a.at - b.at);
    set({ loadLog: all.slice(-2000) });
  },
  setExploreMode(mode) {
    set({ exploreMode: mode });
  }
}));

function initialTheme(): ThemeName {
  try {
    const t = localStorage.getItem('ontology-theme');
    if (t === 'light' || t === 'dark') return t;
  } catch {
    // Fall through to the system preference.
  }
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function useWorksheet(id: string | null): Worksheet | undefined {
  return useStore((s) => s.project.worksheets.find((w) => w.id === id));
}
