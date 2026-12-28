// Explore's records view: click a record to bring in everything linked to it, keep diving, and read
// what each step means in the panel (how many, compared with others, by category, over time).
// The logic lives in src/shared/ontology/ontology.ts. See docs/EXPLORE.md.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { withAlpha } from '@shared/color';
import { formatDate, formatNumber, formatValue } from '@shared/format';
import {
  DIVE_LIMIT,
  listRecords,
  MORE_LIMIT,
  neighbors,
  nodeId,
  Ontology,
  labelOf,
  recordFields,
  recordDetails,
  recordInsights,
  typeInsights,
  typeOf,
  type Breakdown,
  type LinkInsight,
  type LinkType,
  type NodeRef,
  type RecordDetails,
  type RecordItem,
  type Trend,
  type TypeInsight
} from '@shared/ontology/ontology';
import { recordMeasures, ROLES, rolesOf, typeMeasures, type MetricSection, type MetricSeries } from '@shared/ontology/workforce';
import { activeFilters, DEFAULT_FILTERS, filterGraph, findPaths, type GraphFilters } from '@shared/ontology/graphFilter';
import { FULL_PER_TYPE, fullGraphTypes, loadFullGraph, type FullGraph } from '@shared/ontology/fullGraph';
import { GraphFilterPanel } from '../explore/GraphFilters';
import { autoExplore, type Wave } from '@shared/ontology/autoExplore';
import { AutoExploreDialog } from '../explore/AutoExplore';
import type { FieldRef, FilterDef, OntologySettings, Scalar } from '@shared/types';
import { FilterDialog } from '../components/FilterDialog';
import { MenuItem, MenuTitle, Popover } from '../components/Popover';
import { makeRunner } from '../explore/data';
import { Sparkline } from '../explore/GraphCanvas';
import { RecordCanvas, type RecordCanvasProps, type REdgeView, type RNodeView, type RecordTip } from '../explore/RecordCanvas';

// three.js is large, so the 3D graph loads the first time it is shown.
const RecordCanvas3D = lazy(() => import('../explore/RecordCanvas3D').then((m) => ({ default: m.RecordCanvas3D })));
import { useStore } from '../store';

const PALETTE = {
  light: ['#2f6fdf', '#e8833a', '#2b9a74', '#d64f6b', '#8a63d2', '#c9a227', '#1d9bb0', '#b5568f'],
  dark: ['#5b93f5', '#f39a55', '#4fc39f', '#ee7088', '#a98bf0', '#e0bb44', '#46c0d4', '#da7ab3']
};
const GOOD = /^(hired|placed|won|closed won|accepted|offer accepted|completed|filled|converted|success|successful|delivered|paid|offer)$/i;
const BAD = /reject|lost|declin|cancel|withdr|fail|churn|refund/i;
/** Records reached on the second level of a double-click dive, per record. */
const DIVE2_LIMIT = 5;
/** Records per link opened around each starting record. */
const SEED_LIMIT = 4;

interface GNode {
  id: string;
  ref: NodeRef;
  label: string;
}

interface GEdge {
  id: string;
  a: string;
  b: string;
  link: string;
  props?: Record<string, Scalar>;
  rows?: number;
}

interface RGraph {
  nodes: Map<string, GNode>;
  edges: Map<string, GEdge>;
  /** Per node and link: how many are shown and how many there are. */
  shown: Map<string, Map<string, { shown: number; total: number }>>;
}

/** A record as the search sees it: its name, identifier and every other column's value. */
interface SearchItem extends RecordItem {
  /** "column: value", one per column. */
  fields: string[];
  /** The same as [column, value]. */
  values: [string, Scalar][];
  /** All of it in lower case, to match against. */
  text: string;
}

const emptyGraph = (): RGraph => ({ nodes: new Map(), edges: new Map(), shown: new Map() });
const EMPTY = emptyGraph();
type GraphMode = 'explored' | 'full';
const PER_TYPE_CHOICES = [500, 1000, 2500, 5000, 10000];
/** "Find a record" looks through this many records of each type (names and identifiers only). */
const SEARCH_LIMIT = 100_000;
/** Records a full-graph search brings in at most at a time, beyond the limit per type. */
const PULL_LIMIT = 50;
const edgeKey = (link: string, a: string, b: string): string => `${link}|${a < b ? `${a}|${b}` : `${b}|${a}`}`;
const text = (v: Scalar): string => (v === null || v === undefined || v === '' ? '—' : String(v));
const count = (n: number): string => formatNumber(n, { style: 'number', decimals: n % 1 ? 1 : 0 });
const pct = (v: number): string => `${Math.round(v * 100)}%`;

/** Whether a node still has links to bring in on a first dive (it may only have been opened a little). */
const needsDive = (g: RGraph, id: string): boolean => {
  const s = g.shown.get(id);
  return !s || [...s.values()].some((x) => x.shown < Math.min(x.total, DIVE_LIMIT));
};

/** How a link turned out, when its details say so ("Hired", "Rejected"). */
function outcomeOf(e: GEdge): 'good' | 'bad' | null {
  for (const v of Object.values(e.props ?? {})) {
    if (typeof v !== 'string') continue;
    if (GOOD.test(v)) return 'good';
    if (BAD.test(v)) return 'bad';
  }
  return null;
}

/** Hands back the view made last time for whatever has not changed, so the canvas can skip it. */
function keepSame<V extends { id: string }>(last: Map<string, V>, views: V[]): V[] {
  const out = views.map((v) => {
    const old = last.get(v.id);
    return old && (Object.keys(v) as (keyof V)[]).every((k) => old[k] === v[k]) ? old : v;
  });
  last.clear();
  for (const v of out) last.set(v.id, v);
  return out;
}

/** A short description of a filter: "status: Hired, Offer", "salary 40,000 – 80,000". */
function describeFilter(f: FilterDef): string {
  const name = f.field.kind === 'column' ? f.field.column : 'calculation';
  switch (f.kind) {
    case 'values': {
      const shown = f.values
        .slice(0, 3)
        .map((v) => text(v))
        .join(', ');
      return `${name}${f.exclude ? ' is not' : ':'} ${shown}${f.values.length > 3 ? ` +${f.values.length - 3}` : ''}`;
    }
    case 'range':
      return `${name} ${f.min ?? '…'} – ${f.max ?? '…'}`;
    case 'measure':
      return `${(f.agg ?? '').toLowerCase()} ${name} ${f.op} ${f.value}`;
    case 'topN':
      return `${f.direction} ${f.n} ${name}`;
  }
}

