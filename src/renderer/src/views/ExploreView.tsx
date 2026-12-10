// Explore: a relationship graph of the values in your data, with a written briefing, ranked insights,
// a value's own story and records, search-around expansion, what-if scenarios and a timeline.
// See docs/EXPLORE.md.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { briefingText, makeBriefing, type Briefing, type BriefItem } from '@shared/explore/briefing';
import {
  allFields,
  coreGraph,
  loadBase,
  loadExpansions,
  loadWindow,
  MAX_FIELDS,
  refKey,
  valueKey,
  visibleEdges,
  type Base,
  type GEdge,
  type GNode,
  type GraphData,
  type TimeWindow
} from '@shared/explore/graph';
import { explainNode, findInsights, type Insight } from '@shared/explore/insights';
import { RECORD_ROWS, recordsQuery } from '@shared/explore/records';
import { loadScenario, scenarioFor, whatIfEffects, type Effect, type WhatIfEffects } from '@shared/explore/whatif';
import { formatValue } from '@shared/format';
import type { AggFn, Exploration, FieldRef, Lever, QueryResult, ValueRef, VizSpec } from '@shared/types';
import { Popover, MenuItem, MenuTitle } from '../components/Popover';
import { fieldKey, listFields } from '../fields';
import { GraphCanvas, type GraphStyle } from '../explore/GraphCanvas';
import { mix, withAlpha } from '@shared/color';
import { Timeline } from '../explore/Timeline';
import { fieldName, IDISH, makeLabels, makeRunner, measurePhrase, suggestExploration } from '../explore/data';
import { newId } from '../ids';
import { useStore } from '../store';
import { RecordsView } from './RecordsView';

const PALETTE = {
  light: ['#2f6fdf', '#e8833a', '#2b9a74', '#d64f6b', '#8a63d2', '#c9a227'],
  dark: ['#5b93f5', '#f39a55', '#4fc39f', '#ee7088', '#a98bf0', '#e0bb44']
};

const KIND_LABEL: Record<Insight['kind'], string> = {
  hiddenLink: 'Hidden link',
  avoidedPair: 'Avoided pair',
  mover: 'Mover',
  shiftingLink: 'Shifting link',
  outlier: 'Outlier',
  spike: 'Spike or dip',
  concentration: 'Concentration',
  structure: 'Structure'
};

/** Values pulled in around a node, per expansion. */
const EXPAND_LIMIT = 15;
const LEVER_STEPS = [-1, -0.5, -0.1, 0.1, 0.5, 1];

/** What the graph emphasises: an insight's, an effect's or a briefing sentence's nodes and links. */
interface Focus {
  id: string;
  nodes: string[];
  edges: string[];
  period?: number;
}

type Tab = 'briefing' | 'insights' | 'whatif';

const signedPct = (v: number): string => `${v >= 0 ? '+' : '−'}${Math.round(Math.abs(v) * 100)}%`;

/** Explore: records and their links, or patterns among values. */
export function ExploreView(): React.JSX.Element {
  const mode = useStore((s) => s.exploreMode);
  const setMode = useStore((s) => s.setExploreMode);
  return (
    <div className="explore-shell">
      <div className="segmented explore-modes" role="tablist" aria-label="Explore">
        <button role="tab" aria-selected={mode === 'records'} className={mode === 'records' ? 'active' : ''} onClick={() => setMode('records')}>
          Records
        </button>
        <button role="tab" aria-selected={mode === 'patterns'} className={mode === 'patterns' ? 'active' : ''} onClick={() => setMode('patterns')}>
          Patterns
        </button>
      </div>
      {mode === 'records' ? <RecordsView /> : <PatternsView />}
    </div>
  );
}

function PatternsView(): React.JSX.Element {
  const model = useStore((s) => s.project.model);
  const stored = useStore((s) => s.project.explorations);
  const explorations = useMemo(() => stored ?? [], [stored]);
  const id = useStore((s) => s.explorationId);
  const update = useStore((s) => s.update);
  const go = useStore((s) => s.go);
  const e = explorations.find((x) => x.id === id) ?? explorations[0];
  const [suggesting, setSuggesting] = useState(false);
  const [noSuggestion, setNoSuggestion] = useState(false);

  // First visit: suggest an exploration from the data, so there is something to see straight away.
  useEffect(() => {
    if (e || suggesting || noSuggestion || !model.tables.length) return;
    setSuggesting(true);
    void suggestExploration(model)
      .then((x) => {
        if (!x) return setNoSuggestion(true);
        update((p) => void (p.explorations = [...(p.explorations ?? []), x]));
        go('explore', x.id);
      })
      .finally(() => setSuggesting(false));
  }, [e, suggesting, noSuggestion, model, update, go]);

  if (!model.tables.length) return <div className="empty">Import some data first. Explore then maps how its values connect.</div>;
  if (!e)
    return <div className="empty">{suggesting ? 'Looking for fields to explore…' : 'Add a text field to your data to explore how its values connect.'}</div>;
  return <Explorer key={e.id} e={e} />;
}

