// Folder sources and change detection for files.
//
// A stamp is a short text that changes whenever a source's files change: their size and modification
// time. Stamps are compared rather than watched with file-system events, which are unreliable on
// network drives and synced folders such as OneDrive.
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { extname, join } from 'node:path';
import { isServerFormat, type TableSource } from '@shared/types';

/** File extensions read for each folder format. Plain .txt files are left out, since folders often hold notes. */
export const FOLDER_EXTENSIONS: Record<string, string[]> = {
  csv: ['.csv'],
  tsv: ['.tsv', '.tab'],
  parquet: ['.parquet', '.pq'],
  json: ['.json', '.jsonl', '.ndjson'],
  excel: ['.xlsx']
};

/** At most this many files are read from one folder. */
export const MAX_FOLDER_FILES = 10_000;

/** The data files directly in a folder source, sorted by name. Hidden and temporary files are skipped. */
export async function folderFiles(source: TableSource): Promise<string[]> {
  const exts = FOLDER_EXTENSIONS[source.format] ?? [];
  const entries = await fs.readdir(source.path, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && exts.includes(extname(e.name).toLowerCase()) && !/^[.~]/.test(e.name))
    .map((e) => join(source.path, e.name))
    .sort((a, b) => a.localeCompare(b, 'en'));
}

/** The folder format with the most files in a folder, or undefined when it has none. */
export async function folderFormat(path: string): Promise<TableSource['format'] | undefined> {
  const entries = await fs.readdir(path, { withFileTypes: true });
  let best: { format: string; n: number } | undefined;
  for (const [format, exts] of Object.entries(FOLDER_EXTENSIONS)) {
    const n = entries.filter((e) => e.isFile() && !/^[.~]/.test(e.name) && exts.includes(extname(e.name).toLowerCase())).length;
    if (n > 0 && (!best || n > best.n)) best = { format, n };
  }
  return best?.format as TableSource['format'] | undefined;
}

async function statPart(path: string): Promise<string | null> {
  try {
    const st = await fs.stat(path);
    return `${st.size}:${Math.round(st.mtimeMs)}`;
  } catch {
    return null;
  }
}

/**
 * The current stamp of a file or folder source. Null for database servers, which have no stamp,
 * and for a file or folder that cannot be read.
 */
export async function sourceStamp(source: TableSource): Promise<string | null> {
  if (isServerFormat(source.format)) return null;
  if (source.folder) {
    let files: string[];
    try {
      files = await folderFiles(source);
    } catch {
      return null;
    }
    const h = createHash('sha256');
    for (const f of files) h.update(`${f}\0${(await statPart(f)) ?? '-'}\n`);
    return `${files.length}:${h.digest('hex').slice(0, 32)}`;
  }
  const main = await statPart(source.path);
  if (main === null) return null;
  // SQLite in write-ahead mode writes to the -wal file first; the database file changes only later.
  if (source.format === 'sqlite') return `${main}|${(await statPart(`${source.path}-wal`)) ?? '-'}`;
  return main;
}
