// The load history of each project: one entry per load of a table (rows, columns, a fingerprint of the
// data and how its quality checks went). It lives in the app's settings folder, filed under a hash of
// the project's path, so project files stay small and diff well.
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { LoadEntry } from '@shared/api';

/** Entries kept per table, newest last. */
export const PER_TABLE = 100;

export class HistoryStore {
  /** Writes to one file happen one after another. */
  private readonly queue = new Map<string, Promise<unknown>>();

  constructor(private readonly dir: string) {}

  private file(projectPath: string): string {
    const key = createHash('sha256').update(projectPath.toLowerCase()).digest('hex').slice(0, 32);
    return join(this.dir, `${key}.json`);
  }

  async read(projectPath: string): Promise<LoadEntry[]> {
    try {
      const raw = JSON.parse(await fs.readFile(this.file(projectPath), 'utf8')) as { path?: string; entries?: LoadEntry[] };
      return Array.isArray(raw.entries) ? raw.entries : [];
    } catch {
      return [];
    }
  }

  async append(projectPath: string, entries: LoadEntry[]): Promise<void> {
    if (!entries.length) return;
    const file = this.file(projectPath);
    const run = async (): Promise<void> => {
      const all = trim([...(await this.read(projectPath)), ...entries]);
      await fs.mkdir(this.dir, { recursive: true });
      await fs.writeFile(`${file}.tmp`, JSON.stringify({ path: projectPath, entries: all }));
      await fs.rename(`${file}.tmp`, file);
    };
    const next = (this.queue.get(file) ?? Promise.resolve()).catch(() => undefined).then(run);
    this.queue.set(file, next);
    await next;
  }
}

/** Keeps the newest PER_TABLE entries of each table, in time order. */
export function trim(entries: LoadEntry[]): LoadEntry[] {
  const sorted = [...entries].sort((a, b) => a.at - b.at);
  const count = new Map<string, number>();
  const keep: LoadEntry[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const e = sorted[i];
    const k = (count.get(e.tableId) ?? 0) + 1;
    count.set(e.tableId, k);
    if (k <= PER_TABLE) keep.push(e);
  }
  return keep.reverse();
}
