// What a shared link shows, and which queries its viewers may run. See docs/SHARING.md.
//
// The app serves the project to browsers from this computer while it is running. Viewers get a copy of
// the shared dashboards (and Explore, when it is shared) without file paths, server addresses or
// source queries, and every query they send is run against the owner's model, not the one they send.
import { WHATIF_CALC_ID } from '../explore/whatif';
import { fieldColumns } from '../formula/columns';
import { storySpecs } from '../story/story';
import type { FieldRef, FilterDef, Model, Project, VizSpec } from '../types';

/** Who can open the link: this computer only, devices on the same network, or anyone on the internet. */
export type ShareMode = 'local' | 'network' | 'internet';

export interface ShareScope {
  /** The dashboards viewers see. */
  dashboardIds: string[];
  /** Whether viewers can use Explore, which can show every record of every table. */
  explore: boolean;
  /** The stories viewers can play (format 8). */
  storyIds?: string[];
  /** Whether viewers see the fields marked sensitive (Project.privacy). Hidden when false or missing. */
  sensitive?: boolean;
}

/** The sensitive fields a share hides, as "tableId.column": all of them unless the share shows them. */
export function hiddenFields(p: Pick<Project, 'privacy'>, scope: ShareScope): string[] {
  return scope.sensitive ? [] : (p.privacy?.sensitive ?? []);
}

/** The columns of each table a field reads, following calculations into their formulas. */
function readsColumns(f: FieldRef, model: Model): string[] {
  return [...fieldColumns(f, model)].flatMap(([t, cols]) => [...cols].map((c) => `${t}.${c}`));
}

/**
 * The model without hidden columns, and without calculations that read them. Viewers' queries run on
 * it, so a hidden column cannot be read by naming it in a calculation either.
 */
export function withoutHidden(model: Model, hidden: string[]): Model {
  if (!hidden.length) return model;
  const set = new Set(hidden);
  const calcs = model.calcs.filter((c) => !readsColumns({ kind: 'calc', id: c.id }, model).some((x) => set.has(x)));
  return {
    ...model,
    tables: model.tables.map((t) => ({ ...t, columns: t.columns.filter((c) => !set.has(`${t.id}.${c.name}`)) })),
    calcs
  };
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

function sharedStories(p: Project, scope: ShareScope): Project['stories'] {
  const ids = new Set(scope.storyIds ?? []);
  return (p.stories ?? []).filter((s) => ids.has(s.id));
}

/**
 * The project as viewers receive it: the shared dashboards and stories, the worksheets they show, Explore's
 * settings when Explore is shared, and the model without where its data comes from.
 */
export function sharedProject(p: Project, scope: ShareScope): Project {
  const dashboards = sharedDashboards(p, scope);
  const used = new Set(dashboards.flatMap((d) => d.pages.flatMap((pg) => pg.tiles.flatMap((t) => (t.kind === 'worksheet' ? [t.worksheetId] : [])))));
  const hidden = hiddenFields(p, scope);
  const model = withoutHidden(p.model, hidden);
  return {
    formatVersion: p.formatVersion,
    name: p.name,
    theme: p.theme,
    model: {
      ...model,
      // File paths, server addresses and source queries stay on this computer; so do checks, which name values.
      tables: model.tables.map(({ checks: _checks, ...t }) => ({ ...t, source: { path: '', format: t.source.format } }))
    },
    worksheets: p.worksheets.filter((w) => used.has(w.id)),
    dashboards,
    stories: sharedStories(p, scope),
    explorations: scope.explore ? hideInExplorations(p.explorations, p.model, hidden) : [],
    ontology: scope.explore ? hideInOntology(p.ontology, hidden) : undefined
  };
}

/** Explore graphs without hidden fields; a graph whose measure or every field is hidden is left out. */
function hideInExplorations(list: Project['explorations'], model: Model, hidden: string[]): Project['explorations'] {
  if (!hidden.length || !list) return list;
  const set = new Set(hidden);
  const hides = (f: FieldRef): boolean => readsColumns(f, model).some((x) => set.has(x));
  return list.flatMap((e) => {
    const fields = e.fields.filter((f) => !hides(f));
    if (!fields.length || hides(e.measure.field)) return [];
    return [{ ...e, fields, time: e.time && hides(e.time) ? undefined : e.time, expansions: undefined, whatIf: undefined }];
  });
}

/** The records view's settings without hidden columns as keys, names, roles or shared values. */
function hideInOntology(o: Project['ontology'], hidden: string[]): Project['ontology'] {
  if (!hidden.length || !o) return o;
  const set = new Set(hidden);
  const types = Object.fromEntries(
    Object.entries(o.types ?? {}).map(([id, t]) => {
      const keep = (c: string | undefined): string | undefined => (c && set.has(`${id}.${c}`) ? undefined : c);
      const roles = t.roles ? Object.fromEntries(Object.entries(t.roles).filter(([, c]) => !set.has(`${id}.${c}`))) : undefined;
      return [id, { ...t, key: keep(t.key), label: keep(t.label), roles }];
    })
  );
  return { ...o, types, valueLinks: o.valueLinks?.filter((v) => !set.has(v)) };
}

/** The fields the shared dashboards and stories read, which is all a link without Explore may query. */
export function dashboardFields(p: Project, scope: ShareScope): Set<string> {
  const out = new Set<string>();
  for (const spec of storySpecs(p, scope.storyIds ?? [])) for (const f of specFields(spec)) out.add(fieldKey(f));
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
  req: { model: Pick<Model, 'calcs'>; spec: VizSpec; externalFilters?: FilterDef[] },
  hidden: string[] = []
): Model {
  const fields = specFields(req.spec, req.externalFilters);
  if (hidden.length) {
    const set = new Set(hidden);
    for (const f of fields)
      if (readsColumns(f, owner).some((x) => set.has(x)))
        throw new ShareDenied('This link hides sensitive fields, and this chart uses one. Ask the owner to share it with sensitive fields shown.');
  }
  const model = withoutHidden(owner, hidden);
  if (!scope.explore) {
    for (const f of fields) if (!allowed.has(fieldKey(f))) throw new ShareDenied('This link only shows its dashboards, so it cannot read that field.');
    return model;
  }
  const whatIf = req.model.calcs.find((c) => c.id === WHATIF_CALC_ID);
  return { ...model, calcs: [...model.calcs.filter((c) => c.id !== WHATIF_CALC_ID), ...(whatIf ? [whatIf] : [])] };
}
