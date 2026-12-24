// Which columns a field reads, following calculations into their formulas.
import type { FieldRef, Model } from '../types';
import { fieldNode, walk } from './check';

/** The columns of each table (by id) a field reads. A broken calculation reads nothing that can be named. */
export function fieldColumns(ref: FieldRef, model: Model, out = new Map<string, Set<string>>()): Map<string, Set<string>> {
  const add = (table: string, column: string): void => {
    if (!out.has(table)) out.set(table, new Set());
    out.get(table)?.add(column);
  };
  if (ref.kind === 'column') {
    add(ref.table, ref.column);
    return out;
  }
  try {
    walk(fieldNode(ref, model), (n) => {
      if (n.t === 'col') add(n.table, n.column);
    });
  } catch {
    // Nothing to add.
  }
  return out;
}
