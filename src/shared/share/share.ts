// What a shared link shows, and which queries its viewers may run. See docs/SHARING.md.
//
// The app serves the project to browsers from this computer while it is running. Viewers get a copy of
// the shared dashboards (and Explore, when it is shared) without file paths, server addresses or
// source queries, and every query they send is run against the owner's model, not the one they send.
import { WHATIF_CALC_ID } from '../explore/whatif';
import type { FieldRef, FilterDef, Model, Project, VizSpec } from '../types';

/** Who can open the link: this computer only, devices on the same network, or anyone on the internet. */
export type ShareMode = 'local' | 'network' | 'internet';

export interface ShareScope {
  /** The dashboards viewers see. */
  dashboardIds: string[];
  /** Whether viewers can use Explore, which can show every record of every table. */
  explore: boolean;
}

/** A viewer's query was refused. */
export class ShareDenied extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ShareDenied';
  }
}

export function fieldKey(f: FieldRef): string {
  return f.kind === 'column' ? `c:${f.table}:${f.column}` : `k:${f.id}`;
}

/** Every field a query reads: its shelves, its filters and the filters added from outside it. */
export function specFields(spec: VizSpec, external: FilterDef[] = []): FieldRef[] {
  const items = [...spec.columns, ...spec.rows, ...spec.tooltip, spec.color, spec.size, spec.label];
  const out: FieldRef[] = [];
  for (const i of items) if (i) out.push(i.field);
  for (const f of [...spec.filters, ...external]) {
    out.push(f.field);
    if (f.kind === 'topN') out.push(f.by.field);
  }
  return out;
}

function sharedDashboards(p: Project, scope: ShareScope): Project['dashboards'] {
  const ids = new Set(scope.dashboardIds);
  return p.dashboards.filter((d) => ids.has(d.id));
}

/**
 * The project as viewers receive it: the shared dashboards and the worksheets they show, Explore's
 * settings when Explore is shared, and the model without where its data comes from.
 */
export function sharedProject(p: Project, scope: ShareScope): Project {
  const dashboards = sharedDashboards(p, scope);
  const used = new Set(dashboards.flatMap((d) => d.pages.flatMap((pg) => pg.tiles.flatMap((t) => (t.kind === 'worksheet' ? [t.worksheetId] : [])))));
  return {
    formatVersion: p.formatVersion,
    name: p.name,
    theme: p.theme,
    model: {
      ...p.model,
      // File paths, server addresses and source queries stay on this computer.
      tables: p.model.tables.map((t) => ({ ...t, source: { path: '', format: t.source.format } }))
    },
    worksheets: p.worksheets.filter((w) => used.has(w.id)),
    dashboards,
    explorations: scope.explore ? p.explorations : [],
    ontology: scope.explore ? p.ontology : undefined
  };
}

/** The fields the shared dashboards read, which is all a dashboards-only link may query. */
export function dashboardFields(p: Project, scope: ShareScope): Set<string> {
  const out = new Set<string>();
  const sheets = new Map(p.worksheets.map((w) => [w.id, w]));
  for (const d of sharedDashboards(p, scope))
    for (const page of d.pages)
      for (const t of page.tiles) {
        if (t.kind === 'slicer') out.add(fieldKey(t.field));
        if (t.kind === 'worksheet') {
          const ws = sheets.get(t.worksheetId);
          if (ws) for (const f of specFields(ws.spec)) out.add(fieldKey(f));
        }
      }
  return out;
}

/**
 * The model a viewer's query runs against: always the owner's tables, relationships and calculations.
 * With Explore shared, a what-if scenario's calculation is taken from the viewer, as Explore builds it
 * there. Without Explore, a query may only read fields the shared dashboards use.
 */
export function viewerModel(
  owner: Model,
  scope: ShareScope,
  allowed: Set<string>,
  req: { model: Pick<Model, 'calcs'>; spec: VizSpec; externalFilters?: FilterDef[] }
): Model {
  if (!scope.explore) {
    for (const f of specFields(req.spec, req.externalFilters))
      if (!allowed.has(fieldKey(f))) throw new ShareDenied('This link only shows its dashboards, so it cannot read that field.');
    return owner;
  }
  const whatIf = req.model.calcs.find((c) => c.id === WHATIF_CALC_ID);
  return { ...owner, calcs: [...owner.calcs.filter((c) => c.id !== WHATIF_CALC_ID), ...(whatIf ? [whatIf] : [])] };
}
