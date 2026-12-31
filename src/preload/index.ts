// The only bridge between the sandboxed renderer and the main process.
// It exposes named functions; there is no generic invoke.
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { McpCall, OntologyApi, MenuAction, ShareStatus } from '../shared/api';

class IpcError extends Error {
  constructor(
    message: string,
    public readonly code: string
  ) {
    super(message);
    this.name = 'IpcError';
  }
}

async function call<T>(channel: string, payload?: unknown): Promise<T> {
  const r = (await ipcRenderer.invoke(channel, payload)) as { ok: true; value: T } | { ok: false; error: string; code: string };
  if (r.ok) return r.value;
  throw new IpcError(r.error, r.code);
}

const api: OntologyApi = {
  chooseDataFiles: () => call('data:choose'),
  chooseFolder: () => call('data:chooseFolder'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  sourceStamps: (sources) => call('data:stamps', sources),
  sourceFromPath: (path) => call('data:source', path),
  importTable: (tableId, source, steps, password, guard) => call('data:import', { tableId, source, steps, ...password, guard }),
  runChecks: (model, tableId) => call('data:checks', { model, tableId }),
  loadHistory: (projectPath) => call('history:read', projectPath),
  addHistory: (projectPath, entries) => call('history:add', { projectPath, entries }),
  listDbTables: (source, password) => call('db:tables', { source, ...password }),
  canSavePasswords: () => call('db:canSavePasswords'),
  applySteps: (tableId, steps) => call('data:steps', { tableId, steps }),
  dropTable: (tableId) => call('data:drop', tableId),
  preview: (table, limit, offset, uptoStep) => call('data:preview', { table, limit, offset, uptoStep }),
  profile: (table, column) => call('data:profile', { table, column }),
  cardinality: (model, rel) => call('data:cardinality', { model, rel }),
  discoverLinks: (model) => call('data:discover', { model }),
  query: (req) => call('query:run', req),
  cancel: (requestId) => call('query:cancel', requestId),
  openProject: (path) => call('project:open', path),
  openSample: (which) => call('project:sample', which),
  saveProject: (project, path, saveAs) => call('project:save', { project, path, saveAs }),
  exportPng: (dataUrl, name) => call('export:png', { dataUrl, name }),
  exportCsv: (req, name) => call('export:csv', { req, name }),
  exportPdf: (name) => call('export:pdf', { name }),
  startup: () => call('app:startup'),
  setTitle: (title, dirty) => call('app:title', { title, dirty }),
  shareStatus: () => call('share:status'),
  shareStart: (mode, scope, project, code) => call('share:start', { mode, scope, project, code }),
  shareStop: () => call('share:stop'),
  shareAllowFirewall: () => call('share:allowFirewall'),
  setFullScreen: (on: boolean) => call('window:fullScreen', on),
  shareProject: (project) => call('share:project', project),
  shareData: () => call('share:data'),
  shareOpen: (url) => call('share:open', url),
  copyText: (text) => call('app:copy', text),
  onShareStatus: (cb) => {
    const listener = (_e: unknown, status: ShareStatus): void => cb(status);
    ipcRenderer.on('share-status', listener);
    return () => ipcRenderer.removeListener('share-status', listener);
  },
  onMcpCall: (cb) => {
    const listener = (_e: unknown, call: McpCall): void => cb(call);
    ipcRenderer.on('mcp-call', listener);
    void ipcRenderer.invoke('mcp:ready');
    return () => ipcRenderer.removeListener('mcp-call', listener);
  },
  mcpReply: async (callId, outcome) => {
    await ipcRenderer.invoke('mcp:reply', { callId, ...outcome });
  },
  onMenu: (cb) => {
    const listener = (_e: unknown, action: MenuAction): void => cb(action);
    ipcRenderer.on('menu', listener);
    return () => ipcRenderer.removeListener('menu', listener);
  },
  onOpenPath: (cb) => {
    const listener = (_e: unknown, path: unknown): void => {
      if (typeof path === 'string') cb(path);
    };
    ipcRenderer.on('open-path', listener);
    return () => ipcRenderer.removeListener('open-path', listener);
  }
};

contextBridge.exposeInMainWorld('ontology', api);