function Explorer({ e }: { e: Exploration }): React.JSX.Element {
  const model = useStore((s) => s.project.model);
  const stored = useStore((s) => s.project.explorations);
  const explorations = useMemo(() => stored ?? [], [stored]);
  const theme = useStore((s) => s.theme);
  const dataVersion = useStore((s) => s.dataVersion);
  const update = useStore((s) => s.update);
  const go = useStore((s) => s.go);
  const toast = useStore((s) => s.toast);

  const edit = useCallback(
    (fn: (x: Exploration) => void) =>
      update((p) => {
        const x = p.explorations?.find((y) => y.id === e.id);
        if (x) fn(x);
      }),
    [update, e.id]
  );

  // Base: values and series (depends on the fields, measure and time, not on the window or styling).
  const baseKey = JSON.stringify([e.fields, e.measure, e.time ?? null, e.topN, model, dataVersion]);
  const expansionsKey = JSON.stringify(e.expansions ?? []);
  const [base, setBase] = useState<Base | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [win, setWin] = useState<TimeWindow | null>(null);
  const [graph, setGraph] = useState<GraphData | null>(null);
  const [loading, setLoading] = useState(false);
  const [timing, setTiming] = useState<{ base?: number; window?: number; loads?: number }>({});
  const runner = useMemo(() => makeRunner(model, dataVersion), [model, dataVersion]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    const t0 = performance.now();
    loadBase(e, runner)
      .then((b) => {
        if (!alive) return;
        setBase(b);
        setTiming((t) => ({ ...t, base: performance.now() - t0 }));
        const n = b.periods.length;
        // Start on the latest quarter of the range, compared with the quarter before, so change shows at once.
        setWin(n >= 8 ? { from: n - Math.ceil(n / 4), to: n - 1 } : n ? { from: 0, to: n - 1 } : null);
      })
      .catch((err: Error) => alive && (setError(err.message), setLoading(false)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseKey]);

  // Window: links for the window and the one before it, then the values pulled in around nodes.
  // Debounced while dragging.
  useEffect(() => {
    if (!base) return;
    let alive = true;
    const t = setTimeout(() => {
      const t0 = performance.now();
      setLoading(true);
      loadWindow(e, base, runner, win)
        .then((g) => loadExpansions(e, g, runner, base.level))
        .then((g) => {
          if (!alive) return;
          setGraph(g);
          setTiming((x) => ({ ...x, window: performance.now() - t0, loads: (x.loads ?? 0) + 1 }));
          setLoading(false);
        })
        .catch((err: Error) => alive && (setError(err.message), setLoading(false)));
    }, 60);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, win?.from, win?.to, expansionsKey]);

  // What-if: the same graph with the scenario's rows re-weighted, computed by the engine.
  const levers = useMemo(() => e.whatIf ?? [], [e.whatIf]);
  const scenario = useMemo(() => scenarioFor(e, model, levers), [e, model, levers]);
  const scenarioKey = scenario && !('error' in scenario) ? scenario.formula : null;
  const [sim, setSim] = useState<GraphData | null>(null);
  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  useEffect(() => {
    setSimError(null);
    if (!graph || !base || !scenario || 'error' in scenario) {
      setSim(null);
      setSimulating(false);
      return;
    }
    let alive = true;
    setSimulating(true);
    loadScenario(scenario, base, makeRunner(scenario.model, dataVersion), graph.window, graph)
      .then((s) => {
        if (!alive) return;
        setSim(s);
        setSimulating(false);
      })
      .catch((err: Error) => {
        if (!alive) return;
        setSim(null);
        setSimError(err.message);
        setSimulating(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, scenarioKey]);

  const display = sim ?? graph;
  const labels = useMemo(() => makeLabels(model, e, base?.level ?? null), [model, e, base?.level]);
  const core = useMemo(() => (graph ? coreGraph(graph) : null), [graph]);
  const insights = useMemo(() => (core ? findInsights(core, labels) : []), [core, labels]);
  const shown = useMemo(() => (display ? [...visibleEdges(coreGraph(display), e.links), ...display.edges.filter((x) => x.expansion)] : []), [display, e.links]);
  const [selected, setSelected] = useState<string | null>(null);
  const [active, setActive] = useState<Focus | null>(null);
  const [flyTo, setFlyTo] = useState<{ id: string; seq: number } | null>(null);
  const [tab, setTab] = useState<Tab>('briefing');
  const seq = useRef(0);
  const fly = (nodeId: string): void => setFlyTo({ id: nodeId, seq: ++seq.current });

  // A new what-if change opens the What-if tab; clearing the scenario leaves it.
  const leverCount = levers.length;
  const prevLevers = useRef(leverCount);
  useEffect(() => {
    if (leverCount > prevLevers.current) setTab('whatif');
    if (!leverCount) setTab((t) => (t === 'whatif' ? 'briefing' : t));
    prevLevers.current = leverCount;
  }, [leverCount]);

  // Highlighted links must be drawn even when the link filter would hide them.
  const drawn = useMemo(() => {
    if (!display || !active?.edges.length) return shown;
    const ids = new Set(shown.map((x) => x.id));
    return [...shown, ...display.edges.filter((x) => active.edges.includes(x.id) && !ids.has(x.id))];
  }, [display, shown, active]);

  const briefing = useMemo(() => {
    if (!core || !base) return null;
    return makeBriefing(core, insights, labels, briefingContext(core, base, labels, measurePhrase(model, e)));
  }, [core, base, insights, labels, model, e]);

  const effects = useMemo(() => (graph && sim && levers.length ? whatIfEffects(graph, sim, levers, labels) : null), [graph, sim, levers, labels]);

  const palette = PALETTE[theme === 'dark' ? 'dark' : 'light'];
  const byChange = e.colorBy === 'change' || !!sim;
  // Links drawn per value, for the hover card.
  const degree = useMemo(() => {
    const m = new Map<string, number>();
    for (const x of drawn) {
      m.set(x.a, (m.get(x.a) ?? 0) + 1);
      m.set(x.b, (m.get(x.b) ?? 0) + 1);
    }
    return m;
  }, [drawn]);
  const graphStyle: GraphStyle = useMemo(() => {
    const css = getComputedStyle(document.documentElement);
    const dark = theme === 'dark';
    const text = css.getPropertyValue('--text').trim() || '#1d2330';
    const background = css.getPropertyValue('--graph-bg').trim() || (dark ? '#161a22' : '#fbfcfe');
    const accent = css.getPropertyValue('--accent').trim() || '#2f6fdf';
    const up = dark ? '#4fc39f' : '#1f8a66';
    const down = dark ? '#ee7088' : '#c8415e';
    const delta = (n: GNode): number | null => (n.mPrev === undefined || n.mPrev <= 0 ? null : (n.m - n.mPrev) / n.mPrev);
    const change = (n: GNode): string => {
      const grey = dark ? '#79818f' : '#a0a6b0';
      if (n.mPrev === undefined) return grey;
      const d = n.mPrev > 0 ? (n.m - n.mPrev) / n.mPrev : n.m > 0 ? 1 : 0;
      return mix(grey, d >= 0 ? up : down, Math.min(1, Math.abs(d) / 0.6));
    };
    const fieldColor = (n: GNode): string => palette[n.field % palette.length];
    // Links that occur more than expected are blue, less are red, and their strength sets how much they show.
    const linkColor = (x: GEdge): string => {
      if (x.lift >= 1.25) return withAlpha(dark ? '#6ea2ff' : '#2f6fdf', Math.min(0.85, 0.5 + 0.15 * Math.log2(x.lift)));
      if (x.lift <= 0.8) return withAlpha(dark ? '#ee7088' : '#d64f6b', Math.min(0.8, 0.45 + 0.15 * Math.log2(1 / Math.max(0.01, x.lift))));
      return withAlpha(dark ? '#9aa6b8' : '#8a94a6', dark ? 0.3 : 0.34);
    };
    return {
      text,
      background,
      accent,
      up,
      down,
      nodeColor: (n) => (byChange ? change(n) : fieldColor(n)),
      label: (n) => labels.node(n),
      delta: (n) => {
        const d = byChange ? delta(n) : null;
        if (d === null || Math.abs(d) < 0.005) return null;
        return { text: `${d >= 0 ? '▲' : '▼'}${Math.abs(d * 100).toFixed(0)}%`, up: d >= 0 };
      },
      edgeColor: linkColor,
      tooltip: (n) => {
        const d = delta(n);
        const links = degree.get(n.id) ?? 0;
        return {
          title: labels.node(n),
          field: labels.field(n.field),
          color: fieldColor(n),
          amount: labels.amount(n.m),
          change:
            d === null || Math.abs(d) < 0.005
              ? undefined
              : { text: `${d >= 0 ? '▲' : '▼'} ${Math.abs(d * 100).toFixed(d * 100 < 10 && d * 100 > -10 ? 1 : 0)}%`, up: d >= 0 },
          note: `${links} link${links === 1 ? '' : 's'} shown · click for details`
        };
      }
    };
  }, [byChange, palette, labels, theme, degree]);

  const highlight = useMemo(() => (active ? { nodes: new Set(active.nodes), edges: new Set(active.edges) } : null), [active]);
  const byId = useMemo(() => new Map((graph?.nodes ?? []).map((n) => [n.id, n])), [graph]);
  const selectedNode = selected ? byId.get(selected) : undefined;

  const [search, setSearch] = useState('');
  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q || !graph) return [];
    return graph.nodes.filter((n) => labels.node(n).toLowerCase().includes(q)).slice(0, 8);
  }, [search, graph, labels]);

  const pickNode = (nid: string): void => {
    setSelected(nid);
    setActive(null);
    fly(nid);
  };
  const focus = (f: Focus): void => {
    setActive(active?.id === f.id ? null : f);
    setSelected(null);
    if (f.nodes[0]) fly(f.nodes[0]);
  };

  const setLever = (target: ValueRef, change: number | null): void =>
    edit((x) => {
      const rest = (x.whatIf ?? []).filter((l) => valueKey(l.target) !== valueKey(target));
      x.whatIf = change === null ? rest : [...rest, { target, change }];
      if (!x.whatIf.length) delete x.whatIf;
    });

  const expand = (from: ValueRef, field: FieldRef): void => {
    edit((x) => void (x.expansions = [...(x.expansions ?? []), { id: newId('xp'), from, field, limit: EXPAND_LIMIT }]));
  };
  // Removing an expansion also removes expansions from values that only it pulled in.
  const collapse = (expansionId: string): void => {
    if (!graph) return;
    const gone = new Set([expansionId]);
    const nodeIds = new Map(graph.nodes.map((n) => [valueKey(n.ref), n.id]));
    for (let changed = true; changed;) {
      changed = false;
      for (const x of e.expansions ?? []) {
        if (gone.has(x.id)) continue;
        const from = nodeIds.get(valueKey(x.from));
        // Its source stays only if something other than a removed expansion still draws it.
        const kept = from && (graph.nodes.find((n) => n.id === from)?.field ?? 0) < graph.core;
        const stillLinked = graph.edges.some((y) => y.b === from && y.expansion && !gone.has(y.expansion));
        if (!kept && !stillLinked) {
          gone.add(x.id);
          changed = true;
        }
      }
    }
    edit((x) => {
      x.expansions = (x.expansions ?? []).filter((y) => !gone.has(y.id));
      if (!x.expansions.length) delete x.expansions;
    });
  };

  const openWorksheet = (n: GNode): void => {
    const spec: VizSpec = {
      chartType: e.time ? 'line' : 'bar',
      columns: e.time
        ? [{ id: newId('i'), field: e.time, role: 'dimension', dateLevel: base?.level === 'day' || base?.level === 'week' ? 'week' : 'month' }]
        : [],
      rows: [{ id: newId('i'), field: e.measure.field, role: 'measure', agg: e.measure.agg }],
      tooltip: [],
      filters: [{ id: newId('f'), kind: 'values', field: n.ref.field, values: [n.value] }]
    };
    const w = { id: newId('w'), name: `${labels.node(n)} over time`, spec };
    update((p) => void p.worksheets.push(w));
    go('worksheet', w.id);
    toast('info', `Created the worksheet "${w.name}".`);
  };

  const fieldsShown = useMemo(() => allFields(e), [e]);

  return (
    <div className="view explore">
      <ExploreHeader e={e} explorations={explorations} edit={edit} search={search} setSearch={setSearch} />
      {levers.length > 0 && (
        <div className="whatif-bar" data-testid="whatif-bar">
          <b>What if</b>
          {levers.map((l) => (
            <span key={valueKey(l.target)} className="pill whatif-pill">
              <span className="pill-text">
                {labels.value(
                  fieldsShown.findIndex((f) => refKey(f) === refKey(l.target.field)),
                  l.target.value
                )}{' '}
                {signedPct(l.change)}
              </span>
              <button aria-label={`Remove the change to ${String(l.target.value)}`} onClick={() => setLever(l.target, null)}>
                ✕
              </button>
            </span>
          ))}
          <button className="small ghost" onClick={() => edit((x) => void delete x.whatIf)}>
            Clear
          </button>
          <span className="faint">
            {scenario && 'error' in scenario
              ? scenario.error
              : simError
                ? `The scenario could not be computed: ${simError}`
                : simulating
                  ? 'Working out the scenario…'
                  : 'Sizes and colours show the scenario against actual.'}
          </span>
        </div>
      )}
      {matches.length > 0 && (
        <div className="explore-matches" data-testid="search-results">
          {matches.map((n) => (
            <button
              key={n.id}
              className="small"
              onClick={() => {
                pickNode(n.id);
                setSearch('');
              }}
            >
              <span className="swatch" style={{ background: palette[n.field % palette.length] }} />
              {labels.node(n)} <span className="faint">{labels.field(n.field)}</span>
            </button>
          ))}
        </div>
      )}
      <div className="explore-body">
        <div className="explore-main">
          {error && <div className="banner error">{error}</div>}
          {display && (
            <GraphCanvas
              data={display}
              edges={drawn}
              style={graphStyle}
              selected={selected}
              highlight={highlight}
              flyTo={flyTo}
              onSelect={(nid) => {
                setSelected(nid);
                setActive(null);
              }}
            />
          )}
          {!display && !error && <div className="empty">Mapping how your values connect…</div>}
          {display && (
            <div className="explore-legend" data-testid="explore-legend">
              <div className="legend-fields">
                {fieldsShown.map((f, i) => (
                  <span key={fieldKey(f) + i} className="legend-chip">
                    <span
                      className="swatch"
                      style={{ background: byChange ? 'transparent' : palette[i % palette.length], borderColor: palette[i % palette.length] }}
                    />
                    {fieldName(model, f)}
                    {i >= e.fields.length && <span className="faint"> · pulled in</span>}
                  </span>
                ))}
              </div>
              <div className="legend-key faint">
                <span>
                  <span className="legend-size" aria-hidden>
                    <i />
                    <i />
                  </span>
                  {e.measure.agg.toLowerCase()} of {fieldName(model, e.measure.field)}
                </span>
                <span>
                  <span className="legend-line more" aria-hidden />
                  together more than expected
                </span>
                <span>
                  <span className="legend-line less" aria-hidden />
                  less
                </span>
                {byChange && (
                  <span>
                    <span className="legend-grad" aria-hidden />
                    {sim ? 'scenario vs actual' : 'change vs before'}
                  </span>
                )}
              </div>
            </div>
          )}
          <div className={`explore-status${loading ? ' busy' : ''}`} data-testid="explore-status" data-loads={timing.loads ?? 0}>
            {loading ? 'Updating…' : display ? `${display.nodes.length} values · ${drawn.length} of ${display.edges.length} links` : ''}
            {timing.window !== undefined && !loading ? ` · ${Math.round(timing.window)} ms` : ''}
          </div>
        </div>
        <aside className="explore-side">
          {selectedNode && graph ? (
            <NodePanel
              key={selectedNode.id}
              n={selectedNode}
              g={graph}
              sim={sim?.nodes.find((x) => x.id === selectedNode.id) ?? null}
              labels={labels}
              e={e}
              base={base}
              lever={levers.find((l) => valueKey(l.target) === valueKey(selectedNode.ref)) ?? null}
              onClose={() => setSelected(null)}
              onPick={pickNode}
              onWorksheet={() => openWorksheet(selectedNode)}
              onLever={(change) => setLever(selectedNode.ref, change)}
              onExpand={(field) => expand(selectedNode.ref, field)}
              onCollapse={collapse}
            />
          ) : (
            <>
              <div className="segmented side-tabs" role="tablist" aria-label="Side panel">
                {(['briefing', 'insights', ...(levers.length ? ['whatif' as const] : [])] as Tab[]).map((t) => (
                  <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)} data-testid={`tab-${t}`}>
                    {t === 'briefing' ? 'Briefing' : t === 'insights' ? `Insights (${insights.length})` : 'What-if'}
                  </button>
                ))}
              </div>
              {tab === 'briefing' && (
                <BriefingPanel
                  briefing={briefing}
                  onPick={(item) => {
                    const i = item.insight ? insights.find((x) => x.id === item.insight) : undefined;
                    if (i) focus(i);
                    else if (item.nodes[0]) pickNode(item.nodes[0]);
                  }}
                  onCopied={() => toast('info', 'Copied the briefing.')}
                />
              )}
              {tab === 'insights' && <InsightList insights={insights} active={active} onPick={focus} />}
              {tab === 'whatif' && (
                <WhatIfPanel
                  effects={effects}
                  error={scenario && 'error' in scenario ? scenario.error : simError}
                  busy={simulating}
                  measure={measurePhrase(model, e)}
                  amount={labels.amount}
                  active={active}
                  onPick={focus}
                />
              )}
            </>
          )}
        </aside>
      </div>
      {base && base.periods.length > 1 && win && (
        <Timeline
          periods={base.periods}
          values={base.overall}
          window={win}
          prev={graph?.prevWindow ?? null}
          mark={active?.period ?? null}
          unit={base.level ?? 'period'}
          label={(p) => labels.period(p).replace(/^the week of /, '')}
          onChange={setWin}
        />
      )}
    </div>
  );
}

