// The records graph: each node a record (or a value records share), each link a relationship between
// two of them. Diving adds records around the one clicked while the rest stay where they are, so the
// picture grows instead of reshuffling. Selecting a record or a link fades everything not touching it.
import EdgeCurveProgram from '@sigma/edge-curve';
import Graph from 'graphology';
import forceAtlas2 from 'graphology-layout-forceatlas2';
import { useEffect, useRef, useState } from 'react';
import Sigma from 'sigma';
import { flatten, mix, withAlpha } from '@shared/color';
import { drawHover, drawLabel, ease, FONT, GraphTools, NodeProgram, separate, type EdgeAttrs, type NodeAttrs } from './GraphCanvas';

export interface RNodeView {
  id: string;
  label: string;
  color: string;
  /** Radius in layout units. */
  size: number;
}

export interface REdgeView {
  id: string;
  a: string;
  b: string;
  color: string;
  size: number;
}

export interface RecordTip {
  title: string;
  kind: string;
  color: string;
  lines: string[];
}

export interface RecordCanvasProps {
  nodes: RNodeView[];
  edges: REdgeView[];
  background: string;
  text: string;
  accent: string;
  selected: string | null;
  selectedEdge: string | null;
  flyTo: { id: string; seq: number } | null;
  tip(id: string): RecordTip | null;
  onSelect(id: string | null): void;
  onSelectEdge(id: string): void;
  /** Double-click: dive two levels. */
  onDive(id: string): void;
  /** Records are arriving a few at a time (auto-explore): every record keeps moving, not only new ones. */
  growing?: boolean;
  /** The records and links the filters match; everything else is dimmed. Null when nothing is filtered. */
  highlight?: { nodes: Set<string>; edges: Set<string> } | null;
}

/** How far records and links the filters leave out fade towards the background. */
const FILTER_DIM = 0.9;

type Attrs = NodeAttrs & { fixed?: boolean };
const FADE_MS = 170;

