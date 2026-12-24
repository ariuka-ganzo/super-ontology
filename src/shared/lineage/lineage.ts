// Lineage: where each table's data comes from and what uses it, from source to shared link
// (see docs/TRUST.md). Pure: it reads the project and returns a graph.
import { fieldColumns } from '../formula/columns';
import { appendSources } from '../prep/prep';
import { specFields, type ShareScope } from '../share/share';
import { formatName, isServerFormat, type FieldRef, type Model, type Project, type TableSource } from '../types';

export type LineageKind = 'source' | 'table' | 'worksheet' | 'dashboard' | 'explore' | 'share';

export interface LineageNode {
  id: string;
  kind: LineageKind;
  label: string;
  /** A second line, such as the file name or "3 cleaning steps". */
  sub?: string;
  /** The id of the table, worksheet, dashboard or exploration. */
  ref?: string;
}

export interface LineageEdge {
  from: string;
  to: string;
  /** The columns of the table this use reads, when known. */
  columns?: string[];
}

export interface Lineage {
  nodes: LineageNode[];
  edges: LineageEdge[];
}

/** Column of each kind in a left-to-right drawing. */
export const KIND_ORDER: Record<LineageKind, number> = { source: 0, table: 1, worksheet: 2, explore: 2, dashboard: 3, share: 4 };

export const nodeId = {
  source: (tableId: string): string => `source:${tableId}`,
  table: (id: string): string => `table:${id}`,
  worksheet: (id: string): string => `worksheet:${id}`,
  dashboard: (id: string): string => `dashboard:${id}`,
  exploration: (id: string): string => `explore:${id}`,
  records: 'explore:records',
  share: 'share'
};

function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** Where a table's data comes from, in a few words. */
export function sourceLabel(s: TableSource): { label: string; sub: string } {
  if (isServerFormat(s.format)) {
    const where = s.connection ? `${s.connection.database} on ${s.connection.host}` : s.format;
    return { label: s.query ? 'Query' : (s.table?.name ?? 'Table'), sub: `${s.format === 'postgres' ? 'PostgreSQL' : 'MySQL'}: ${where}` };
  }
  if (s.format === 'sqlite') return { label: s.table?.name ?? 'Table', sub: `SQLite: ${fileName(s.path)}` };
  if (s.folder) return { label: fileName(s.path), sub: `Folder of ${formatName(s.format)} files` };
  return { label: fileName(s.path), sub: s.sheet ? `Excel sheet ${s.sheet}` : `${s.format.toUpperCase()} file` };
}

export { fieldColumns };

function addUses(edges: LineageEdge[], target: string, fields: FieldRef[], model: Model): void {
  const cols = new Map<string, Set<string>>();
  for (const f of fields) fieldColumns(f, model, cols);
  for (const [table, set] of cols)
    if (model.tables.some((t) => t.id === table)) edges.push({ from: nodeId.table(table), to: target, columns: [...set].sort() });
}

