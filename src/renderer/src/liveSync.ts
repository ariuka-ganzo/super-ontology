// Keeps tables up to date with their sources, following each table's refresh setting.
//
// Every few seconds this reads the stamps of file and folder sources that refresh on change, asks
// `due` which tables should reload, and reloads them quietly one at a time (see reloadTable). The
// decisions are in src/shared/live/refresh.ts.
import { CHECK_MS, due, effectiveRefresh } from '@shared/live/refresh';
import { reloadTable } from './actions';
import { useStore } from './store';

const s = (): ReturnType<typeof useStore.getState> => useStore.getState();

/** One round of checks. Returns the tables it reloaded. */
export async function checkSources(now = Date.now()): Promise<string[]> {
  if (s().busy) return [];
  const tables = s().project.model.tables.filter((t) => effectiveRefresh(t));
  if (!tables.length) return [];
  const watched = tables.filter((t) => effectiveRefresh(t)?.onChange);
  const stamps = watched.length ? await window.ontology.sourceStamps(watched.map((t) => t.source)) : [];
  const dueIds: string[] = [];
  for (const t of tables) {
    const i = watched.indexOf(t);
    const stamp = i >= 0 ? stamps[i] : undefined;
    const state = s().live[t.id];
    if (!state) {
      // Not loaded through this session's import or open (for example after undoing a removal): start from now.
      s().setLive(t.id, { loadedAt: now, stamp: stamp ?? null, seen: stamp ?? null, failures: 0 });
      continue;
    }
    const r = due(effectiveRefresh(t), state, now, stamp);
    if (r.seen !== state.seen) s().setLive(t.id, { ...state, seen: r.seen });
    if (r.reason && !s().refreshing[t.id]) dueIds.push(t.id);
  }
  for (const id of dueIds) await reloadTable(id, undefined, undefined, { quiet: true });
  return dueIds;
}

/** Starts the checks. Returns a function that stops them. */
export function startLiveSync(): () => void {
  let checking = false;
  const timer = setInterval(() => {
    if (checking) return;
    checking = true;
    checkSources()
      .catch(() => undefined)
      .finally(() => {
        checking = false;
      });
  }, CHECK_MS);
  return () => clearInterval(timer);
}
