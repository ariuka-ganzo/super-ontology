// In a browser opening a share link there is no preload script, so `window.ontology` is this: queries
// go to the share server on the owner's computer, and everything that would change the project, read
// files or open dialogs is refused. See docs/SHARING.md.
import type { OntologyApi } from '@shared/api';
import type { QueryResult } from '@shared/types';

class ShareError extends Error {
  constructor(
    message: string,
    public readonly code: string
  ) {
    super(message);
    this.name = 'ShareError';
  }
}

/** The share link's base address, ending in its secret: http://host:port/<token>/. */
export function shareBase(): string {
  return new URL('./', location.href).href;
}

export async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${shareBase()}${path}`, { cache: 'no-store', ...init });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw new ShareError('Query cancelled.', 'cancelled');
    throw new ShareError('The shared view cannot reach the computer that shares it.', 'offline');
  }
  const body = (await r.json().catch(() => ({}))) as T & { error?: string; code?: string };
  if (!r.ok) throw new ShareError(body.error ?? `The shared view answered ${r.status}.`, r.status === 404 ? 'ended' : (body.code ?? 'failed'));
  return body;
}

export function installWebApi(): void {
  const running = new Map<string, AbortController>();
  const refuse = (): Promise<never> => Promise.reject(new ShareError('This is not available in a shared view.', 'readOnly'));
  const api: OntologyApi = {
    chooseDataFiles: refuse,
    chooseFolder: refuse,
    pathForFile: () => '',
    sourceStamps: refuse,
    sourceFromPath: refuse,
    importTable: refuse,
    runChecks: refuse,
    loadHistory: () => Promise.resolve([]),
    addHistory: () => Promise.resolve(),
    listDbTables: refuse,
    canSavePasswords: () => Promise.resolve(false),
    applySteps: refuse,
    dropTable: refuse,
    preview: refuse,
    profile: refuse,
    cardinality: refuse,
    discoverLinks: refuse,
    async query(req) {
      const c = new AbortController();
      running.get(req.requestId)?.abort();
      running.set(req.requestId, c);
      try {
        return await getJson<QueryResult>('api/query', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(req),
          signal: c.signal
        });
      } finally {
        if (running.get(req.requestId) === c) running.delete(req.requestId);
      }
    },
    async cancel(requestId) {
      running.get(requestId)?.abort();
      running.delete(requestId);
    },
    openProject: refuse,
    openSample: refuse,
    saveProject: refuse,
    exportPng: refuse,
    exportCsv: refuse,
    exportPdf: refuse,
    startup: () => Promise.resolve({ firstRun: false, openPath: null, platform: 'web', version: '' }),
    async setTitle(title) {
      document.title = `${title} - Super Ontology`;
    },
    onMenu: () => () => {},
    onOpenPath: () => () => {},
    shareStatus: refuse,
    shareStart: refuse,
    shareStop: refuse,
    shareAllowFirewall: refuse,
    // In a browser the page asks for full screen itself.
    setFullScreen: async (on: boolean) => {
      if (on && !document.fullscreenElement) await document.documentElement.requestFullscreen?.().catch(() => undefined);
      if (!on && document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
      return !!document.fullscreenElement;
    },
    shareProject: refuse,
    shareData: refuse,
    shareOpen: refuse,
    copyText: (text) => navigator.clipboard.writeText(text),
    onShareStatus: () => () => {},
    onMcpCall: () => () => {},
    mcpReply: refuse
  };
  (window as unknown as { ontology: OntologyApi }).ontology = api;
}