/** The lineage graph of a project. `share` adds what a running share shows. */
export function buildLineage(p: Project, share?: ShareScope | null): Lineage {
  const nodes: LineageNode[] = [];
  const edges: LineageEdge[] = [];
  const m = p.model;
  for (const t of m.tables) {
    const src = sourceLabel(t.source);
    nodes.push({ id: nodeId.source(t.id), kind: 'source', label: src.label, sub: src.sub, ref: t.id });
    const steps = t.steps?.length ?? 0;
    nodes.push({
      id: nodeId.table(t.id),
      kind: 'table',
      label: t.name,
      sub: `${t.rowCount.toLocaleString('en-US')} rows${steps ? `, ${steps} cleaning step${steps === 1 ? '' : 's'}` : ''}`,
      ref: t.id
    });
    edges.push({ from: nodeId.source(t.id), to: nodeId.table(t.id) });
    for (const other of appendSources(t.steps)) if (m.tables.some((x) => x.id === other)) edges.push({ from: nodeId.table(other), to: nodeId.table(t.id) });
  }
  for (const w of p.worksheets) {
    const fields = specFields(w.spec);
    if (!fields.length) continue;
    nodes.push({ id: nodeId.worksheet(w.id), kind: 'worksheet', label: w.name, sub: 'Worksheet', ref: w.id });
    addUses(edges, nodeId.worksheet(w.id), fields, m);
  }
  const shown = new Set(nodes.map((n) => n.id));
  for (const d of p.dashboards) {
    const id = nodeId.dashboard(d.id);
    const before = edges.length;
    const slicers: FieldRef[] = [];
    for (const page of d.pages)
      for (const tile of page.tiles) {
        if (tile.kind === 'worksheet' && shown.has(nodeId.worksheet(tile.worksheetId))) edges.push({ from: nodeId.worksheet(tile.worksheetId), to: id });
        if (tile.kind === 'slicer') slicers.push(tile.field);
      }
    addUses(edges, id, slicers, m);
    if (edges.length === before) continue;
    nodes.push({ id, kind: 'dashboard', label: d.name, sub: `Dashboard, ${d.pages.length} page${d.pages.length === 1 ? '' : 's'}`, ref: d.id });
  }
  for (const e of p.explorations ?? []) {
    const id = nodeId.exploration(e.id);
    nodes.push({ id, kind: 'explore', label: e.name, sub: 'Explore patterns', ref: e.id });
    addUses(edges, id, [...e.fields, e.measure.field, ...(e.time ? [e.time] : [])], m);
  }
  const recordTypes = m.tables.filter((t) => p.ontology?.types?.[t.id]?.show !== 'hidden');
  if (m.relationships.length && recordTypes.length) {
    nodes.push({ id: nodeId.records, kind: 'explore', label: 'Records view', sub: 'Explore records and links' });
    for (const t of recordTypes) edges.push({ from: nodeId.table(t.id), to: nodeId.records });
  }
  if (share) {
    const targets = [...share.dashboardIds.map(nodeId.dashboard), ...(share.explore ? nodes.filter((n) => n.kind === 'explore').map((n) => n.id) : [])].filter(
      (id) => nodes.some((n) => n.id === id)
    );
    if (targets.length) {
      nodes.push({ id: nodeId.share, kind: 'share', label: 'Shared link', sub: share.sensitive ? 'Shows sensitive fields' : 'Hides sensitive fields' });
      for (const t of targets) edges.push({ from: t, to: nodeId.share });
    }
  }
  return { nodes, edges: dedupe(edges) };
}

function dedupe(edges: LineageEdge[]): LineageEdge[] {
  const by = new Map<string, LineageEdge>();
  for (const e of edges) {
    const k = `${e.from}>${e.to}`;
    const had = by.get(k);
    if (!had) by.set(k, { ...e });
    else if (e.columns) had.columns = [...new Set([...(had.columns ?? []), ...e.columns])].sort();
  }
  return [...by.values()];
}

/** Every node reached by following edges forwards (downstream) or backwards (upstream). */
export function reach(g: Lineage, start: string, dir: 'down' | 'up'): Set<string> {
  const next = new Map<string, string[]>();
  for (const e of g.edges) {
    const [a, b] = dir === 'down' ? [e.from, e.to] : [e.to, e.from];
    next.set(a, [...(next.get(a) ?? []), b]);
  }
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length) {
    const id = stack.pop() as string;
    for (const n of next.get(id) ?? [])
      if (!seen.has(n)) {
        seen.add(n);
        stack.push(n);
      }
  }
  seen.delete(start);
  return seen;
}

/** What depends on a table, counted by kind, such as "3 worksheets, 1 dashboard". */
export function impact(g: Lineage, start: string): Record<LineageKind, number> {
  const out: Record<LineageKind, number> = { source: 0, table: 0, worksheet: 0, dashboard: 0, explore: 0, share: 0 };
  const kinds = new Map(g.nodes.map((n) => [n.id, n.kind]));
  for (const id of reach(g, start, 'down')) {
    const k = kinds.get(id);
    if (k) out[k]++;
  }
  return out;
}

/**
 * Where a sensitive column ends up: the worksheets, dashboards and explorations that read it directly,
 * as node ids. Sensitive columns are "tableId.column".
 */
export function sensitiveUses(g: Lineage, sensitive: string[]): Map<string, string[]> {
  const set = new Set(sensitive);
  const out = new Map<string, string[]>();
  for (const e of g.edges) {
    if (!e.columns || !e.from.startsWith('table:')) continue;
    const table = e.from.slice('table:'.length);
    const hit = e.columns.filter((c) => set.has(`${table}.${c}`));
    if (hit.length) out.set(e.to, [...(out.get(e.to) ?? []), ...hit.map((c) => `${table}.${c}`)]);
  }
  return out;
}