export function RecordsView(): React.JSX.Element {
  const model = useStore((s) => s.project.model);
  const stored = useStore((s) => s.project.ontology);
  const theme = useStore((s) => s.theme);
  const readOnly = useStore((s) => s.readOnly);
  const dims = useStore((s) => s.recordsDims);
  const setDims = useStore((s) => s.setRecordsDims);
  const dataVersion = useStore((s) => s.dataVersion);
  const update = useStore((s) => s.update);
  const toast = useStore((s) => s.toast);
  const settings = useMemo<OntologySettings>(() => stored ?? {}, [stored]);
  const o = useMemo(() => new Ontology(model, settings), [model, settings]);
  const run = useMemo(() => makeRunner(model, dataVersion), [model, dataVersion]);
  const palette = PALETTE[theme];

  const [g, setG] = useState<RGraph>(emptyGraph);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [trail, setTrail] = useState<string[]>([]);
  const [focusType, setFocusType] = useState<string | null>(null);
  const [flyTo, setFlyTo] = useState<{ id: string; seq: number; also?: string } | null>(null);
  // Loads under way, for each graph: a dive started in the explored graph (and still running) does not
  // keep the full graph saying it is loading, nor the other way round.
  const [diveBusy, setBusy] = useState(0);
  const [fullBusy, setFullBusy] = useState(0);
  const [search, setSearch] = useState('');
  const [linksAnchor, setLinksAnchor] = useState<HTMLElement | null>(null);
  const graphRef = useRef(g);
  graphRef.current = g;
  const live = useRef(0);

  // The explored graph grows a dive at a time; the full graph has every record (up to a limit per type).
  // The same filters narrow either. The choice is remembered on this computer.
  const [mode, setModeState] = useState<GraphMode>(() => (localStorage.getItem('ontology.recordsGraph') === 'full' ? 'full' : 'explored'));
  const busy = mode === 'full' ? fullBusy : diveBusy;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const setMode = useCallback((m: GraphMode) => {
    modeRef.current = m;
    try {
      localStorage.setItem('ontology.recordsGraph', m);
    } catch {
      // Not remembered; the choice still applies now.
    }
    setModeState(m);
  }, []);
  const [perType, setPerType] = useState(FULL_PER_TYPE);
  const [full, setFull] = useState<{ g: RGraph; info: FullGraph } | null>(null);
  const fullRef = useRef(full);
  fullRef.current = full;
  const [filters, setFilters] = useState<GraphFilters>(DEFAULT_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);

  // The hub: the type with the most links, a natural place to start.
  const hub = useMemo(() => {
    const ranked = [...o.recordTypes].sort(
      (a, b) => o.linksOf(b.id).filter((l) => l.kind !== 'value').length - o.linksOf(a.id).filter((l) => l.kind !== 'value').length
    );
    return ranked[0]?.id ?? null;
  }, [o]);
  const typeId = focusType && o.type(focusType) ? focusType : hub;

  // Start over when the data, the model or the filters change: records shown may no longer match.
  const resetKey = JSON.stringify([
    dataVersion,
    model.tables.map((t) => [t.id, t.columns.length]),
    model.relationships,
    settings.filters ?? {},
    settings.types ?? {}
  ]);
  useEffect(() => {
    live.current++;
    setG(emptyGraph());
    setFull(null);
    setSelected(null);
    setSelectedEdge(null);
    setTrail([]);
  }, [resetKey]);

  const color = useCallback(
    (ref: NodeRef): string => (ref.kind === 'value' ? (theme === 'dark' ? '#8b95a7' : '#97a1b3') : palette[(o.type(ref.type)?.index ?? 0) % palette.length]),
    [o, palette, theme]
  );

  /** Adds what a node links to, along some links, to the graph. */
  const expand = useCallback(
    async (id: string, links?: LinkType[], limit = DIVE_LIMIT): Promise<string[]> => {
      const node = graphRef.current.nodes.get(id);
      if (!node) return [];
      const gen = live.current;
      const ref = node.ref;
      const ls = links ?? (ref.kind === 'record' ? o.linksOf(ref.type) : o.links.filter((l) => l.id === `val:${ref.type}.${ref.column}`));
      setBusy((b) => b + 1);
      try {
        const results = await Promise.all(ls.map(async (l) => ({ l, r: await neighbors(o, run, ref, l, limit) })));
        if (gen !== live.current) return [];
        const added: string[] = [];
        setG((prev) => {
          const next: RGraph = { nodes: new Map(prev.nodes), edges: new Map(prev.edges), shown: new Map(prev.shown) };
          const mine = new Map(next.shown.get(id) ?? []);
          for (const { l, r } of results) {
            for (const n of r.items) {
              const nid = nodeId(n.ref);
              if (!next.nodes.has(nid)) {
                next.nodes.set(nid, { id: nid, ref: n.ref, label: n.ref.kind === 'value' ? `${n.ref.column}: ${n.label}` : n.label });
                added.push(nid);
              }
              const eid = edgeKey(l.id, id, nid);
              next.edges.set(eid, { id: eid, a: id, b: nid, link: l.id, ...(n.props ? { props: n.props } : {}), ...(n.rows ? { rows: n.rows } : {}) });
            }
            const before = mine.get(l.id)?.shown ?? 0;
            mine.set(l.id, { shown: Math.max(before, r.items.length), total: r.total });
          }
          next.shown.set(id, mine);
          return next;
        });
        return added;
      } catch (e) {
        toast('error', e instanceof Error ? e.message : String(e));
        return [];
      } finally {
        setBusy((b) => b - 1);
      }
    },
    [o, run, toast]
  );

  /** Puts records in the graph (if they are not there yet) without linking them. */
  const place = useCallback((refs: { ref: NodeRef; label: string }[]) => {
    setG((prev) => {
      const next: RGraph = { ...prev, nodes: new Map(prev.nodes) };
      for (const { ref, label } of refs) {
        const id = nodeId(ref);
        if (!next.nodes.has(id)) next.nodes.set(id, { id, ref, label });
      }
      return next;
    });
  }, []);

  const select = useCallback(
    (id: string | null, opts: { trail?: boolean } = {}) => {
      setSelectedEdge(null);
      setSelected(id);
      if (!id) return;
      setFlyTo((f) => ({ id, seq: (f?.seq ?? 0) + 1 }));
      if (opts.trail !== false)
        setTrail((t) => {
          const i = t.indexOf(id);
          return i >= 0 ? t.slice(0, i + 1) : [...t, id].slice(-12);
        });
      // The full graph already has every link; only the explored graph grows on a click.
      if (modeRef.current === 'explored' && needsDive(graphRef.current, id)) void expand(id);
    },
    [expand]
  );

  /** Switches to the explored graph with a record of the full graph in it. */
  const toExplored = useCallback(
    (n: GNode) => {
      if (modeRef.current === 'explored') return;
      setMode('explored');
      if (!graphRef.current.nodes.has(n.id)) {
        graphRef.current = { ...graphRef.current, nodes: new Map(graphRef.current.nodes).set(n.id, n) };
        place([{ ref: n.ref, label: n.label }]);
      }
    },
    [place, setMode]
  );

  /** Adds a record (from a list or a search) and dives into it. */
  const open = useCallback(
    (ref: NodeRef, label: string) => {
      const id = nodeId(ref);
      // In the full graph, a record already there is selected where it is; anything else is explored.
      if (modeRef.current === 'full') {
        if (fullRef.current?.g.nodes.has(id)) {
          select(id);
          return;
        }
        setMode('explored');
      }
      if (!graphRef.current.nodes.has(id)) {
        graphRef.current = { ...graphRef.current, nodes: new Map(graphRef.current.nodes).set(id, { id, ref, label }) };
        place([{ ref, label }]);
      }
      select(id);
    },
    [place, select, setMode]
  );

  /** Double-click: two levels at once. */
  const dive = useCallback(
    async (id: string) => {
      select(id);
      const first = !needsDive(graphRef.current, id)
        ? [...graphRef.current.edges.values()].filter((e) => e.a === id || e.b === id).map((e) => (e.a === id ? e.b : e.a))
        : await expand(id);
      for (const n of first.slice(0, 12)) if (!graphRef.current.shown.has(n)) await expand(n, undefined, DIVE2_LIMIT);
    },
    [expand, select]
  );

  // A first picture: the records of the hub type that link to the most others.
  // Once per start: `live` goes up whenever the graph is cleared or reset, which stops a seeding in progress.
  const seeded = useRef(-1);
  useEffect(() => {
    if (!hub || mode !== 'explored' || g.nodes.size || seeded.current === live.current) return;
    const gen = live.current;
    seeded.current = gen;
    void (async () => {
      const t = await typeInsights(o, run, hub);
      if (gen !== live.current) return;
      const lead = t.leaders[0];
      const items = lead ? lead.items : (await listRecords(o, run, hub, 8)).items;
      if (gen !== live.current) return;
      const refs = items.map((x) => ({ ref: { kind: 'record', type: hub, key: x.key } as NodeRef, label: x.label }));
      place(refs);
      graphRef.current = {
        ...graphRef.current,
        nodes: new Map([...graphRef.current.nodes, ...refs.map((r) => [nodeId(r.ref), { id: nodeId(r.ref), ref: r.ref, label: r.label }] as const)])
      };
      // Open each a little, so the first picture is a network rather than loose dots.
      for (const r of refs) if (gen === live.current) await expand(nodeId(r.ref), undefined, SEED_LIMIT);
    })().catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hub, resetKey, mode, g.nodes.size === 0]);

  // Auto-explore: the explored graph grows by itself from the busiest records, a wave at a time.
  // Each wave arrives in a few steps, so the graph is seen to grow; fewer once it is large, when a step
  // costs more and shows less. Clearing or resetting the graph stops it.
  const [autoOpen, setAutoOpen] = useState(false);
  const [auto, setAuto] = useState<{ wave: number; records: number; links: number; running: boolean; paused: boolean; done?: Wave['done'] } | null>(null);
  const autoCtl = useRef<{ stopped: boolean; paused: boolean } | null>(null);
  const [pendingAuto, setPendingAuto] = useState<number | null>(null);
  const runAuto = useCallback(
    async (budget: number) => {
      if (autoCtl.current) autoCtl.current.stopped = true;
      const ctl = { stopped: false, paused: false };
      autoCtl.current = ctl;
      setMode('explored');
      live.current++;
      const gen = live.current;
      seeded.current = gen;
      graphRef.current = emptyGraph();
      setG(graphRef.current);
      setSelected(null);
      setSelectedEdge(null);
      setTrail([]);
      const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
      let last: Wave | null = null;
      setAuto({ wave: 0, records: 0, links: 0, running: true, paused: false });
      try {
        for await (const w of autoExplore(o, run, { budget, signal: ctl })) {
          if (gen !== live.current) return;
          last = w;
          const step = Math.max(6, Math.ceil(w.nodes.length / (w.records > 1500 ? 5 : 10)));
          const steps = Math.max(1, Math.ceil(w.nodes.length / step));
          // Each link is drawn in the step that brings in the later of its two records.
          const stepOf = new Map(w.nodes.map((x, i) => [x.id, Math.floor(i / step)]));
          const ready: Wave['edges'][] = Array.from({ length: steps }, () => []);
          for (const e of w.edges) ready[Math.max(stepOf.get(e.a) ?? 0, stepOf.get(e.b) ?? 0)].push(e);
          for (let i = 0; i < steps; i++) {
            while (ctl.paused && !ctl.stopped && gen === live.current) await sleep(120);
            if (gen !== live.current) return;
            setG((prev) => {
              const next: RGraph = { nodes: new Map(prev.nodes), edges: new Map(prev.edges), shown: prev.shown };
              for (const x of w.nodes.slice(i * step, (i + 1) * step)) next.nodes.set(x.id, { id: x.id, ref: x.ref, label: x.label });
              for (const e of ready[i]) {
                const id = edgeKey(e.link, e.a, e.b);
                if (next.edges.has(id) || !next.nodes.has(e.a) || !next.nodes.has(e.b)) continue;
                next.edges.set(id, { id, a: e.a, b: e.b, link: e.link, ...(e.props ? { props: e.props } : {}), ...(e.rows ? { rows: e.rows } : {}) });
              }
              graphRef.current = next;
              return next;
            });
            if (i === steps - 1) setAuto((a) => (a ? { ...a, wave: w.wave, records: w.records, links: w.links } : a));
            else await sleep(70);
          }
        }
      } catch (e) {
        if (gen === live.current) toast('error', e instanceof Error ? e.message : String(e));
      } finally {
        if (gen === live.current) setAuto((a) => (a ? { ...a, running: false, paused: false, done: ctl.stopped ? 'stopped' : (last?.done ?? 'complete') } : a));
      }
    },
    [o, run, setMode, toast]
  );
  // After links are added the model, and so the ontology, is new: explore once it is.
  useEffect(() => {
    if (pendingAuto === null) return;
    const b = pendingAuto;
    setPendingAuto(null);
    void runAuto(b);
  }, [pendingAuto, runAuto]);
  const stopAuto = (): void => {
    if (autoCtl.current) autoCtl.current.stopped = true;
  };
  const pauseAuto = (paused: boolean): void => {
    if (autoCtl.current) autoCtl.current.paused = paused;
    setAuto((a) => (a ? { ...a, paused } : a));
  };

  // The full graph loads when it is shown, and again when what it is made of changes.
  // Records a search found past the limit per type, loaded too (see the effect after `matches`).
  const [extra, setExtra] = useState<Record<string, Scalar[]>>({});
  const baseKey = JSON.stringify([resetKey, perType, settings.links ?? {}, settings.valueLinks ?? []]);
  useEffect(() => setExtra({}), [baseKey]);
  const fullKey = JSON.stringify([baseKey, extra]);
  useEffect(() => {
    if (mode !== 'full') return;
    let alive = true;
    // Pulling in a found record keeps the graph on screen while it reloads.
    if (!Object.keys(extra).length) setFull(null);
    setFullBusy((b) => b + 1);
    loadFullGraph(o, run, perType, extra)
      .then((fg) => {
        if (!alive) return;
        const next = emptyGraph();
        for (const n of fg.nodes) next.nodes.set(n.id, { id: n.id, ref: n.ref, label: n.label });
        for (const e of fg.edges) {
          const id = edgeKey(e.link, e.a, e.b);
          next.edges.set(id, { id, a: e.a, b: e.b, link: e.link, ...(e.props ? { props: e.props } : {}), ...(e.rows ? { rows: e.rows } : {}) });
        }
        setFull({ g: next, info: fg });
      })
      .catch((e: unknown) => {
        if (alive) toast('error', e instanceof Error ? e.message : String(e));
      })
      .finally(() => setFullBusy((b) => b - 1));
    return () => {
      alive = false;
    };
    // fullKey captures the model, the settings and the limit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, fullKey]);

  /** The graph on screen, before filtering. */
  const view = mode === 'full' ? (full?.g ?? EMPTY) : g;
  const setView = (fn: (prev: RGraph) => RGraph): void => (mode === 'full' ? setFull((f) => (f ? { ...f, g: fn(f.g) } : f)) : setG(fn));

  /** A link's colour says how it turned out, when its details have an outcome ("Hired", "Rejected"). */
  const outcomes = useRef(new WeakMap<GEdge, 'good' | 'bad' | 'none'>());
  const outcome = useCallback((e: GEdge): 'good' | 'bad' | null => {
    // Kept per link: the graph is read again on every step it grows.
    const known = outcomes.current.get(e);
    if (known) return known === 'none' ? null : known;
    const found = outcomeOf(e);
    outcomes.current.set(e, found ?? 'none');
    return found;
  }, []);

  // Links that are off are not drawn; then the filters decide what is.
  const onLinks = useMemo(() => new Set(o.links.filter((l) => l.on).map((l) => l.id)), [o]);
  // Links brought in to join a path's two ends through a value they share, drawn although off.
  const [pathBridges, setPathBridges] = useState<Set<string>>(() => new Set());
  const base = useMemo(
    () => [...view.edges.values()].filter((e) => (onLinks.has(e.link) || pathBridges.has(e.id)) && view.nodes.has(e.a) && view.nodes.has(e.b)),
    [view, onLinks, pathBridges]
  );
  // Search across every type's records by name, identifier or any other column's value (loaded
  // below, when a search needs it).
  const [index, setIndex] = useState<Map<string, SearchItem[]> | null>(null);
  /** Per node id, everything a graph search can match. */
  const searchText = useMemo(() => {
    const m = new Map<string, string>();
    if (index) for (const [type, items] of index) for (const r of items) m.set(nodeId({ kind: 'record', type, key: r.key }), r.text);
    return m;
  }, [index]);
  const fNodes = useMemo(
    () =>
      [...view.nodes.values()].map((n) => ({
        id: n.id,
        type: n.ref.type,
        kind: n.ref.kind,
        label: n.label,
        key: n.ref.kind === 'record' && n.ref.key !== null ? String(n.ref.key) : undefined,
        text: searchText.get(n.id),
        n
      })),
    [view, searchText]
  );
  const fEdges = useMemo(() => base.map((e) => ({ id: e.id, a: e.a, b: e.b, link: e.link, outcome: outcome(e), e })), [base, outcome]);
  const visible = useMemo(() => filterGraph(fNodes, fEdges, filters, selected), [fNodes, fEdges, filters, selected]);
  // What the filters leave out stays in place, dimmed, unless they are set to hide it.
  const dimRest = filters.rest === 'dim';
  const drawn = useMemo(() => (dimRest ? { nodes: fNodes, edges: fEdges } : visible), [dimRest, fNodes, fEdges, visible]);
  const highlight = useMemo(
    () =>
      dimRest && (visible.nodes.length < fNodes.length || visible.edges.length < fEdges.length)
        ? { nodes: new Set(visible.nodes.map((x) => x.id)), edges: new Set(visible.edges.map((x) => x.id)) }
        : null,
    [dimRest, visible, fNodes, fEdges]
  );
  const edges = useMemo(() => drawn.edges.map((x) => x.e), [drawn]);
  const degree = useMemo(() => {
    const d = new Map<string, number>();
    for (const e of edges) {
      d.set(e.a, (d.get(e.a) ?? 0) + 1);
      d.set(e.b, (d.get(e.b) ?? 0) + 1);
    }
    return d;
  }, [edges]);

  const up = theme === 'dark' ? '#4fc39f' : '#1f8a66';
  const down = theme === 'dark' ? '#ee7088' : '#c8415e';
  const neutral = theme === 'dark' ? 'rgba(170,182,204,0.42)' : 'rgba(110,122,145,0.4)';
  const bg = theme === 'dark' ? '#1a1f2a' : '#fdfdff';
  const fg = theme === 'dark' ? '#e6e9ef' : '#1c2330';
  const accent = theme === 'dark' ? '#6ea2ff' : '#2f6fdf';
  const pathColor = theme === 'dark' ? '#ff7a6b' : '#e0483a';
  const onPath = visible.path?.found ? visible.path.edges : null;
  // When a path is chosen, bring both of its ends into view.
  const pathFound = !!visible.path?.found;
  useEffect(() => {
    if (pathFound && filters.pathFrom && filters.pathTo)
      setFlyTo((f) => ({ id: filters.pathFrom as string, also: filters.pathTo as string, seq: (f?.seq ?? 0) + 1 }));
  }, [pathFound, filters.pathFrom, filters.pathTo]);

  // Everything a path can go through, whether drawn or not: every record, and each record's link to
  // each of its values on the columns that can join records (the same unit, the same job title).
  const world = useMemo(() => {
    if (!index) return null;
    const valueLinks = new Map(o.links.filter((l) => l.kind === 'value').map((l) => [`${l.a}\u0000${l.aCol}`, l]));
    const nodes = new Map<string, GNode>();
    const edges = new Map<string, GEdge>();
    for (const [type, items] of index)
      for (const r of items) {
        const ref: NodeRef = { kind: 'record', type, key: r.key };
        const rid = nodeId(ref);
        nodes.set(rid, { id: rid, ref, label: r.label });
        for (const [c, v] of r.values) {
          const l = valueLinks.get(`${type}\u0000${c}`);
          if (!l) continue;
          const vref: NodeRef = { kind: 'value', type, column: c, value: v };
          const vid = nodeId(vref);
          if (!nodes.has(vid)) nodes.set(vid, { id: vid, ref: vref, label: `${c}: ${labelOf(v)}` });
          const id = edgeKey(l.id, rid, vid);
          edges.set(id, { id, a: rid, b: vid, link: l.id });
        }
      }
    return { nodes, edges };
  }, [index, o]);

  // A path can start or end at any record or value: those on the graph, and every other one.
  const pathRecords = useMemo(() => {
    if (!filtersOpen) return [];
    const out = new Map<string, { id: string; label: string; type: string; key?: string }>();
    const put = (n: GNode): void => {
      if (out.has(n.id)) return;
      out.set(
        n.id,
        n.ref.kind === 'record'
          ? { id: n.id, label: n.label, type: o.type(n.ref.type)?.one ?? n.ref.type, key: n.ref.key === null ? undefined : String(n.ref.key) }
          : { id: n.id, label: n.label, type: 'value' }
      );
    };
    for (const n of view.nodes.values()) put(n);
    if (world) for (const n of world.nodes.values()) put(n);
    return [...out.values()];
  }, [filtersOpen, view, world, o]);

  // A path whose ends the graph does not join (or does not have: a value, a record past the limit) is
  // looked for across everything; what it goes through is brought into the graph, so it shows.
  const pathEnds = filters.pathFrom && filters.pathTo && filters.pathFrom !== filters.pathTo ? [filters.pathFrom, filters.pathTo] : null;
  const pathKey = pathEnds ? JSON.stringify([pathEnds, filters.pathMode, filters.pathMax]) : '';
  useEffect(() => {
    if (!world || !pathEnds || pathFound) return;
    const [from, to] = pathEnds;
    const has = (id: string): boolean => world.nodes.has(id) || view.nodes.has(id);
    if (!has(from) || !has(to)) return;
    const all = new Map(world.edges);
    for (const e of base) all.set(e.id, e);
    const found = findPaths([...all.values()], from, to, filters.pathMode, filters.pathMax);
    if (!found.found) return;
    setView((g) => {
      const next: RGraph = { nodes: new Map(g.nodes), edges: new Map(g.edges), shown: g.shown };
      for (const id of found.nodes) {
        const n = world.nodes.get(id);
        if (n && !next.nodes.has(id)) next.nodes.set(id, n);
      }
      for (const id of found.edges) {
        const e = all.get(id);
        if (e && !next.edges.has(id)) next.edges.set(id, e);
      }
      return next;
    });
    setPathBridges((prev) => new Set([...prev, ...found.edges]));
    // pathKey stands for the ends and the mode; the graph is read when they change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [world, pathKey, pathFound]);

  const lastNodeViews = useRef(new Map<string, RNodeView>());
  const lastEdgeViews = useRef(new Map<string, REdgeView>());
  const nodeViews = useMemo<RNodeView[]>(
    () =>
      keepSame(
        lastNodeViews.current,
        drawn.nodes.map(({ n }) => ({
          id: n.id,
          label: n.label,
          color: color(n.ref),
          size: n.ref.kind === 'value' ? 5 : Math.min(20, 6 + 2.2 * Math.sqrt(degree.get(n.id) ?? 0))
        }))
      ),
    [drawn, color, degree]
  );
  const edgeViews = useMemo<REdgeView[]>(
    () =>
      keepSame(
        lastEdgeViews.current,
        edges.map((e) => {
          // Links on the path between two records are drawn bold, in the path colour.
          if (onPath?.has(e.id)) return { id: e.id, a: e.a, b: e.b, color: pathColor, size: 3.2 };
          const oc = outcome(e);
          return {
            id: e.id,
            a: e.a,
            b: e.b,
            color: oc === 'good' ? withAlpha(up, 0.75) : oc === 'bad' ? withAlpha(down, 0.55) : neutral,
            size: oc === 'good' ? 2.2 : 1.3
          };
        })
      ),
    [edges, outcome, up, down, neutral, onPath, pathColor]
  );

  const tip = useCallback(
    (id: string): RecordTip | null => {
      const n = view.nodes.get(id);
      if (!n) return null;
      const t = o.type(n.ref.type);
      const lines: string[] = [];
      const shown = view.shown.get(id);
      if (shown) for (const [lid, s] of shown) lines.push(`${o.title(o.links.find((l) => l.id === lid) as LinkType, n.ref.type)}: ${count(s.total)}`);
      else if (mode === 'full') {
        lines.push(`${count(degree.get(id) ?? 0)} links shown`);
        if (n.ref.kind === 'record') lines.push('Double-click to explore from here');
      } else lines.push(n.ref.kind === 'value' ? 'Click to see the records that share it' : 'Click to see what it links to');
      return {
        title: n.label,
        kind: n.ref.kind === 'value' ? `${t?.name ?? ''} ${n.ref.column}` : (t?.one ?? ''),
        color: color(n.ref),
        lines: lines.slice(0, 5)
      };
    },
    [view, o, color, mode, degree]
  );

  const setSettings = useCallback(
    (fn: (s: OntologySettings) => void) =>
      update((p) => {
        p.ontology ??= {};
        fn(p.ontology);
      }),
    [update]
  );

  useEffect(() => setIndex(null), [o, run]);
  // The full graph's filter search needs it too, to find records past the limit per type.
  const graphSearch = mode === 'full' ? filters.search.trim().toLowerCase() : '';
  const [pathTexts, setPathTexts] = useState<[string, string]>(['', '']);
  // The filter panel needs it too, for a path's ends.
  const needIndex = !!search.trim() || !!filters.search.trim() || filtersOpen;
  useEffect(() => {
    if (!needIndex || index) return;
    let alive = true;
    void Promise.all(
      o.recordTypes.map(async (t) => {
        const [list, fields] = await Promise.all([listRecords(o, run, t.id, SEARCH_LIMIT), recordFields(o, run, t.id, SEARCH_LIMIT)]);
        const items: SearchItem[] = list.items.map((r) => {
          const values = fields.get(JSON.stringify(r.key)) ?? [];
          const f = values.map(([c, v]) => `${c}: ${String(v)}`);
          return { ...r, fields: f, values, text: [r.label, String(r.key), ...f].join('\n').toLowerCase() };
        });
        return [t.id, items] as const;
      })
    ).then((all) => {
      if (alive) setIndex(new Map(all));
    });
    return () => {
      alive = false;
    };
  }, [needIndex, index, o, run]);

  // A full-graph search that matches records left out by the limit per type brings them in, with
  // their links, a moment after typing stops.
  // So does a path's end typed exactly (a name or a code).
  const pathWant = mode === 'full' ? pathTexts.map((t) => t.trim().toLowerCase()).filter(Boolean) : [];
  const pathWantKey = pathWant.join('\u0000');
  useEffect(() => {
    if ((!graphSearch && !pathWant.length) || !index || !full) return;
    const timer = setTimeout(() => {
      const have = full.g.nodes;
      const add: Record<string, Scalar[]> = {};
      let n = 0;
      const wanted = (r: SearchItem): boolean => {
        const l = r.label.toLowerCase();
        const k = String(r.key).toLowerCase();
        return (!!graphSearch && r.text.includes(graphSearch)) || pathWant.includes(l) || pathWant.includes(k);
      };
      for (const t of fullGraphTypes(o))
        for (const r of index.get(t.id) ?? []) {
          if (n >= PULL_LIMIT) break;
          if (!wanted(r)) continue;
          if (have.has(nodeId({ kind: 'record', type: t.id, key: r.key }))) continue;
          (add[t.id] ??= []).push(r.key);
          n++;
        }
      if (n)
        setExtra((prev) =>
          Object.fromEntries([...new Set([...Object.keys(prev), ...Object.keys(add)])].map((t) => [t, [...(prev[t] ?? []), ...(add[t] ?? [])]]))
        );
    }, 400);
    return () => clearTimeout(timer);
    // pathWantKey stands for pathWant.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphSearch, pathWantKey, index, full, o]);
  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q || !index) return [];
    const out: { ref: NodeRef; label: string; type: string }[] = [];
    // Matches by name or identifier first, then by another column's value (which one, said).
    const other: typeof out = [];
    for (const t of o.recordTypes)
      for (const r of index.get(t.id) ?? []) {
        if (out.length >= 14) break;
        if (r.label.toLowerCase().includes(q) || String(r.key).toLowerCase().includes(q))
          out.push({ ref: { kind: 'record', type: t.id, key: r.key }, label: r.label, type: t.one });
        else if (other.length < 14 && r.text.includes(q)) {
          const f = r.fields.find((x) => x.toLowerCase().includes(q));
          other.push({ ref: { kind: 'record', type: t.id, key: r.key }, label: r.label, type: f ?? t.one });
        }
      }
    return [...out, ...other].slice(0, 14);
  }, [search, index, o]);

  const selNode = selected ? view.nodes.get(selected) : undefined;
  const selEdge = selectedEdge ? view.edges.get(selectedEdge) : undefined;

  const removeNode = (id: string): void => {
    setView((prev) => {
      const next: RGraph = { nodes: new Map(prev.nodes), edges: new Map(prev.edges), shown: new Map(prev.shown) };
      next.nodes.delete(id);
      next.shown.delete(id);
      for (const [k, e] of next.edges) if (e.a === id || e.b === id) next.edges.delete(k);
      return next;
    });
    setTrail((t) => t.filter((x) => x !== id));
    select(null);
  };

  /** Keeps only the selected record and what it links to. */
  const isolate = (id: string): void => {
    // The full graph keeps every record: show the record's surroundings with the local graph filter instead.
    if (mode === 'full') {
      setFilters((f) => ({ ...f, local: true, depth: 1 }));
      return;
    }
    setG((prev) => {
      const keep = new Set([id, ...[...prev.edges.values()].filter((e) => e.a === id || e.b === id).map((e) => (e.a === id ? e.b : e.a))]);
      const next: RGraph = {
        nodes: new Map([...prev.nodes].filter(([k]) => keep.has(k))),
        edges: new Map(),
        shown: new Map([...prev.shown].filter(([k]) => k === id))
      };
      for (const [k, e] of prev.edges) if (keep.has(e.a) && keep.has(e.b) && (e.a === id || e.b === id)) next.edges.set(k, e);
      return next;
    });
  };

  if (!o.recordTypes.length) return <div className="empty">Import some data first. Records and their links show up here.</div>;

  const canvasProps: RecordCanvasProps = {
    growing: !!auto?.running,
    highlight,
    nodes: nodeViews,
    edges: edgeViews,
    background: bg,
    text: fg,
    accent: accent,
    selected: selected,
    selectedEdge: selectedEdge,
    flyTo: flyTo,
    tip: tip,
    onSelect: (id) => select(id),
    onSelectEdge: (id) => {
      setSelected(null);
      setSelectedEdge(id);
    },
    onDive: (id) => {
      const n = full?.g.nodes.get(id);
      if (mode === 'full' && n) {
        // Double-click in the full graph: explore from this record.
        toExplored(n);
        void dive(id);
      } else void dive(id);
    }
  };

  // What the filter panel lists: per type and link, how many there are in the graph and how many are
  // drawn. Only counted while the panel is open.
  const panelCounts = () => {
    const shownNodes = new Set(visible.nodes.map((x) => x.id));
    const shownEdges = new Set(visible.edges.map((x) => x.id));
    const tally = (): { total: number; shown: number } => ({ total: 0, shown: 0 });
    const values = tally();
    const byType = new Map<string, { total: number; shown: number }>();
    for (const x of fNodes) {
      let n = x.kind === 'value' ? values : byType.get(x.type);
      if (!n) byType.set(x.type, (n = tally()));
      n.total++;
      if (shownNodes.has(x.id)) n.shown++;
    }
    const byLink = new Map<string, { total: number; shown: number }>();
    const outcomes = { good: 0, bad: 0, other: 0 };
    for (const e of fEdges) {
      let n = byLink.get(e.link);
      if (!n) byLink.set(e.link, (n = tally()));
      n.total++;
      if (shownEdges.has(e.id)) n.shown++;
      outcomes[e.outcome ?? 'other']++;
    }
    return {
      values,
      outcomes,
      types: (mode === 'full' ? fullGraphTypes(o) : o.recordTypes).map((t) => ({
        id: t.id,
        name: t.name,
        color: palette[t.index % palette.length],
        ...(byType.get(t.id) ?? tally())
      })),
      links: o.links
        .filter((l) => l.on)
        .map((l) => ({ id: l.id, name: l.name, ...(byLink.get(l.id) ?? tally()) }))
        .filter((l) => l.total > 0 || filters.hiddenLinks.includes(l.id))
    };
  };
  const panel = filtersOpen ? panelCounts() : null;
  const nActive = activeFilters(filters);
  const truncated = mode === 'full' && full ? full.info.types.filter((t) => t.loaded < t.total) : [];
  const status = busy
    ? mode === 'full' && !full
      ? 'Loading the full graph…'
      : 'Loading…'
    : view.nodes.size
      ? `${visible.nodes.length === view.nodes.size ? count(view.nodes.size) : `${count(visible.nodes.length)} of ${count(view.nodes.size)}`} records · ${
          visible.edges.length === base.length ? count(base.length) : `${count(visible.edges.length)} of ${count(base.length)}`
        } links${highlight ? ' lit' : ''} · ${mode === 'full' ? 'click a record to read about it, double-click to explore from it' : 'click to dive, double-click for two levels'}`
      : '';
  return (
    <div className="view explore records">
      <div className="view-header records-header">
        <div className="type-chips" role="group" aria-label="Types of records" data-testid="type-chips">
          {o.recordTypes.map((t) => (
            <button
              key={t.id}
              className={`type-chip${t.id === typeId && !selected && !selectedEdge ? ' active' : ''}`}
              onClick={() => {
                setFocusType(t.id);
                select(null);
              }}
            >
              <span className="swatch" style={{ background: palette[t.index % palette.length], borderColor: palette[t.index % palette.length] }} />
              {t.name}
              {(settings.filters?.[t.id]?.length ?? 0) > 0 && (
                <span className="type-chip-filter" title="Filtered">
                  ●
                </span>
              )}
            </button>
          ))}
        </div>
        <span className="grow" />
        <div className="segmented" role="tablist" aria-label="Graph" data-testid="graph-mode">
          {(
            [
              ['explored', 'Explored', 'The records you dive into, a few at a time'],
              ['full', 'Full graph', 'Every record and link, up to a limit per type']
            ] as const
          ).map(([m, label, title]) => (
            <button key={m} role="tab" aria-selected={mode === m} className={mode === m ? 'active' : ''} onClick={() => setMode(m)} title={title}>
              {label}
            </button>
          ))}
        </div>
        <div className="segmented" role="tablist" aria-label="Graph style" data-testid="dims">
          {(['2d', '3d'] as const).map((d) => (
            <button key={d} role="tab" aria-selected={dims === d} className={dims === d ? 'active' : ''} onClick={() => setDims(d)}>
              {d.toUpperCase()}
            </button>
          ))}
        </div>
        {!readOnly && (
          <button
            className={auto?.running ? 'active' : ''}
            onClick={() => setAutoOpen(true)}
            data-testid="auto-explore-button"
            title="Find the links in your data and let the graph explore itself"
          >
            ✦ Auto-explore
          </button>
        )}
        <button onClick={(ev) => setLinksAnchor(ev.currentTarget)} data-testid="links-button">
          Links ({onLinks.size})
        </button>
        <button
          className={filtersOpen || nActive ? 'active' : ''}
          onClick={() => setFiltersOpen((v) => !v)}
          aria-pressed={filtersOpen}
          data-testid="filters-button"
          title="Filter what the graph shows"
        >
          Filters{nActive ? ` (${nActive})` : ''}
        </button>
        {mode === 'explored' && (
          <button onClick={() => (live.current++, setG(emptyGraph()), select(null), setTrail([]), setAuto(null))} title="Clear the graph and start again">
            Clear
          </button>
        )}
        <input
          className="explore-search"
          aria-label="Find a record"
          placeholder="Find a record…"
          value={search}
          onChange={(ev) => setSearch(ev.target.value)}
        />
      </div>
      {autoOpen && <AutoExploreDialog onClose={() => setAutoOpen(false)} onExplore={(b) => setPendingAuto(b)} />}
      {linksAnchor && (
        <Popover anchor={linksAnchor} onClose={() => setLinksAnchor(null)}>
          <LinksMenu o={o} setSettings={setSettings} />
        </Popover>
      )}
      {search.trim() && (
        <div className="explore-matches" data-testid="record-matches">
          {!index ? (
            <span className="faint">Searching…</span>
          ) : matches.length ? (
            matches.map((m) => (
              <button
                key={nodeId(m.ref)}
                className="small"
                onClick={() => {
                  setSearch('');
                  open(m.ref, m.label);
                }}
              >
                <span className="swatch" style={{ background: color(m.ref), borderColor: color(m.ref) }} />
                {m.label} <span className="faint">{m.type}</span>
              </button>
            ))
          ) : (
            <span className="faint">No records match.</span>
          )}
        </div>
      )}
      <div className="explore-body">
        <div className="explore-main">
          {dims === '3d' ? (
            <Suspense fallback={<div className="graph-wrap" />}>
              <RecordCanvas3D {...canvasProps} />
            </Suspense>
          ) : (
            <RecordCanvas {...canvasProps} />
          )}
          {auto && (
            <div className={`auto-status${auto.running ? ' running' : ''}`} data-testid="auto-status" data-done={auto.done ?? ''}>
              <span>
                {auto.running
                  ? `${auto.paused ? 'Paused' : 'Auto-exploring'} · wave ${auto.wave} · ${count(view.nodes.size)} records · ${count(base.length)} links`
                  : `Explored ${count(auto.records)} records and ${count(auto.links)} links in ${auto.wave} ${auto.wave === 1 ? 'wave' : 'waves'}${
                      auto.done === 'complete' ? ', everything linked to the start' : auto.done === 'stopped' ? ', stopped' : ''
                    }`}
              </span>
              {auto.running ? (
                <>
                  <button className="small" onClick={() => pauseAuto(!auto.paused)} data-testid="auto-pause">
                    {auto.paused ? 'Resume' : 'Pause'}
                  </button>
                  <button className="small" onClick={stopAuto} data-testid="auto-stop">
                    Stop
                  </button>
                </>
              ) : (
                <button className="small ghost" onClick={() => setAuto(null)} aria-label="Close">
                  ✕
                </button>
              )}
            </div>
          )}
          {!readOnly && !auto && !busy && o.recordTypes.length > 1 && !o.links.some((l) => l.on && l.kind !== 'value') && (
            <div className="auto-hint" data-testid="auto-hint">
              <span>Your tables are not linked yet.</span>
              <button className="small primary" onClick={() => setAutoOpen(true)}>
                ✦ Auto-explore
              </button>
              <span className="faint">finds the links in your data and explores them.</span>
            </div>
          )}
          {panel && (
            <GraphFilterPanel
              filters={filters}
              onChange={setFilters}
              onClose={() => setFiltersOpen(false)}
              types={panel.types}
              values={panel.values.total ? { id: 'values', name: 'Shared values', ...panel.values } : null}
              links={panel.links}
              outcomes={panel.outcomes}
              selectedLabel={selNode?.label ?? null}
              records={pathRecords}
              selectedId={selNode && selNode.ref.kind === 'record' ? selNode.id : null}
              path={visible.path}
              onPathText={(end, t) => setPathTexts((p) => (end === 0 ? [t, p[1]] : [p[0], t]))}
              dataFilters={o.recordTypes.flatMap((t) => (settings.filters?.[t.id]?.length ? [{ name: t.name, n: settings.filters[t.id].length }] : []))}
            />
          )}
          {!busy && view.nodes.size > 0 && visible.nodes.length === 0 && (
            <div className={filtersOpen ? 'graph-empty beside-panel' : 'graph-empty'} data-testid="graph-empty">
              <span>
                {filters.search.trim() && (truncated.length > 0 || mode === 'explored')
                  ? `No record on the graph matches “${filters.search.trim()}”: the graph has only some of the records.`
                  : 'No records match the filters.'}
              </span>
              {filters.search.trim() && (truncated.length > 0 || mode === 'explored') && (
                <button
                  className="small primary"
                  onClick={() => {
                    // "Find a record" looks through every record, not just those on the graph.
                    setSearch(filters.search.trim());
                    setFilters((f) => ({ ...f, search: '' }));
                  }}
                  data-testid="graph-empty-find"
                >
                  Find it in all records
                </button>
              )}
              <button className="small" onClick={() => setFilters(DEFAULT_FILTERS)}>
                Reset filters
              </button>
            </div>
          )}
          {(truncated.length > 0 || (full?.info.edgesTruncated && mode === 'full')) && (
            <div className="full-note" data-testid="full-note">
              <span>
                {truncated.map((t) => `${count(t.loaded)} of ${count(t.total)} ${o.type(t.type)?.name ?? t.type}`).join(', ')}
                {truncated.length ? ' loaded' : ''}
                {full?.info.edgesTruncated ? `${truncated.length ? '; ' : ''}not every link is drawn` : ''}.
              </span>
              <label>
                Up to{' '}
                <select value={perType} onChange={(e) => setPerType(Number(e.target.value))} aria-label="Records per type" data-testid="per-type">
                  {PER_TYPE_CHOICES.map((c) => (
                    <option key={c} value={c}>
                      {count(c)}
                    </option>
                  ))}
                </select>{' '}
                per type
              </label>
            </div>
          )}
          {trail.length > 0 && (
            <nav className="records-trail" aria-label="Path" data-testid="records-trail">
              {trail.map((id, i) => {
                const n = view.nodes.get(id);
                if (!n) return null;
                return (
                  <span key={id} className="crumb">
                    {i > 0 && <span className="crumb-sep">›</span>}
                    <button className={id === selected ? 'active' : ''} onClick={() => select(id, { trail: false })}>
                      <span className="swatch" style={{ background: color(n.ref), borderColor: color(n.ref) }} />
                      {n.label}
                    </button>
                  </span>
                );
              })}
            </nav>
          )}
          <div
            className={`explore-status${busy ? ' busy' : ''}`}
            data-testid="records-status"
            data-busy={busy ? 'true' : 'false'}
            data-records={visible.nodes.length}
            data-links={visible.edges.length}
          >
            {status}
          </div>
        </div>
        <aside className="explore-side records-side" data-testid="records-panel">
          {selEdge ? (
            <EdgePanel e={selEdge} o={o} g={view} color={color} onPick={(id) => select(id)} />
          ) : selNode && selNode.ref.kind === 'record' ? (
            <RecordPanel
              key={selNode.id}
              n={selNode as GNode & { ref: Extract<NodeRef, { kind: 'record' }> }}
              o={o}
              run={run}
              g={view}
              color={color}
              onPick={(id) => select(id)}
              onMore={(l) => (toExplored(selNode), void expand(selNode.id, [l], MORE_LIMIT))}
              onAll={() => (toExplored(selNode), void expand(selNode.id, undefined, MORE_LIMIT))}
              onOpen={open}
              onRemove={() => removeNode(selNode.id)}
              onIsolate={() => isolate(selNode.id)}
              onBack={() => select(null)}
            />
          ) : selNode && selNode.ref.kind === 'value' ? (
            <ValuePanel
              n={selNode}
              o={o}
              g={view}
              color={color}
              onPick={(id) => select(id)}
              onMore={() => (toExplored(selNode), void expand(selNode.id, undefined, MORE_LIMIT))}
              onBack={() => select(null)}
            />
          ) : typeId ? (
            <TypePanel key={typeId} typeId={typeId} o={o} run={run} palette={palette} settings={settings} setSettings={setSettings} onOpen={open} />
          ) : null}
        </aside>
      </div>
    </div>
  );
}

function LinksMenu({ o, setSettings }: { o: Ontology; setSettings(fn: (s: OntologySettings) => void): void }): React.JSX.Element {
  const toggle = (l: LinkType): void =>
    setSettings((s) => {
      if (l.kind === 'value') {
        const key = `${l.a}.${l.aCol}`;
        const cur = new Set(s.valueLinks ?? []);
        if (l.on) cur.delete(key);
        else cur.add(key);
        s.valueLinks = [...cur];
      } else s.links = { ...(s.links ?? {}), [l.id]: !l.on };
    });
  const groups: [string, LinkType[]][] = [
    ['Relationships', o.links.filter((l) => l.kind === 'direct')],
    ['Through a joining table', o.links.filter((l) => l.kind === 'via')],
    ['Records that share a value', o.links.filter((l) => l.kind === 'value')]
  ];
  const setShow = (id: string, show: 'records' | 'series' | 'hidden'): void =>
    setSettings((s) => void (s.types = { ...(s.types ?? {}), [id]: { ...(s.types?.[id] ?? {}), show } }));
  return (
    <div className="links-menu" data-testid="links-menu">
      <MenuTitle>Types of record shown</MenuTitle>
      {o.types.map((t) =>
        t.show === 'series' ? (
          <div key={t.id} className="faint links-hint">
            {t.name}: shown inside the records it belongs to
          </div>
        ) : (
          <MenuItem key={t.id} checked={t.show === 'records'} onClick={() => setShow(t.id, t.show === 'records' ? 'hidden' : 'records')}>
            {t.name}
          </MenuItem>
        )
      )}
      {groups
        .filter(([, ls]) => ls.length)
        .map(([title, ls]) => (
          <div key={title}>
            <MenuTitle>{title}</MenuTitle>
            {ls.length > 1 && (
              <MenuItem
                checked={ls.every((l) => l.on)}
                onClick={() => {
                  const on = !ls.every((l) => l.on);
                  setSettings((s) => {
                    for (const l of ls) {
                      if (l.kind === 'value') {
                        const cur = new Set(s.valueLinks ?? []);
                        if (on) cur.add(`${l.a}.${l.aCol}`);
                        else cur.delete(`${l.a}.${l.aCol}`);
                        s.valueLinks = [...cur];
                      } else s.links = { ...(s.links ?? {}), [l.id]: on };
                    }
                  });
                }}
              >
                <b>All of these</b>
              </MenuItem>
            )}
            {ls.map((l) => (
              <MenuItem key={l.id} checked={l.on} onClick={() => toggle(l)}>
                {l.name}
              </MenuItem>
            ))}
          </div>
        ))}
      {!o.links.some((l) => l.kind !== 'value') && (
        <div className="faint links-hint">Link your tables in the Model view to follow records from one table to another.</div>
      )}
    </div>
  );
}

function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): { value: T | null; error: string | null } {
  const [state, setState] = useState<{ value: T | null; error: string | null }>({ value: null, error: null });
  useEffect(() => {
    let alive = true;
    setState({ value: null, error: null });
    fn().then(
      (value) => alive && setState({ value, error: null }),
      (e: unknown) => alive && setState({ value: null, error: e instanceof Error ? e.message : String(e) })
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}

function Bars({ b, total, accent }: { b: Breakdown; total: number; accent: string }): React.JSX.Element {
  const max = Math.max(1, ...b.items.map((x) => x.count));
  return (
    <div className="rec-bars" data-testid="breakdown">
      <div className="rec-bars-head">
        <span className="faint">by {b.column}</span>
        {b.success && (
          <b className="rec-rate" data-testid="success-rate">
            {pct(b.success.rate)} {b.success.value.toLowerCase()}
          </b>
        )}
      </div>
      {b.items.map((x) => (
        <div key={x.value} className="rec-bar">
          <span className="rec-bar-label" title={x.value}>
            {x.value}
          </span>
          <span className="rec-bar-track">
            <span
              className="rec-bar-fill"
              style={{ width: `${(x.count / max) * 100}%`, background: GOOD.test(x.value) ? 'var(--dim)' : BAD.test(x.value) ? 'var(--link-less)' : accent }}
            />
          </span>
          <span className="rec-bar-n">{count(x.count)}</span>
        </div>
      ))}
      {total > b.items.reduce((s, x) => s + x.count, 0) && <div className="faint">and others</div>}
    </div>
  );
}

function TrendLine({ t, label, color }: { t: Trend; label: string; color: string }): React.JSX.Element {
  const first = formatDate(t.periods[0], 'month');
  const last = formatDate(t.periods[t.periods.length - 1], 'month');
  return (
    <div className="rec-trend">
      <div className="rec-bars-head">
        <span className="faint">{label} per month</span>
        <span className="faint">
          {first} – {last}
        </span>
      </div>
      <Sparkline series={t.counts} color={color} />
    </div>
  );
}

function TypePanel({
  typeId,
  o,
  run,
  palette,
  settings,
  setSettings,
  onOpen
}: {
  typeId: string;
  o: Ontology;
  run: ReturnType<typeof makeRunner>;
  palette: string[];
  settings: OntologySettings;
  setSettings(fn: (s: OntologySettings) => void): void;
  onOpen(ref: NodeRef, label: string): void;
}): React.JSX.Element {
  const t = o.type(typeId);
  const { value: ins, error } = useAsync<TypeInsight>(() => typeInsights(o, run, typeId), [o, run, typeId]);
  const measures = useAsync(() => typeMeasures(o, run, typeId), [o, run, typeId]);
  const [filterAnchor, setFilterAnchor] = useState<HTMLElement | null>(null);
  const [editing, setEditing] = useState<{ field: FieldRef; filter?: FilterDef; index?: number } | null>(null);
  if (!t) return <div />;
  const filters = settings.filters?.[t.id] ?? [];
  const c = palette[t.index % palette.length];
  const saveFilter = (f: FilterDef, index?: number): void =>
    setSettings((s) => {
      const list = [...(s.filters?.[t.id] ?? [])];
      if (index === undefined) list.push(f);
      else list[index] = f;
      s.filters = { ...(s.filters ?? {}), [t.id]: list };
    });
  const removeFilter = (index: number): void =>
    setSettings((s) => {
      const list = (s.filters?.[t.id] ?? []).filter((_, i) => i !== index);
      const next = { ...(s.filters ?? {}) };
      if (list.length) next[t.id] = list;
      else delete next[t.id];
      s.filters = next;
    });
  const stringCols = t.table.columns.filter((x) => typeOf(x) === 'string');
  return (
    <div className="col" style={{ gap: 12 }} data-testid="type-panel">
      <div>
        <div className="faint">Type of record</div>
        <h2 className="rec-title">
          <span className="swatch" style={{ background: c, borderColor: c }} />
          {t.name}
        </h2>
        <div className="rec-big" data-testid="type-count">
          {ins ? `${count(ins.count)} ${ins.count === 1 ? t.one.toLowerCase() : t.name.toLowerCase()}` : error ? '' : '…'}
          {filters.length > 0 && <span className="faint"> after filters</span>}
        </div>
        {error && <div className="banner warning">{error}</div>}
      </div>

      <section className="rec-section">
        <div className="row">
          <h3 className="grow">Filters</h3>
          <button className="small" onClick={(ev) => setFilterAnchor(ev.currentTarget)} data-testid="add-filter">
            + Filter
          </button>
        </div>
        {filters.length ? (
          <div className="rec-filters" data-testid="type-filters">
            {filters.map((f, i) => (
              <span key={f.id} className="pill">
                <button className="pill-text link-button" onClick={() => setEditing({ field: f.field, filter: f, index: i })}>
                  {describeFilter(f)}
                </button>
                <button aria-label="Remove filter" onClick={() => removeFilter(i)}>
                  ✕
                </button>
              </span>
            ))}
          </div>
        ) : (
          <div className="faint">All {t.name.toLowerCase()}. Filters here apply wherever these records appear.</div>
        )}
        {filterAnchor && (
          <Popover anchor={filterAnchor} onClose={() => setFilterAnchor(null)}>
            <MenuTitle>Filter {t.name.toLowerCase()} by</MenuTitle>
            {t.table.columns.map((x) => (
              <MenuItem
                key={x.name}
                onClick={() => {
                  setFilterAnchor(null);
                  setEditing({ field: { kind: 'column', table: t.id, column: x.name } });
                }}
              >
                {x.name}
              </MenuItem>
            ))}
          </Popover>
        )}
        {editing && (
          <FilterDialog
            field={editing.field}
            filter={editing.filter}
            onSave={(f) => (saveFilter(f, editing.index), setEditing(null))}
            onClose={() => setEditing(null)}
          />
        )}
      </section>

      <Measures state={measures} color={c} onOpen={onOpen} />

      {ins?.leaders.map((l) => {
        const max = Math.max(1, ...l.items.map((x) => x.count));
        return (
          <section key={l.link} className="rec-section" data-testid="leaders">
            <h3>Most {l.title.toLowerCase()}</h3>
            <div className="faint">
              {count(l.average)} per {t.one.toLowerCase()} on average
            </div>
            {l.items.map((x) => (
              <button key={String(x.key)} className="rec-leader" onClick={() => onOpen({ kind: 'record', type: t.id, key: x.key }, x.label)}>
                <span className="rec-bar-label">{x.label}</span>
                <span className="rec-bar-track">
                  <span className="rec-bar-fill" style={{ width: `${(x.count / max) * 100}%`, background: c }} />
                </span>
                <span className="rec-bar-n">{count(x.count)}</span>
              </button>
            ))}
          </section>
        );
      })}
      {ins?.breakdowns.map((b) => (
        <section key={b.column} className="rec-section">
          <Bars b={b} total={ins.count} accent={c} />
        </section>
      ))}
      {ins?.trend && (
        <section className="rec-section">
          <TrendLine t={ins.trend} label={`New ${t.name.toLowerCase()}`} color={c} />
        </section>
      )}
      <section className="rec-section">
        <h3>How records read</h3>
        <label className="row rec-setting">
          <span className="grow faint">Named by</span>
          <select
            value={t.label}
            aria-label="Named by"
            onChange={(ev) => setSettings((s) => void (s.types = { ...(s.types ?? {}), [t.id]: { ...(s.types?.[t.id] ?? {}), label: ev.target.value } }))}
          >
            {[t.key, ...stringCols.map((x) => x.name).filter((x) => x !== t.key)].map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </label>
        <label className="row rec-setting">
          <span className="grow faint">Identified by</span>
          <select
            value={t.key}
            aria-label="Identified by"
            onChange={(ev) => setSettings((s) => void (s.types = { ...(s.types ?? {}), [t.id]: { ...(s.types?.[t.id] ?? {}), key: ev.target.value } }))}
          >
            {t.table.columns.map((x) => (
              <option key={x.name} value={x.name}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        <RoleSettings o={o} typeId={t.id} setSettings={setSettings} />
      </section>
      <div className="faint">Click a record to bring in everything it links to. Click a link to see its details.</div>
    </div>
  );
}

function Details({ d, o, typeId }: { d: RecordDetails; o: Ontology; typeId: string }): React.JSX.Element {
  const t = o.type(typeId);
  const types = new Map(t?.table.columns.map((c) => [c.name, typeOf(c)]));
  const fmt = (col: string, v: Scalar): string => (v === null ? '—' : formatValue(v, types.get(col) ?? 'string'));
  if (d.rows.length <= 1) {
    const row = d.rows[0] ?? [];
    return (
      <dl className="stat-grid rec-props" data-testid="record-details">
        {d.columns.map((c, i) => (
          <div key={c} className="rec-prop">
            <dt>{c}</dt>
            <dd>{fmt(c, row[i] ?? null)}</dd>
          </div>
        ))}
      </dl>
    );
  }
  // Several rows: what they share, then the rows.
  const shared = d.columns.map((c, i) => ({ c, i, v: d.rows[0][i] })).filter((x) => d.rows.every((r) => r[x.i] === x.v));
  const varying = d.columns.map((c, i) => ({ c, i })).filter((x) => !shared.some((s) => s.i === x.i));
  return (
    <div className="col" style={{ gap: 6 }} data-testid="record-details">
      <dl className="stat-grid rec-props">
        {shared.map((x) => (
          <div key={x.c} className="rec-prop">
            <dt>{x.c}</dt>
            <dd>{fmt(x.c, x.v)}</dd>
          </div>
        ))}
      </dl>
      <div className="faint">
        {d.rows.length}
        {d.truncated ? '+' : ''} rows
      </div>
      <div className="rec-rows">
        <table>
          <thead>
            <tr>
              {varying.slice(0, 5).map((x) => (
                <th key={x.c}>{x.c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {d.rows.slice(0, 12).map((r, ri) => (
              <tr key={ri}>
                {varying.slice(0, 5).map((x) => (
                  <td key={x.c}>{fmt(x.c, r[x.i])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function RecordPanel({
  n,
  o,
  run,
  g,
  color,
  onPick,
  onMore,
  onAll,
  onOpen,
  onRemove,
  onIsolate,
  onBack
}: {
  n: GNode & { ref: Extract<NodeRef, { kind: 'record' }> };
  o: Ontology;
  run: ReturnType<typeof makeRunner>;
  g: RGraph;
  color(ref: NodeRef): string;
  onPick(id: string): void;
  onMore(l: LinkType): void;
  onAll(): void;
  onOpen(ref: NodeRef, label: string): void;
  onRemove(): void;
  onIsolate(): void;
  onBack(): void;
}): React.JSX.Element {
  const t = o.type(n.ref.type);
  const details = useAsync(() => recordDetails(o, run, n.ref.type, n.ref.key), [o, run, n.id]);
  const insights = useAsync(() => recordInsights(o, run, n.ref.type, n.ref.key), [o, run, n.id]);
  const measures = useAsync(() => recordMeasures(o, run, n.ref.type, n.ref.key), [o, run, n.id]);
  const shown = g.shown.get(n.id);
  const links = o.linksOf(n.ref.type);
  const c = color(n.ref);
  return (
    <div className="col" style={{ gap: 12 }} data-testid="record-panel">
      <div className="row">
        <button className="small ghost" onClick={onBack}>
          ← {t?.name}
        </button>
        <span className="grow" />
        <button className="small" onClick={onIsolate} title="Keep only this record and what it links to">
          Focus
        </button>
        <button className="small" onClick={onRemove} title="Take this record out of the graph">
          Remove
        </button>
      </div>
      <div>
        <div className="faint">{t?.one}</div>
        <h2 className="rec-title" data-testid="record-title">
          <span className="swatch" style={{ background: c, borderColor: c }} />
          {n.label}
        </h2>
      </div>
      <Measures state={measures} color={c} onOpen={onOpen} />
      {details.value ? (
        <Details d={details.value} o={o} typeId={n.ref.type} />
      ) : details.error ? (
        <div className="banner warning">{details.error}</div>
      ) : (
        <div className="faint">Loading…</div>
      )}
      {insights.error && <div className="banner warning">{insights.error}</div>}
      {links.map((l) => {
        const ins = insights.value?.find((x) => x.link === l.id);
        const s = shown?.get(l.id);
        const inGraph = [...g.edges.values()].filter((e) => e.link === l.id && (e.a === n.id || e.b === n.id));
        return (
          <LinkSection
            key={l.id}
            l={l}
            title={o.title(l, n.ref.type)}
            one={t?.one ?? ''}
            ins={ins}
            shown={s}
            inGraph={inGraph}
            self={n.id}
            g={g}
            color={color}
            onPick={onPick}
            onMore={() => onMore(l)}
          />
        );
      })}
      {links.length === 0 && (
        <div className="faint">No links are followed from {t?.name.toLowerCase()}. Turn some on under Links, or link the tables in the Model view.</div>
      )}
      {shown && [...shown.values()].some((x) => x.shown < x.total) && (
        <button onClick={onAll} data-testid="show-everything">
          Show more of everything
        </button>
      )}
    </div>
  );
}

function LinkSection({
  l,
  title,
  one,
  ins,
  shown,
  inGraph,
  self,
  g,
  color,
  onPick,
  onMore
}: {
  l: LinkType;
  title: string;
  one: string;
  ins?: LinkInsight;
  shown?: { shown: number; total: number };
  inGraph: GEdge[];
  self: string;
  g: RGraph;
  color(ref: NodeRef): string;
  onPick(id: string): void;
  onMore(): void;
}): React.JSX.Element {
  const total = ins?.total ?? shown?.total;
  const accent = 'var(--accent)';
  return (
    <section className="rec-section" data-testid="link-section">
      <div className="row">
        <h3 className="grow">
          {title}
          {total !== undefined && <span className="rec-count"> {count(total)}</span>}
        </h3>
        {shown && shown.shown < shown.total && (
          <button className="small" onClick={onMore} data-testid="show-more">
            Show {count(Math.min(MORE_LIMIT, shown.total) - shown.shown)} more
          </button>
        )}
      </div>
      {ins?.rank !== undefined && ins.of !== undefined && ins.average !== undefined && (
        <div className="rec-compare" data-testid="rank">
          <b>
            #{ins.rank} of {count(ins.of)}
          </b>{' '}
          {one.toLowerCase()}s ·{' '}
          {ins.average > 0 ? (
            <span className={ins.total >= ins.average ? 'up' : 'down'}>
              {ins.total >= ins.average ? `${(ins.total / ins.average).toFixed(1)}× the average` : `${pct(1 - ins.total / ins.average)} below the average`}
            </span>
          ) : null}{' '}
          <span className="faint">({count(ins.average)})</span>
        </div>
      )}
      {ins?.sums.map((s) => (
        <div key={s.column} className="rec-compare">
          {s.column}: <b>{formatNumber(s.value, { style: 'compact', decimals: 1 })}</b>
          {s.average !== undefined && s.average > 0 && (
            <span className="faint">
              {' '}
              · average {formatNumber(s.average, { style: 'compact', decimals: 1 })} per {one.toLowerCase()}
            </span>
          )}
        </div>
      ))}
      {ins?.breakdowns.map((b) => (
        <Bars key={b.column} b={b} total={ins.total} accent={accent} />
      ))}
      {ins?.trend && (
        <TrendLine
          t={ins.trend}
          label={title}
          color={color(
            l.kind === 'via' || l.kind === 'direct'
              ? { kind: 'record', type: l.a === self.split('|')[1] ? l.b : l.a, key: null }
              : { kind: 'value', type: '', column: '', value: null }
          )}
        />
      )}
      {inGraph.length > 0 && (
        <div className="rec-list">
          {inGraph.map((e) => {
            const other = g.nodes.get(e.a === self ? e.b : e.a);
            if (!other) return null;
            const detail = Object.entries(e.props ?? {})
              .filter(([, v]) => v !== null && v !== '')
              .slice(0, 2)
              .map(([, v]) => (typeof v === 'string' && /^\d{4}-\d\d-\d\d/.test(v) ? formatDate(v, 'day') : text(v)))
              .join(' · ');
            return (
              <button key={e.id} className="rec-item" onClick={() => onPick(other.id)} title={`Open ${other.label}`}>
                <span className="swatch" style={{ background: color(other.ref), borderColor: color(other.ref) }} />
                <span className="rec-item-label">{other.label}</span>
                {detail && <span className="faint rec-item-detail">{detail}</span>}
              </button>
            );
          })}
        </div>
      )}
      {total === 0 && <div className="faint">None{l.kind === 'via' ? '' : ' linked'}.</div>}
    </section>
  );
}

function ValuePanel({
  n,
  o,
  g,
  color,
  onPick,
  onMore,
  onBack
}: {
  n: GNode;
  o: Ontology;
  g: RGraph;
  color(ref: NodeRef): string;
  onPick(id: string): void;
  onMore(): void;
  onBack(): void;
}): React.JSX.Element {
  if (n.ref.kind !== 'value') return <div />;
  const t = o.type(n.ref.type);
  const s = [...(g.shown.get(n.id)?.values() ?? [])][0];
  const linked = [...g.edges.values()].filter((e) => e.a === n.id || e.b === n.id);
  return (
    <div className="col" style={{ gap: 12 }} data-testid="value-panel">
      <div className="row">
        <button className="small ghost" onClick={onBack}>
          ← {t?.name}
        </button>
      </div>
      <div>
        <div className="faint">
          {t?.name} {n.ref.column}
        </div>
        <h2 className="rec-title">{text(n.ref.value)}</h2>
        {s && (
          <div className="rec-big">
            {count(s.total)} {t?.name.toLowerCase()}
          </div>
        )}
      </div>
      {s && s.shown < s.total && (
        <button onClick={onMore} data-testid="show-more">
          Show more
        </button>
      )}
      <div className="rec-list">
        {linked.map((e) => {
          const other = g.nodes.get(e.a === n.id ? e.b : e.a);
          return other ? (
            <button key={e.id} className="rec-item" onClick={() => onPick(other.id)}>
              <span className="swatch" style={{ background: color(other.ref), borderColor: color(other.ref) }} />
              <span className="rec-item-label">{other.label}</span>
            </button>
          ) : null;
        })}
      </div>
    </div>
  );
}

function EdgePanel({ e, o, g, color, onPick }: { e: GEdge; o: Ontology; g: RGraph; color(ref: NodeRef): string; onPick(id: string): void }): React.JSX.Element {
  const l = o.links.find((x) => x.id === e.link);
  const ends = [g.nodes.get(e.a), g.nodes.get(e.b)].filter((x): x is GNode => !!x);
  const bridge = l?.bridge ? o.type(l.bridge) : undefined;
  const types = new Map(bridge?.table.columns.map((c) => [c.name, typeOf(c)]));
  return (
    <div className="col" style={{ gap: 12 }} data-testid="edge-panel">
      <div>
        <div className="faint">Link</div>
        <h2 className="rec-title">{bridge ? bridge.one : (l?.name ?? 'Link')}</h2>
        <div className="faint">{l?.name}</div>
      </div>
      <div className="rec-list">
        {ends.map((n) => (
          <button key={n.id} className="rec-item" onClick={() => onPick(n.id)}>
            <span className="swatch" style={{ background: color(n.ref), borderColor: color(n.ref) }} />
            <span className="rec-item-label">{n.label}</span>
            <span className="faint rec-item-detail">{o.type(n.ref.type)?.one}</span>
          </button>
        ))}
      </div>
      {e.props && Object.keys(e.props).length > 0 && (
        <dl className="stat-grid rec-props" data-testid="edge-details">
          {Object.entries(e.props).map(([k, v]) => (
            <div key={k} className="rec-prop">
              <dt>{k}</dt>
              <dd>{v === null ? '—' : formatValue(v, types.get(k) ?? 'string')}</dd>
            </div>
          ))}
        </dl>
      )}
      {(e.rows ?? 0) > 1 && <div className="faint">{e.rows} rows link these two; the first is shown.</div>}
      {l?.kind === 'direct' && (
        <div className="faint">
          {o.type(l.a)?.name}.{l.aCol} = {o.type(l.b)?.name}.{l.bCol}
        </div>
      )}
    </div>
  );
}

/** HR measures: metric rows with their comparison, ranked bars that open a record, and a weekly series. */
function Measures({
  state,
  color,
  onOpen
}: {
  state: { value: MetricSection[] | null; error: string | null };
  color: string;
  onOpen(ref: NodeRef, label: string): void;
}): React.JSX.Element | null {
  if (state.error) return <div className="banner warning">{state.error}</div>;
  if (!state.value?.length) return null;
  return (
    <>
      {state.value.map((s) => (
        <section key={s.id} className="rec-section rec-measures" data-testid="measures" data-section={s.id}>
          <h3>{s.title}</h3>
          <dl className="rec-metrics">
            {s.metrics.map((m) => (
              <div key={m.id} className={`rec-metric${m.tone ? ` ${m.tone}` : ''}`} data-metric={m.id}>
                <dt>{m.label}</dt>
                <dd>
                  <b>{m.value}</b>
                  {m.note && <span className="faint"> {m.note}</span>}
                </dd>
              </div>
            ))}
          </dl>
          {s.series && <SeriesChart s={s.series} color={color} />}
          {s.bars.map((b) => {
            const max = Math.max(...b.items.map((x) => x.value), 1e-9);
            return (
              <div key={b.title} className="rec-bars" data-testid="measure-bars">
                <div className="rec-bars-head">
                  <span className="faint">{b.title}</span>
                </div>
                {b.items.map((x) => {
                  const body = (
                    <>
                      <span className="rec-bar-label" title={x.label}>
                        {x.label}
                      </span>
                      <span className="rec-bar-track">
                        <span
                          className="rec-bar-fill"
                          style={{
                            width: `${(x.value / max) * 100}%`,
                            background: x.tone === 'bad' ? 'var(--link-less)' : x.tone === 'good' ? 'var(--dim)' : color
                          }}
                        />
                      </span>
                      <span className="rec-bar-n rec-bar-text">{x.text}</span>
                    </>
                  );
                  return x.open ? (
                    <button key={x.label} className="rec-leader" onClick={() => x.open && onOpen(x.open.ref, x.open.label)}>
                      {body}
                    </button>
                  ) : (
                    <div key={x.label} className="rec-bar">
                      {body}
                    </div>
                  );
                })}
              </div>
            );
          })}
          {s.note && <div className="faint">{s.note}</div>}
        </section>
      ))}
    </>
  );
}

/** A weekly series as a small line, with a dashed reference level (contracted hours) when there is one. */
function SeriesChart({ s, color }: { s: MetricSeries; color: string }): React.JSX.Element {
  const w = 300;
  const h = 64;
  const top = Math.max(...s.values, s.reference ?? 0) * 1.08 || 1;
  const x = (i: number): number => (s.values.length < 2 ? w / 2 : (i / (s.values.length - 1)) * w);
  const y = (v: number): number => h - (v / top) * h;
  const line = s.values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  return (
    <div className="rec-trend" data-testid="measure-series">
      <div className="rec-bars-head">
        <span className="faint">{s.label}</span>
        <span className="faint">
          {formatDate(s.periods[0], 'day')} – {formatDate(s.periods[s.periods.length - 1], 'day')}
        </span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="rec-series" role="img" aria-label={s.label}>
        <path d={`${line} L${w},${h} L0,${h} Z`} fill={color} opacity={0.12} />
        <path d={line} fill="none" stroke={color} strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
        {s.reference !== undefined && (
          <line
            x1={0}
            x2={w}
            y1={y(s.reference)}
            y2={y(s.reference)}
            stroke="currentColor"
            strokeDasharray="4 3"
            opacity={0.5}
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      {s.reference !== undefined && (
        <div className="faint">
          Dashed line: {s.referenceLabel ?? 'reference'} ({count(s.reference)})
        </div>
      )}
    </div>
  );
}

/** Which columns the HR measures read, and whether a table's rows are records, a series or hidden. */
function RoleSettings({
  o,
  typeId,
  setSettings
}: {
  o: Ontology;
  typeId: string;
  setSettings(fn: (s: OntologySettings) => void): void;
}): React.JSX.Element | null {
  const t = o.type(typeId);
  if (!t) return null;
  const roles = rolesOf(o, typeId);
  const setRole = (role: string, column: string): void =>
    setSettings((s) => {
      const cur = s.types?.[typeId] ?? {};
      s.types = { ...(s.types ?? {}), [typeId]: { ...cur, roles: { ...(cur.roles ?? {}), [role]: column } } };
    });
  return (
    <details className="rec-roles">
      <summary className="faint">Columns used for HR measures</summary>
      {ROLES.map((r) => {
        const options = t.table.columns.filter((c) => r.types.includes(typeOf(c)));
        if (!options.length) return null;
        return (
          <label key={r.role} className="row rec-setting">
            <span className="grow faint">{r.label}</span>
            <select value={roles[r.role] ?? ''} aria-label={r.label} onChange={(ev) => setRole(r.role, ev.target.value)}>
              <option value="">—</option>
              {options.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        );
      })}
    </details>
  );
}