/** Sentence parts that say which window the briefing is about and what it is compared with. */
function briefingContext(
  g: GraphData,
  base: Base,
  labels: ReturnType<typeof makeLabels>,
  measure: string
): { measure: string; window: string; previous: string } {
  if (!g.window || !base.level) return { measure, window: '', previous: '' };
  const { from, to } = g.window;
  const at = (i: number): string => labels.period(g.periods[i]);
  const window = from === 0 && to === g.periods.length - 1 ? 'over all time' : from === to ? `in ${at(from)}` : `from ${at(from)} to ${at(to)}`;
  const len = to - from + 1;
  return { measure, window, previous: g.prevWindow ? `the ${len === 1 ? base.level : `${len} ${base.level}s`} before` : '' };
}

/** Copies text, falling back to a selection copy when the clipboard API is refused (no focus, policy). */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

function BriefingPanel({ briefing, onPick, onCopied }: { briefing: Briefing | null; onPick(item: BriefItem): void; onCopied(): void }): React.JSX.Element {
  if (!briefing) return <p className="muted">Writing the briefing…</p>;
  return (
    <div className="col briefing" style={{ gap: 8 }} data-testid="briefing">
      <div className="row">
        <span className="grow faint">
          {briefing.sections.length} part{briefing.sections.length === 1 ? '' : 's'}, from the graph
        </span>
        <button
          className="small"
          data-testid="copy-briefing"
          title="Copy the briefing as text, to paste into an email or a document"
          onClick={() => void copyText(briefingText(briefing)).then((ok) => ok && onCopied())}
        >
          Copy
        </button>
      </div>
      <p className="briefing-headline" data-testid="briefing-headline">
        {briefing.headline}
      </p>
      {briefing.sections.map((s) => (
        <div key={s.title} className="col" style={{ gap: 4 }}>
          <span className="faint">{s.title}</span>
          {s.items.map((item, k) => (
            <button key={k} className="briefing-item" disabled={!item.nodes.length && !item.insight} onClick={() => onPick(item)} data-testid="briefing-item">
              {item.text}
            </button>
          ))}
        </div>
      ))}
      <p className="faint" style={{ margin: 0 }}>
        Written from the graph on this computer, with no AI service. Click a sentence to see it in the graph.
      </p>
    </div>
  );
}