export function RecordCanvas(props: RecordCanvasProps): React.JSX.Element {
  const { nodes, edges, selected, selectedEdge, flyTo, growing } = props;
  const growingRef = useRef(growing);
  growingRef.current = growing;
  const container = useRef<HTMLDivElement>(null);
  const graph = useRef(new Graph<Attrs, EdgeAttrs>({ type: 'undirected', multi: false }));
  const sigma = useRef<Sigma<Attrs, EdgeAttrs> | null>(null);
  const hovered = useRef<string | null>(null);
  const state = useRef(props);
  state.current = props;
  const layoutRun = useRef(0);
  /** Where records hidden by a filter were, so they come back to the same place. */
  const parked = useRef(new Map<string, { x: number; y: number }>());
  const dim = useRef<{ near: Set<string> | null; nearEdges: Set<string> | null; t: number; target: number; frame: number }>({
    near: null,
    nearEdges: null,
    t: 0,
    target: 0,
    frame: 0
  });
  const [failed, setFailed] = useState<string | null>(null);
  const [counts, setCounts] = useState({ nodes: 0, edges: 0, settled: false });
  const [tip, setTip] = useState<{ id: string; x: number; y: number; r: number; w: number } | null>(null);

  const refocus = useRef((): void => undefined);
  refocus.current = () => {
    const g = graph.current;
    const { selected: sel, selectedEdge: se } = state.current;
    const dm = dim.current;
    const focus = hovered.current && g.hasNode(hovered.current) ? hovered.current : null;
    if (focus) {
      dm.near = new Set([focus, ...g.neighbors(focus)]);
      dm.nearEdges = new Set(g.edges(focus));
      dm.target = 1;
    } else if (se && g.hasEdge(se)) {
      dm.near = new Set(g.extremities(se));
      dm.nearEdges = new Set([se]);
      dm.target = 1;
    } else if (sel && g.hasNode(sel)) {
      dm.near = new Set([sel, ...g.neighbors(sel)]);
      dm.nearEdges = new Set(g.edges(sel));
      dm.target = 1;
    } else dm.target = 0;
    if (dm.frame) return;
    let last = performance.now();
    const tick = (now: number): void => {
      const step = (now - last) / FADE_MS;
      last = now;
      dm.t = dm.target > dm.t ? Math.min(dm.target, dm.t + step) : Math.max(dm.target, dm.t - step);
      if (dm.t === 0 && dm.target === 0) {
        dm.near = null;
        dm.nearEdges = null;
      }
      sigma.current?.refresh({ skipIndexation: true });
      dm.frame = dm.t === dm.target ? 0 : requestAnimationFrame(tick);
    };
    dm.frame = requestAnimationFrame(tick);
  };

  useEffect(() => {
    if (!container.current) return;
    let s: Sigma<Attrs, EdgeAttrs>;
    try {
      s = new Sigma<Attrs, EdgeAttrs>(graph.current, container.current, {
        renderEdgeLabels: false,
        enableEdgeEvents: true,
        nodeProgramClasses: { bordered: NodeProgram as never },
        defaultNodeType: 'bordered',
        edgeProgramClasses: { curved: EdgeCurveProgram },
        defaultEdgeType: 'curved',
        defaultDrawNodeLabel: drawLabel as never,
        defaultDrawNodeHover: drawHover as never,
        labelRenderedSizeThreshold: 6,
        labelDensity: 1,
        labelGridCellSize: 80,
        labelFont: FONT,
        labelSize: 12,
        zIndex: true,
        stagePadding: 70,
        minCameraRatio: 0.03,
        maxCameraRatio: 6,
        nodeReducer: (node, d) => {
          const st = state.current;
          const dm = dim.current;
          const res: Record<string, unknown> = { ...d, labelColor: st.text, halo: st.background, ringColor: st.background, ringSize: 0.16 };
          // Dimmed when the filters leave it out, or when something else has the focus; whichever is stronger.
          const hl = st.highlight;
          const lit = node === st.selected || node === hovered.current;
          let fade = hl && !hl.nodes.has(node) && !lit ? FILTER_DIM : 0;
          if (dm.near && dm.t > 0) {
            if (dm.near.has(node) && !fade) Object.assign(res, { forceLabel: true, zIndex: 2 });
            else if (!dm.near.has(node)) fade = Math.max(fade, 0.94 * ease(dm.t));
          } else if (hl && !fade && hl.nodes.size <= 40) Object.assign(res, { forceLabel: true, zIndex: 2 });
          if (fade) Object.assign(res, { color: mix(d.color, st.background, fade), zIndex: 0, label: fade > 0.5 ? '' : d.label });
          if (node === st.selected) Object.assign(res, { highlighted: true, forceLabel: true, ring: st.text, ringColor: st.text, ringSize: 0.2, zIndex: 3 });
          return res as unknown as Attrs;
        },
        edgeReducer: (edge, d) => {
          const st = state.current;
          const dm = dim.current;
          const solid = flatten(d.color, st.background);
          const out = !!st.highlight && !st.highlight.edges.has(edge);
          if (!dm.near || dm.t === 0) return out ? { ...d, zIndex: 0, color: mix(solid, st.background, 0.94) } : { ...d, color: solid };
          const k = ease(dm.t);
          if (dm.nearEdges?.has(edge) && !(out && edge !== st.selectedEdge)) {
            const chosen = edge === st.selectedEdge;
            return {
              ...d,
              zIndex: 2,
              size: d.size + (chosen ? 2 : 0.8) * k,
              color: chosen ? mix(solid, st.accent, k) : mix(solid, withAlpha(d.color, 1), 0.6 * k)
            };
          }
          return { ...d, zIndex: 0, color: mix(solid, st.background, Math.max(out ? 0.94 : 0, 0.97 * k)) };
        }
      });
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
      return;
    }
    sigma.current = s;
    const place = (): void => {
      const id = hovered.current;
      const p = id ? s.getNodeDisplayData(id) : undefined;
      if (!id || !p) return setTip(null);
      const v = s.framedGraphToViewport(p);
      setTip({ id, x: v.x, y: v.y, r: s.scaleSize(p.size), w: container.current?.clientWidth ?? 0 });
    };
    const cursor = (c: string): void => container.current?.style.setProperty('cursor', c);
    s.on('enterNode', ({ node }) => {
      hovered.current = node;
      cursor('pointer');
      place();
      refocus.current();
    });
    s.on('leaveNode', () => {
      hovered.current = null;
      cursor('default');
      setTip(null);
      refocus.current();
    });
    s.on('enterEdge', () => cursor('pointer'));
    s.on('leaveEdge', () => cursor('default'));
    s.on('afterRender', () => {
      if (hovered.current) place();
    });
    s.on('clickNode', ({ node }) => state.current.onSelect(node));
    s.on('clickEdge', ({ edge }) => state.current.onSelectEdge(edge));
    s.on('clickStage', () => state.current.onSelect(null));
    s.on('doubleClickNode', ({ node, event }) => {
      event.preventSigmaDefault();
      state.current.onDive(node);
    });
    const runs = layoutRun;
    const dm = dim.current;
    return () => {
      runs.current++;
      cancelAnimationFrame(dm.frame);
      s.kill();
      sigma.current = null;
    };
  }, []);

  // Sync with the records shown. New records start in a ring around the record they were reached
  // from; only they move while the layout settles, so what was already there stays put.
  useEffect(() => {
    const g = graph.current;
    const want = new Map(nodes.map((n) => [n.id, n]));
    g.forEachNode((id, a) => {
      if (want.has(id)) return;
      parked.current.set(id, { x: a.x, y: a.y });
      g.dropNode(id);
    });
    if (hovered.current && !g.hasNode(hovered.current)) {
      hovered.current = null;
      setTip(null);
    }
    const added: string[] = [];
    for (const n of nodes) {
      const attrs = { color: n.color, label: n.label, target: n.size, size: n.size, field: 0 };
      if (g.hasNode(n.id)) g.mergeNodeAttributes(n.id, attrs);
      else {
        const back = parked.current.get(n.id);
        g.addNode(n.id, { ...attrs, x: back?.x ?? 0, y: back?.y ?? 0 });
        if (!back) added.push(n.id);
      }
    }
    const fresh = new Set(added);
    // Anchor: the first existing record each new one links to.
    const anchorOf = new Map<string, string>();
    for (const e of edges) {
      if (fresh.has(e.b) && !fresh.has(e.a) && g.hasNode(e.a) && !anchorOf.has(e.b)) anchorOf.set(e.b, e.a);
      else if (fresh.has(e.a) && !fresh.has(e.b) && g.hasNode(e.b) && !anchorOf.has(e.a)) anchorOf.set(e.a, e.b);
    }
    const rings = new Map<string, string[]>();
    const loose: string[] = [];
    for (const id of added) {
      const a = anchorOf.get(id);
      if (a) rings.set(a, [...(rings.get(a) ?? []), id]);
      else loose.push(id);
    }
    for (const [a, ids] of rings) {
      const ax = g.getNodeAttribute(a, 'x');
      const ay = g.getNodeAttribute(a, 'y');
      const r = Math.max(45, (ids.length * 26) / (2 * Math.PI));
      // Away from the middle of the graph where possible, so the ring opens into free space.
      const base = Math.atan2(ay, ax) || 0;
      ids.forEach((id, i) => {
        const angle = base + (ids.length === 1 ? 0 : (i / ids.length) * 2 * Math.PI) + 0.3;
        g.mergeNodeAttributes(id, { x: ax + Math.cos(angle) * r, y: ay + Math.sin(angle) * r });
      });
    }
    loose.forEach((id, i) => {
      const angle = i * 2.39996;
      const r = 30 * Math.sqrt(i + 1);
      g.mergeNodeAttributes(id, { x: Math.cos(angle) * r, y: Math.sin(angle) * r });
    });

    const wantEdges = new Set(edges.map((e) => e.id));
    g.forEachEdge((id) => {
      if (!wantEdges.has(id)) g.dropEdge(id);
    });
    for (const e of edges) {
      if (!g.hasNode(e.a) || !g.hasNode(e.b)) continue;
      const attrs = { size: e.size, color: e.color, weight: 1, curvature: 0.12 };
      if (g.hasEdge(e.id)) g.mergeEdgeAttributes(e.id, attrs);
      else if (!g.hasEdge(e.a, e.b)) g.addEdgeWithKey(e.id, e.a, e.b, attrs);
    }
    setCounts({ nodes: g.order, edges: g.size, settled: !added.length });
    refocus.current();
    if (!added.length) return;

    const run = ++layoutRun.current;
    const firstTime = added.length === g.order;
    // While growing, the whole graph keeps settling, so it opens up around each new burst of records.
    const live = !!growingRef.current;
    g.forEachNode((id) => g.setNodeAttribute(id, 'fixed', !firstTime && !live && !fresh.has(id)));
    // Large graphs (the full graph) settle in smaller steps, so the window stays responsive.
    const big = g.order > 1500;
    const total = firstTime ? (big ? 120 : 200) : 90;
    const settings = { ...forceAtlas2.inferSettings(g), adjustSizes: true, gravity: 0.6, scalingRatio: 10, slowDown: 4 };
    let done = 0;
    const step = (): void => {
      if (run !== layoutRun.current || !g.order) return;
      const slice = Math.min(big ? 2 : 15, total - done);
      forceAtlas2.assign(g as unknown as Graph, { iterations: slice, settings });
      done += slice;
      if (done < total) requestAnimationFrame(step);
      else {
        g.forEachNode((id) => g.setNodeAttribute(id, 'fixed', false));
        // Pushing overlapping records apart compares every pair, too slow for thousands.
        if (!big) separate(g as unknown as Graph<NodeAttrs, EdgeAttrs>);
        setCounts((c) => ({ ...c, settled: true }));
      }
    };
    requestAnimationFrame(step);
  }, [nodes, edges]);

  // A change of filters restyles in place; nothing moves.
  useEffect(() => {
    sigma.current?.refresh({ skipIndexation: true });
  }, [props.highlight]);

  useEffect(() => {
    refocus.current();
    sigma.current?.refresh({ skipIndexation: true });
  }, [selected, selectedEdge, props.background, props.text]);

  useEffect(() => {
    const s = sigma.current;
    if (!s || !flyTo) return;
    // Wait for the layout to place a record that has just arrived.
    const t = setTimeout(() => {
      if (!graph.current.hasNode(flyTo.id)) return;
      const p = s.getNodeDisplayData(flyTo.id);
      if (p) void s.getCamera().animate({ x: p.x, y: p.y, ratio: Math.min(1, s.getCamera().ratio) }, { duration: 450, easing: 'cubicInOut' });
    }, 260);
    return () => clearTimeout(t);
  }, [flyTo]);

  const card = tip ? props.tip(tip.id) : null;
  return (
    <div className="graph-wrap">
      <div
        ref={container}
        className="graph-canvas"
        data-testid="record-canvas"
        data-dims="2d"
        data-nodes={counts.nodes}
        data-edges={counts.edges}
        data-settled={counts.settled ? 'true' : 'false'}
      />
      {tip && card && (
        <div
          className={`node-card${tip.y - tip.r - 130 < 0 ? ' below' : ''}`}
          style={{ left: Math.max(8, Math.min(tip.w - 230, tip.x - 111)), top: tip.y - tip.r - 130 < 0 ? tip.y + tip.r + 12 : tip.y - tip.r - 12 }}
          data-testid="node-card"
          role="tooltip"
        >
          <div className="node-card-head">
            <span className="node-card-dot" style={{ background: card.color }} />
            <span className="node-card-title">{card.title}</span>
          </div>
          <div className="node-card-field">{card.kind}</div>
          {card.lines.map((l, i) => (
            <div key={i} className="node-card-line">
              {l}
            </div>
          ))}
        </div>
      )}
      {failed && (
        <div className="graph-fallback banner warning" data-testid="graph-unavailable">
          The graph needs WebGL, which this computer&apos;s graphics driver does not offer ({failed}). The panel still works.
        </div>
      )}
      <GraphTools camera={() => sigma.current?.getCamera()} />
    </div>
  );
}
