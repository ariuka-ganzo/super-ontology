// When a table should refresh from its source by itself. Pure, so it can be tested without timers.
//
// Files and folders are checked by stamp (see main/engine/files.ts): a table reloads once its
// source's stamp differs from the one it was loaded with and has stayed the same for one check, so
// a file that is still being written is not read half-way. Timed refreshes run every N minutes.
// A refresh that fails is retried later and later, up to MAX_BACKOFF_MS apart.
import { isServerFormat, type RefreshSetting, type TableDef } from '../types';

/** How often file and folder stamps are checked. */
export const CHECK_MS = 3000;
/** Longest wait between retries after failures. */
export const MAX_BACKOFF_MS = 30 * 60_000;

/** What is known about a table's last load. Kept in memory only. */
export interface LiveState {
  /** When the table was last loaded, or last tried. */
  loadedAt: number;
  /** Files and folders: the stamp the table was loaded with. */
  stamp?: string | null;
  /** Files and folders: the stamp seen at the last check. */
  seen?: string | null;
  /** Failed refreshes in a row. */
  failures: number;
  /** After a failure, no refresh before this time. */
  retryAt?: number;
  /** The last error, for display. */
  error?: string;
}

/** Whether a table's source can be checked for changes. Database servers cannot. */
export function canWatch(t: TableDef): boolean {
  return !isServerFormat(t.source.format);
}

/** The refresh setting that applies, dropping options the source does not support. */
export function effectiveRefresh(t: TableDef): RefreshSetting | undefined {
  const r = t.refresh;
  if (!r) return undefined;
  const onChange = !!r.onChange && canWatch(t);
  const every = r.everyMinutes && r.everyMinutes > 0 ? r.everyMinutes : undefined;
  if (!onChange && !every) return undefined;
  return { ...(onChange ? { onChange } : {}), ...(every ? { everyMinutes: every } : {}) };
}

/** Wait before the next try after `failures` failures in a row: `base` doubled each time, capped. */
export function backoffMs(failures: number, base: number): number {
  if (failures <= 0) return 0;
  return Math.min(base * 2 ** (failures - 1), Math.max(MAX_BACKOFF_MS, base));
}

export type RefreshReason = 'changed' | 'timer';

/**
 * Whether a table is due a refresh now. `stamp` is the stamp just read for a file or folder source
 * (undefined when it was not checked). Also returns the stamp to remember as `seen`.
 */
export function due(
  setting: RefreshSetting | undefined,
  state: LiveState | undefined,
  now: number,
  stamp?: string | null
): { reason: RefreshReason | null; seen: string | null | undefined } {
  const seen = stamp === undefined ? state?.seen : stamp;
  if (!setting || !state) return { reason: null, seen };
  if (state.retryAt !== undefined && now < state.retryAt) return { reason: null, seen };
  // A file that cannot be read now (moved, or replaced mid-save) is not reloaded until it is back.
  if (setting.onChange && stamp !== undefined && stamp !== null && stamp !== state.stamp && stamp === state.seen) return { reason: 'changed', seen };
  if (setting.everyMinutes && now - state.loadedAt >= setting.everyMinutes * 60_000) return { reason: 'timer', seen };
  return { reason: null, seen };
}

/** The state after a refresh finished. */
export function afterRefresh(state: LiveState | undefined, now: number, result: { stamp?: string | null } | { error: string }, base: number): LiveState {
  if ('error' in result) {
    const failures = (state?.failures ?? 0) + 1;
    return { ...(state ?? { loadedAt: now }), loadedAt: now, failures, retryAt: now + backoffMs(failures, base), error: result.error };
  }
  return { loadedAt: now, stamp: result.stamp, seen: result.stamp, failures: 0 };
}

/** The base wait for retries: the timer interval, or a few checks for change detection. */
export function retryBase(setting: RefreshSetting | undefined): number {
  return setting?.everyMinutes ? setting.everyMinutes * 60_000 : CHECK_MS * 5;
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

/** A short description of a refresh setting, for menus and labels. */
export function describeRefresh(setting: RefreshSetting | undefined): string {
  if (!setting) return 'Off';
  const parts: string[] = [];
  if (setting.onChange) parts.push('when the source changes');
  if (setting.everyMinutes) parts.push(setting.everyMinutes === 60 ? 'every hour' : `every ${setting.everyMinutes} min`);
  return parts.join(' and ');
}