function InsightList({ insights, active, onPick }: { insights: Insight[]; active: Focus | null; onPick(i: Insight): void }): React.JSX.Element {
  return (
    <div className="col" style={{ gap: 6 }} data-testid="insights">
      <p className="faint" style={{ margin: 0 }}>
        Ranked by how far each finding is from what you would expect, and how much of the total it involves. Click one to see it in the graph.
      </p>
      {insights.length === 0 && <p className="muted">Nothing stands out in this window. Try a longer window or more values.</p>}
      {insights.map((i) => (
        <button key={i.id} className={`insight${active?.id === i.id ? ' active' : ''}`} onClick={() => onPick(i)} data-testid="insight" data-kind={i.kind}>
          <span className={`insight-kind k-${i.kind}`}>{KIND_LABEL[i.kind]}</span>
          <span className="insight-title">{i.title}</span>
          <span className="insight-detail">{i.detail}</span>
        </button>
      ))}
    </div>
  );
}

function WhatIfPanel({
  effects,
  error,
  busy,
  measure,
  amount,
  active,
  onPick
}: {
  effects: WhatIfEffects | null;
  error: string | null;
  busy: boolean;
  measure: string;
  amount(v: number): string;
  active: Focus | null;
  onPick(f: Effect): void;
}): React.JSX.Element {
  const item = (x: Effect, kind: string): React.JSX.Element => (
    <button key={x.id} className={`insight${active?.id === x.id ? ' active' : ''}`} onClick={() => onPick(x)} data-testid="whatif-effect">
      <span className="insight-kind k-mover">{kind}</span>
      <span className="insight-title">{x.title}</span>
      <span className="insight-detail">{x.detail}</span>
    </button>
  );
  return (
    <div className="col" style={{ gap: 6 }} data-testid="whatif-effects">
      {error && <div className="banner warning">{error}</div>}
      {busy && !effects && <p className="muted">Working out the scenario…</p>}
      {effects && (
        <>
          <p className="briefing-headline" data-testid="whatif-total">
            {measure} would be {amount(effects.total.scenario)} instead of {amount(effects.total.actual)}
            {effects.total.actual > 0 ? ` (${signedPct(effects.total.scenario / effects.total.actual - 1)})` : ''}.
          </p>
          {effects.levers.map((x) => item(x, 'Changed'))}
          {effects.effects.length > 0 && <span className="faint">What follows</span>}
          {effects.effects.map((x) => item(x, 'Effect'))}
          {effects.effects.length === 0 && <p className="muted">No other value shown shares rows with the changed values.</p>}
          {effects.links.length > 0 && <span className="faint">Links that shift</span>}
          {effects.links.map((x) => item(x, 'Link'))}
        </>
      )}
      <p className="faint" style={{ margin: 0 }}>
        Each change scales every row of that value. Everything else follows from the rows themselves, computed exactly by the engine, not estimated.
      </p>
    </div>
  );
}

