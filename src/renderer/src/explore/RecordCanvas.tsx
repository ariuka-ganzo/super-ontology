// The records graph: each node a record (or a value records share), each link a relationship between
// two of them. Diving adds records around the one clicked while the rest stay where they are, so the
// picture grows instead of reshuffling. Selecting a record or a link fades everything not touching it.
import EdgeCurveProgram from '@sigma/edge-curve';
import Graph from 'graphology';
import { useEffect, useRef, useState } from 'react';
import Sigma from 'sigma';
import { flatten, mix, withAlpha } from '@shared/color';
import { drawHover, drawLabel, ease, FONT, GraphTools, NodeProgram, type EdgeAttrs, type NodeAttrs } from './GraphCanvas';
import { LayoutClient } from './layoutClient';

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
  /** A record to bring into view; with `also`, both records (the ends of a path). */
  flyTo: { id: string; seq: number; also?: string } | null;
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

type Attrs = NodeAttrs;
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
  const layout = useRef<LayoutClient | null>(null);
  const settling = useRef(false);
  /** The records being laid out, by their place in the layout's arrays. */
  const placed = useRef(new Map<string, number>());
  /** The views last drawn: one that is the same object has not changed. */
  const drawnNodes = useRef(new Map<string, RNodeView>());
  const drawnEdges = useRef(new Map<string, REdgeView>());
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
    // Nothing lit and nothing fading: there is nothing to redraw.
    if (dm.frame || (dm.target === 0 && dm.t === 0)) return;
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
    layout.current = new LayoutClient((pos, done) => {
      const at = placed.current;
      graph.current.updateEachNodeAttributes(
        (id, a) => {
          const i = at.get(id);
          if (i !== undefined) {
            a.x = pos[i * 2];
            a.y = pos[i * 2 + 1];
          }
          return a;
        },
        { attributes: ['x', 'y'] }
      );
      if (!done) return;
      settling.current = false;
      setCounts((c) => ({ ...c, settled: true }));
    });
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
    const dm = dim.current;
    return () => {
      layout.current?.dispose();
      layout.current = null;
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
      if (drawnNodes.current.get(n.id) === n && g.hasNode(n.id)) continue;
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
      if (!a) loose.push(id);
      else if (rings.has(a)) rings.get(a)?.push(id);
      else rings.set(a, [id]);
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
    let linked = false;
    for (const e of edges) {
      if (!g.hasNode(e.a) || !g.hasNode(e.b) || (drawnEdges.current.get(e.id) === e && g.hasEdge(e.id))) continue;
      const attrs = { size: e.size, color: e.color, weight: 1, curvature: 0.12 };
      if (g.hasEdge(e.id)) g.mergeEdgeAttributes(e.id, attrs);
      else if (!g.hasEdge(e.a, e.b)) {
        g.addEdgeWithKey(e.id, e.a, e.b, attrs);
        linked = true;
      }
    }
    drawnNodes.current = want;
    drawnEdges.current = new Map(edges.map((e) => [e.id, e]));
    // New links pull a growing graph together even when they bring no new records.
    const settle = added.length > 0 || (linked && !!growingRef.current);
    if (settle) settling.current = true;
    setCounts({ nodes: g.order, edges: g.size, settled: !settling.current });
    refocus.current();
    if (!settle) return;

    const firstTime = added.length === g.order;
    // While growing, the whole graph keeps settling, so it opens up around each new burst of records.
    const live = !!growingRef.current;
    const at = new Map<string, number>();
    const positions = new Float32Array(g.order * 2);
    const sizes = new Float32Array(g.order);
    const fixed = new Uint8Array(g.order);
    g.forEachNode((id, a) => {
      const i = at.size;
      at.set(id, i);
      positions[i * 2] = a.x;
      positions[i * 2 + 1] = a.y;
      sizes[i] = a.size;
      fixed[i] = !firstTime && !live && !fresh.has(id) ? 1 : 0;
    });
    const links = new Uint32Array(g.size * 2);
    let k = 0;
    g.forEachEdge((_, _attrs, a, b) => {
      links[k++] = at.get(a) as number;
      links[k++] = at.get(b) as number;
    });
    placed.current = at;
    const iterations = firstTime || live ? 200 : 90;
    layout.current?.start({ dims: 2, positions, sizes, fixed, links, iterations, perFrame: 15 });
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
      if (!p) return;
      // With a second record (the two ends of a path), frame both.
      const q = flyTo.also && graph.current.hasNode(flyTo.also) ? s.getNodeDisplayData(flyTo.also) : undefined;
      if (q) {
        const span = Math.hypot(p.x - q.x, p.y - q.y);
        const ratio = Math.min(1, Math.max(0.05, span * 1.6));
        void s.getCamera().animate({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, ratio }, { duration: 450, easing: 'cubicInOut' });
      } else void s.getCamera().animate({ x: p.x, y: p.y, ratio: Math.min(1, s.getCamera().ratio) }, { duration: 450, easing: 'cubicInOut' });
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