function Sparkline({ series, window: w, prev }: { series: number[]; window: TimeWindow | null; prev: TimeWindow | null }): React.JSX.Element | null {
  if (series.length < 2) return null;
  const max = Math.max(1e-9, ...series);
  const pts = series.map((v, i) => `${(i / (series.length - 1)) * 100},${30 - (v / max) * 28}`).join(' ');
  const x = (i: number): number => (i / (series.length - 1)) * 100;
  return (
    <svg className="sparkline" viewBox="0 0 100 30" preserveAspectRatio="none" aria-label="Over time">
      {prev && <rect x={x(prev.from)} y={0} width={Math.max(0.5, x(prev.to) - x(prev.from))} height={30} className="timeline-prev" />}
      {w && <rect x={x(w.from)} y={0} width={Math.max(0.5, x(w.to) - x(w.from))} height={30} className="timeline-window" />}
      <polyline points={pts} fill="none" stroke="var(--accent)" strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function NodePanel({
  n,
  g,
  sim,
  labels,
  e,
  base,
  lever,
  onClose,
  onPick,
  onWorksheet,
  onLever,
  onExpand,
  onCollapse
}: {
  n: GNode;
  g: GraphData;
  sim: GNode | null;
  labels: ReturnType<typeof makeLabels>;
  e: Exploration;
  base: Base | null;
  lever: Lever | null;
  onClose(): void;
  onPick(id: string): void;
  onWorksheet(): void;
  onLever(change: number | null): void;
  onExpand(field: FieldRef): void;
  onCollapse(expansionId: string): void;
}): React.JSX.Element {
  const model = useStore((s) => s.project.model);
  const groups = useMemo(() => explainNode(coreGraph(g), n.id), [g, n.id]);
  const share = g.total > 0 ? n.m / g.total : 0;
  const change = n.mPrev !== undefined && n.mPrev > 0 ? (n.m - n.mPrev) / n.mPrev : null;
  const pct = (v: number): string => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`;
  const byId = new Map(g.nodes.map((x) => [x.id, x]));
  // For a value pulled in around others: where it came from, and how much of it goes with each.
  const sources = g.edges.filter((x) => x.expansion && x.b === n.id).map((x) => ({ edge: x, node: byId.get(x.a) as GNode }));
  const own = (e.expansions ?? []).filter((x) => valueKey(x.from) === valueKey(n.ref));
  const isCore = n.field < g.core;
  return (
    <div className="col" style={{ gap: 10 }} data-testid="node-panel">
      <div className="row">
        <button className="small ghost" onClick={onClose}>
          ← Back
        </button>
        <span className="grow" />
        <button className="small" onClick={onWorksheet} title="Create a worksheet with this value's trend">
          Open in worksheet
        </button>
      </div>
      <div>
        <div className="faint">{labels.field(n.field)}</div>
        <h2 style={{ margin: '2px 0', wordBreak: 'break-word' }} data-testid="node-title">
          {labels.node(n)}
        </h2>
      </div>
      <dl className="stat-grid">
        <dt>{`${e.measure.agg.toLowerCase()} of ${fieldName(model, e.measure.field)}`}</dt>
        <dd data-testid="node-amount">{labels.amount(n.m)}</dd>
        <dt>Share of total</dt>
        <dd>{pct(share)}</dd>
        {change !== null && (
          <>
            <dt>Change</dt>
            <dd style={{ color: change >= 0 ? 'var(--dim)' : 'var(--danger)' }}>
              {change >= 0 ? '▲' : '▼'} {pct(Math.abs(change))} ({labels.amount(n.mPrev ?? 0)} before)
            </dd>
          </>
        )}
        {sim && Math.abs(sim.m - n.m) > 1e-9 && (
          <>
            <dt>In the scenario</dt>
            <dd data-testid="node-scenario">
              {labels.amount(sim.m)} ({n.m > 0 ? signedPct(sim.m / n.m - 1) : 'new'})
            </dd>
          </>
        )}
      </dl>
      <Sparkline series={n.series} window={g.window} prev={g.prevWindow} />

      {sources.length > 0 && (
        <div className="col" style={{ gap: 3 }} data-testid="node-sources">
          <h3>Pulled in around</h3>
          {sources.map(({ edge, node }) => (
            <button
              key={edge.id}
              className="driver"
              onClick={() => onPick(node.id)}
              title={`${labels.amount(edge.m)} of ${labels.node(n)} goes with ${labels.node(node)}`}
            >
              <span className="grow">{labels.node(node)}</span>
              <span className="faint">
                {labels.amount(edge.m)} · {pct(n.m > 0 ? edge.m / n.m : 0)} of it
              </span>
            </button>
          ))}
        </div>
      )}

      <ExpandSection n={n} e={e} own={own} labels={labels} onExpand={onExpand} onCollapse={onCollapse} />

      <div className="col" style={{ gap: 6 }} data-testid="node-whatif">
        <h3>What if {labels.node(n)} changed?</h3>
        <div className="row wrap" style={{ gap: 4 }}>
          {LEVER_STEPS.map((c) => (
            <button key={c} className={`small${lever?.change === c ? ' primary' : ''}`} onClick={() => onLever(lever?.change === c ? null : c)}>
              {c === -1 ? 'Remove' : signedPct(c)}
            </button>
          ))}
          <LeverInput value={lever?.change ?? null} onApply={onLever} />
        </div>
        <p className="faint" style={{ margin: 0 }}>
          Scales every row of {labels.node(n)}. The graph then shows what follows for everything else.
        </p>
      </div>

      {isCore && (
        <div className="col" style={{ gap: 6 }} data-testid="drivers">
          <h3>What makes it different</h3>
          {groups.every((x) => !x.over.length && !x.under.length) && <p className="muted">It goes with other values about as much as everything else does.</p>}
          {groups.map((grp) => {
            const ds = [...grp.over, ...grp.under];
            if (!ds.length) return null;
            // Bars are scaled within the group, so small shares are still readable.
            const top = Math.max(1e-9, ...ds.flatMap((d) => [d.within, d.overall]));
            return (
              <div key={grp.field} className="col" style={{ gap: 3 }}>
                <span className="faint">{labels.field(grp.field)}</span>
                {ds.map((d) => (
                  <button
                    key={d.node.id}
                    className={`driver${d.lift < 1 ? ' under' : ''}`}
                    onClick={() => onPick(d.node.id)}
                    title={`${pct(d.within)} of ${labels.node(n)}, against ${pct(d.overall)} of everything`}
                  >
                    <span className="grow">{labels.node(d.node)}</span>
                    <span className="driver-bar">
                      <span className="all" style={{ width: `${(d.overall / top) * 100}%` }} />
                      <span className="this" style={{ width: `${(d.within / top) * 100}%` }} />
                    </span>
                    {/* Nearly all of it in one value is belonging (a city in its region), not a surprise. */}
                    <b>{d.within >= 0.95 ? 'belongs to' : `${d.lift.toFixed(1)}×`}</b>
                  </button>
                ))}
              </div>
            );
          })}
          <p className="faint" style={{ margin: 0 }}>
            Bars: this value (dark) against everything (light). The number is how many times more often they go together than expected.
          </p>
        </div>
      )}

      <Records e={e} n={n} g={g} base={base} />
    </div>
  );
}

function LeverInput({ value, onApply }: { value: number | null; onApply(change: number | null): void }): React.JSX.Element {
  const [text, setText] = useState(value === null ? '' : String(Math.round(value * 100)));
  const apply = (): void => {
    const v = Number(text.replace('%', '').trim());
    if (text.trim() === '' || !Number.isFinite(v)) return onApply(null);
    onApply(Math.max(-1, Math.min(100, v / 100)));
  };
  return (
    <span className="row" style={{ gap: 4 }}>
      <input
        aria-label="Change by percent"
        className="lever-input"
        placeholder="%"
        value={text}
        onChange={(ev) => setText(ev.target.value)}
        onKeyDown={(ev) => ev.key === 'Enter' && apply()}
      />
      <button className="small" onClick={apply}>
        Apply
      </button>
    </span>
  );
}

function ExpandSection({
  n,
  e,
  own,
  labels,
  onExpand,
  onCollapse
}: {
  n: GNode;
  e: Exploration;
  own: NonNullable<Exploration['expansions']>;
  labels: ReturnType<typeof makeLabels>;
  onExpand(field: FieldRef): void;
  onCollapse(id: string): void;
}): React.JSX.Element {
  const model = useStore((s) => s.project.model);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  // Any field that groups or identifies rows, other than the exploration's own and those already pulled in here.
  const taken = new Set([...e.fields, n.ref.field, ...own.map((x) => x.field)].map(refKey));
  const options = useMemo(
    () =>
      listFields(model).filter(
        (f) =>
          !f.error &&
          f.dataType !== 'date' &&
          f.dataType !== 'datetime' &&
          (f.role === 'dimension' || (f.dataType === 'integer' && IDISH.test(f.name))) &&
          f.calcKind !== 'measure'
      ),
    [model]
  );
  const label = (f: { tableName?: string; name: string }): string => (model.tables.length > 1 && f.tableName ? `${f.tableName}.${f.name}` : f.name);
  const free = options.filter((f) => !taken.has(refKey(f.ref)));
  return (
    <div className="col" style={{ gap: 6 }} data-testid="node-expand">
      <div className="row">
        <h3 className="grow">Search around</h3>
        <button className="small" onClick={(ev) => setAnchor(ev.currentTarget)} disabled={!free.length} data-testid="expand-node">
          Expand ▸
        </button>
      </div>
      {own.length === 0 && (
        <p className="faint" style={{ margin: 0 }}>
          Pull in the {EXPAND_LIMIT} largest values of another field among {labels.node(n)}&apos;s rows, such as its customers or orders.
        </p>
      )}
      {own.map((x) => (
        <span key={x.id} className="row" data-testid="expansion">
          <span className="grow">
            {fieldName(model, x.field)} <span className="faint">(top {x.limit})</span>
          </span>
          <button className="small ghost" aria-label={`Remove ${fieldName(model, x.field)}`} onClick={() => onCollapse(x.id)}>
            ✕
          </button>
        </span>
      ))}
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)}>
          <MenuTitle>Pull in values of</MenuTitle>
          {free.map((f) => (
            <MenuItem
              key={f.key}
              onClick={() => {
                onExpand(f.ref);
                setAnchor(null);
              }}
            >
              {label(f)}
            </MenuItem>
          ))}
        </Popover>
      )}
    </div>
  );
}

/** The rows behind a value, on request: like opening an object to see its records. */
function Records({ e, n, g, base }: { e: Exploration; n: GNode; g: GraphData; base: Base | null }): React.JSX.Element {
  const model = useStore((s) => s.project.model);
  const [state, setState] = useState<{ result?: QueryResult; error?: string; busy?: boolean }>({});
  const load = (): void => {
    const range = g.window && base?.level ? { level: base.level, min: g.periods[g.window.from], max: g.periods[g.window.to] } : undefined;
    const spec = recordsQuery(e, n.ref, model, range);
    if (!spec) return setState({ error: 'This value has no table to list rows from.' });
    setState({ busy: true });
    window.ontology
      .query({ requestId: newId('xr'), model, spec, maxRows: RECORD_ROWS })
      .then((result) => setState({ result }))
      .catch((err: Error) => setState({ error: err.message }));
  };
  const r = state.result;
  return (
    <div className="col" style={{ gap: 6 }} data-testid="records">
      <div className="row">
        <h3 className="grow">Rows</h3>
        {!r && (
          <button className="small" onClick={load} disabled={state.busy} data-testid="show-records">
            {state.busy ? 'Loading…' : 'Show rows'}
          </button>
        )}
      </div>
      {state.error && <div className="banner error">{state.error}</div>}
      {r && (
        <>
          <div className="records-wrap">
            <table className="records-table" data-testid="records-table">
              <thead>
                <tr>
                  {r.columns.map((c) => (
                    <th key={c.key}>{c.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {r.rows.map((row, i) => (
                  <tr key={i}>
                    {row.map((v, j) => (
                      <td key={j} className={r.columns[j].role === 'measure' ? 'num' : ''}>
                        {formatValue(v, r.columns[j].type, undefined, r.columns[j].dateLevel)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="faint" style={{ margin: 0 }}>
            {r.truncated ? `The ${r.rows.length} largest rows` : `${r.rows.length} row${r.rows.length === 1 ? '' : 's'}`}
            {g.window ? ' in this window' : ''}, largest first. Rows that match in every column shown are combined.
          </p>
        </>
      )}
    </div>
  );
}

function ExploreHeader({
  e,
  explorations,
  edit,
  search,
  setSearch
}: {
  e: Exploration;
  explorations: Exploration[];
  edit(fn: (x: Exploration) => void): void;
  search: string;
  setSearch(s: string): void;
}): React.JSX.Element {
  const model = useStore((s) => s.project.model);
  const update = useStore((s) => s.update);
  const go = useStore((s) => s.go);
  const fields = useMemo(() => listFields(model).filter((f) => !f.error), [model]);
  const dims = fields.filter((f) => f.role === 'dimension' && f.dataType !== 'date' && f.dataType !== 'datetime');
  const measures = fields.filter((f) => f.role === 'measure' && (f.dataType === 'integer' || f.dataType === 'number' || f.calcKind === 'measure'));
  const dates = fields.filter((f) => f.dataType === 'date' || f.dataType === 'datetime');
  const [adding, setAdding] = useState<HTMLElement | null>(null);
  const used = new Set(e.fields.map(fieldKey));
  const measureKey = `${e.measure.agg}|${fieldKey(e.measure.field)}`;
  const label = (f: { tableName?: string; name: string }): string => (model.tables.length > 1 && f.tableName ? `${f.tableName}.${f.name}` : f.name);
  // Sums of numeric fields, a row count, and the current choice if it is neither.
  const countKey = `COUNT|${fieldKey(e.fields[0])}`;
  const measureOptions = [
    ...measures.map((m) => ({ value: `SUM|${m.key}`, label: `Sum of ${label(m)}` })),
    { value: measureKey.startsWith('COUNT|') ? measureKey : countKey, label: 'Number of rows' }
  ];
  if (!measureOptions.some((o) => o.value === measureKey))
    measureOptions.push({ value: measureKey, label: `${e.measure.agg.toLowerCase()} of ${fieldName(model, e.measure.field)}` });

  return (
    <div className="view-header explore-header">
      <select
        aria-label="Exploration"
        value={e.id}
        onChange={(ev) => {
          if (ev.target.value === '__new') {
            const x: Exploration = { ...structuredClone(e), id: newId('x'), name: `Exploration ${explorations.length + 1}` };
            update((p) => void (p.explorations = [...(p.explorations ?? []), x]));
            go('explore', x.id);
          } else go('explore', ev.target.value);
        }}
      >
        {explorations.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
        <option value="__new">+ New exploration (copy)</option>
      </select>
      <span className="muted">Values of</span>
      <span className="row explore-fields" data-testid="explore-fields">
        {e.fields.map((f, i) => (
          <span key={fieldKey(f)} className="pill dimension">
            <span className="pill-text">{fieldName(model, f)}</span>
            {e.fields.length > 1 && (
              <button aria-label={`Remove ${fieldName(model, f)}`} onClick={() => edit((x) => void x.fields.splice(i, 1))}>
                ✕
              </button>
            )}
          </span>
        ))}
        {e.fields.length < MAX_FIELDS && (
          <button className="small" onClick={(ev) => setAdding(ev.currentTarget)} data-testid="add-explore-field">
            + Field
          </button>
        )}
      </span>
      <label className="row">
        <span className="muted">size by</span>
        <select
          aria-label="Size by"
          value={measureKey}
          onChange={(ev) => {
            const [agg, key] = ev.target.value.split(/\|(.*)/s);
            const f = fields.find((x) => x.key === key);
            if (f) edit((x) => void (x.measure = { field: f.ref, agg: agg as AggFn }));
          }}
        >
          {measureOptions.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <label className="row">
        <span className="muted">over</span>
        <select
          aria-label="Timeline field"
          value={e.time ? fieldKey(e.time) : ''}
          onChange={(ev) => {
            const f = dates.find((x) => x.key === ev.target.value);
            edit((x) => {
              if (f) x.time = f.ref;
              else delete x.time;
            });
          }}
        >
          <option value="">No timeline</option>
          {dates.map((d) => (
            <option key={d.key} value={d.key}>
              {label(d)}
            </option>
          ))}
        </select>
      </label>
      <label className="row">
        <span className="muted">top</span>
        <select aria-label="Values per field" value={e.topN} onChange={(ev) => edit((x) => void (x.topN = Number(ev.target.value)))}>
          {[10, 20, 30, 50, 100].map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <span className="segmented" role="group" aria-label="Links to show">
        {(['surprising', 'both', 'strongest'] as const).map((m) => (
          <button key={m} className={e.links === m ? 'active' : ''} onClick={() => edit((x) => void (x.links = m))}>
            {m === 'surprising' ? 'Surprising' : m === 'strongest' ? 'Strongest' : 'Both'}
          </button>
        ))}
      </span>
      <span className="segmented" role="group" aria-label="Colour nodes by">
        {(['field', 'change'] as const).map((m) => (
          <button key={m} className={e.colorBy === m ? 'active' : ''} onClick={() => edit((x) => void (x.colorBy = m))} disabled={m === 'change' && !e.time}>
            {m === 'field' ? 'Colour: field' : 'Colour: change'}
          </button>
        ))}
      </span>
      <span className="grow" />
      <input className="explore-search" aria-label="Find a value" placeholder="Find a value…" value={search} onChange={(ev) => setSearch(ev.target.value)} />
      {adding && (
        <Popover anchor={adding} onClose={() => setAdding(null)}>
          <MenuTitle>Add a field</MenuTitle>
          {dims
            .filter((d) => !used.has(d.key))
            .map((d) => (
              <MenuItem
                key={d.key}
                onClick={() => {
                  edit((x) => void x.fields.push(d.ref as FieldRef));
                  setAdding(null);
                }}
              >
                {label(d)}
              </MenuItem>
            ))}
        </Popover>
      )}
    </div>
  );
}
