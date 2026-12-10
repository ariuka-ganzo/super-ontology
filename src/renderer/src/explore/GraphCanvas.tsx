// The relationship graph, drawn with WebGL by sigma.js. Positions persist across updates, so moving
// the time window grows and shrinks nodes in place instead of reshuffling the picture. Hover,
// selection and highlighting only restyle what is drawn; they never re-query.
//
// Look and feel: nodes are cut out of the links by a ring in the background colour, links are gently
// curved and quiet, labels carry a halo so they stay readable over links, focus changes fade rather
// than snap, sizes ease when the data changes, and hovering a value shows a card with its trend.
import EdgeCurveProgram from '@sigma/edge-curve';
import { createNodeBorderProgram } from '@sigma/node-border';
import Graph from 'graphology';
import forceAtlas2 from 'graphology-layout-forceatlas2';
import { useEffect, useRef, useState } from 'react';
import Sigma from 'sigma';
import type { NodeHoverDrawingFunction, NodeLabelDrawingFunction } from 'sigma/rendering';
import type { GEdge, GNode, GraphData } from '@shared/explore/graph';
import { flatten, mix, withAlpha } from '@shared/color';

export interface GraphTooltip {
  title: string;
  field: string;
  color: string;
  amount: string;
  /** Change against the previous window or the actual amount, for example "▲ 12%". */
  change?: { text: string; up: boolean };
  /** A further line, for example "18 links". */
  note?: string;
}

export interface GraphStyle {
  nodeColor(n: GNode): string;
  label(n: GNode): string;
  /** A coloured suffix after the label, for example "▲12%". */
  delta?(n: GNode): { text: string; up: boolean } | null;
  edgeColor(e: GEdge): string;
  tooltip(n: GNode): GraphTooltip;
  /** The canvas colour, used for node rings, label halos and dimming. */
  background: string;
  text: string;
  accent: string;
  up: string;
  down: string;
}

export interface GraphCanvasProps {
  data: GraphData;
  edges: GEdge[];
  style: GraphStyle;
  selected: string | null;
  /** Nodes and links to emphasise, for example an insight's. */
  highlight: { nodes: Set<string>; edges: Set<string> } | null;
  /** Fly the camera to this node when it changes. */
  flyTo: { id: string; seq: number } | null;
  onSelect(id: string | null): void;
}

export type NodeAttrs = { x: number; y: number; size: number; color: string; label: string; field: number; target: number };
export type EdgeAttrs = { size: number; color: string; weight: number; curvature: number };

/** What the label and hover drawers read from each node's display data. */
type Drawn = {
  label?: string | null;
  size: number;
  x: number;
  y: number;
  color: string;
  delta?: { text: string; color: string } | null;
  halo?: string;
  labelColor?: string;
  ring?: string;
  strong?: boolean;
};

export const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
const FADE_MS = 170;
const GROW_MS = 320;

export const drawLabel: NodeLabelDrawingFunction<NodeAttrs, EdgeAttrs> = (ctx, data, settings) => {
  const d = data as unknown as Drawn;
  if (!d.label) return;
  const size = settings.labelSize;
  const x = d.x + d.size + 5;
  const y = d.y + size / 3;
  ctx.lineJoin = 'round';
  ctx.font = `${d.strong || d.size > 13 ? 600 : 500} ${size}px ${FONT}`;
  ctx.lineWidth = 4;
  ctx.strokeStyle = d.halo ?? '#fff';
  ctx.strokeText(d.label, x, y);
  ctx.fillStyle = d.labelColor ?? '#000';
  ctx.fillText(d.label, x, y);
  if (d.delta) {
    const w = ctx.measureText(`${d.label} `).width;
    ctx.font = `600 ${size - 1}px ${FONT}`;
    ctx.strokeText(d.delta.text, x + w, y);
    ctx.fillStyle = d.delta.color;
    ctx.fillText(d.delta.text, x + w, y);
  }
};

/** A soft halo and a ring around hovered, selected and highlighted values, then the label on top. */
export const drawHover: NodeHoverDrawingFunction<NodeAttrs, EdgeAttrs> = (ctx, data, settings) => {
  const d = data as unknown as Drawn;
  ctx.beginPath();
  ctx.arc(d.x, d.y, d.size + 9, 0, Math.PI * 2);
  ctx.arc(d.x, d.y, d.size + 1, 0, Math.PI * 2, true);
  ctx.fillStyle = withAlpha(d.ring ?? d.color, 0.16);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(d.x, d.y, d.size + 2.5, 0, Math.PI * 2);
  ctx.lineWidth = 2;
  ctx.strokeStyle = d.ring ?? d.color;
  ctx.stroke();
  drawLabel(ctx, { ...data, strong: true } as typeof data, settings);
};

export const NodeProgram = createNodeBorderProgram<NodeAttrs, EdgeAttrs>({
  borders: [
    { size: { attribute: 'ringSize', defaultValue: 0.16 }, color: { attribute: 'ringColor', defaultValue: '#ffffff' } },
    { size: { fill: true }, color: { attribute: 'color' } }
  ],
  drawLabel,
  drawHover
});

/** A stable starting position: each field gets its own sector of a circle, so layouts are repeatable. */
function seed(n: GNode, index: number, fields: number): { x: number; y: number } {
  const angle = (2 * Math.PI * n.field) / Math.max(1, fields) + (index % 17) * 0.09;
  const r = 10 + (index % 7) * 2;
  return { x: Math.cos(angle) * r, y: Math.sin(angle) * r };
}

export const ease = (t: number): number => 1 - (1 - t) ** 3;

/**
 * Pushes apart nodes that still overlap once the layout has run, leaving room for a label's height.
 * ForceAtlas2 stops before every pair is resolved; a few direct passes finish the job. Sizes and
 * positions share units in the layout, so the gap is a node's own size plus a margin.
 */
export function separate(g: Graph<NodeAttrs, EdgeAttrs>, passes = 24): void {
  const ids = g.nodes();
  const pos = ids.map((id) => g.getNodeAttributes(id));
  for (let pass = 0; pass < passes; pass++) {
    let moved = false;
    for (let i = 0; i < pos.length; i++)
      for (let j = i + 1; j < pos.length; j++) {
        const a = pos[i];
        const b = pos[j];
        const min = (a.target + b.target) * 1.25 + 6;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.hypot(dx, dy);
        if (dist >= min) continue;
        if (dist < 1e-6) {
          dx = Math.cos(i + j);
          dy = Math.sin(i + j);
          dist = 1;
        }
        const push = (min - dist) / 2 / dist;
        a.x -= dx * push;
        a.y -= dy * push;
        b.x += dx * push;
        b.y += dy * push;
        moved = true;
      }
    if (!moved) break;
  }
  ids.forEach((id, i) => g.mergeNodeAttributes(id, { x: pos[i].x, y: pos[i].y }));
}

export function GraphCanvas({ data, edges, style, selected, highlight, flyTo, onSelect }: GraphCanvasProps): React.JSX.Element {
  const container = useRef<HTMLDivElement>(null);
  const graph = useRef(new Graph<NodeAttrs, EdgeAttrs>({ type: 'undirected', multi: false }));
  const sigma = useRef<Sigma<NodeAttrs, EdgeAttrs> | null>(null);
  const hovered = useRef<string | null>(null);
  const state = useRef({ selected, highlight, style });
  state.current = { selected, highlight, style };
  const nodes = useRef(new Map<string, GNode>());
  const layoutRun = useRef(0);
  // The dimming of everything outside the focus, faded in and out over FADE_MS.
  const dim = useRef<{ near: Set<string> | null; nearEdges: Set<string> | null; t: number; target: number; frame: number }>({
    near: null,
    nearEdges: null,
    t: 0,
    target: 0,
    frame: 0
  });
  const grow = useRef({ frame: 0, start: 0, from: new Map<string, number>() });
  const [failed, setFailed] = useState<string | null>(null);
  const [counts, setCounts] = useState({ nodes: 0, edges: 0, settled: false });
  const [tip, setTip] = useState<{ id: string; x: number; y: number; r: number; w: number } | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  /** Works out what is in focus (hover, else highlight, else selection) and fades towards it. */
  const refocus = useRef((): void => undefined);
  refocus.current = () => {
    const g = graph.current;
    const { selected: sel, highlight: hl } = state.current;
    const focus = hovered.current ?? (hl ? null : sel);
    const dm = dim.current;
    if (hovered.current && g.hasNode(hovered.current)) {
      dm.near = new Set([focus as string, ...g.neighbors(focus as string)]);
      dm.nearEdges = new Set(g.edges(focus as string));
      dm.target = 1;
    } else if (hl) {
      dm.near = hl.nodes;
      dm.nearEdges = hl.edges;
      dm.target = 1;
    } else if (focus && g.hasNode(focus)) {
      dm.near = new Set([focus, ...g.neighbors(focus)]);
      dm.nearEdges = new Set(g.edges(focus));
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

  // Create the renderer once.
  useEffect(() => {
    if (!container.current) return;
    let s: Sigma<NodeAttrs, EdgeAttrs>;
    try {
      s = new Sigma<NodeAttrs, EdgeAttrs>(graph.current, container.current, {
        renderEdgeLabels: false,
        nodeProgramClasses: { bordered: NodeProgram },
        defaultNodeType: 'bordered',
        edgeProgramClasses: { curved: EdgeCurveProgram },
        defaultEdgeType: 'curved',
        defaultDrawNodeLabel: drawLabel,
        defaultDrawNodeHover: drawHover,
        labelRenderedSizeThreshold: 7,
        labelDensity: 0.8,
        labelGridCellSize: 90,
        labelFont: FONT,
        labelSize: 12,
        zIndex: true,
        stagePadding: 76,
        minCameraRatio: 0.05,
        maxCameraRatio: 4,
        nodeReducer: (node, d) => {
          const { selected: sel, highlight: hl, style: st } = state.current;
          const dm = dim.current;
          const res: Record<string, unknown> = { ...d, labelColor: st.text, halo: st.background, ringColor: st.background, ringSize: 0.16 };
          const n = nodes.current.get(node);
          const delta = n && st.delta?.(n);
          if (delta) res.delta = { text: delta.text, color: delta.up ? st.up : st.down };
          if (dm.near && dm.t > 0) {
            if (dm.near.has(node)) Object.assign(res, { forceLabel: true, zIndex: 2 });
            else {
              const k = 0.84 * ease(dm.t);
              Object.assign(res, { color: mix(d.color, st.background, k), zIndex: 0, label: dm.t > 0.5 ? '' : d.label });
            }
          }
          if (hl?.nodes.has(node)) Object.assign(res, { highlighted: true, ring: st.accent, zIndex: 3 });
          if (node === sel) Object.assign(res, { highlighted: true, forceLabel: true, ring: st.text, ringColor: st.text, ringSize: 0.2, zIndex: 3 });
          return res as unknown as NodeAttrs;
        },
        // Link colours may carry alpha. The curved-link program does not blend alpha the way the
        // canvas does, so colours are flattened onto the background here and drawn solid.
        edgeReducer: (edge, d) => {
          const { style: st } = state.current;
          const dm = dim.current;
          const solid = flatten(d.color, st.background);
          if (!dm.near || dm.t === 0) return { ...d, color: solid };
          const k = ease(dm.t);
          if (dm.nearEdges?.has(edge)) return { ...d, zIndex: 2, size: d.size + 0.8 * k, color: mix(solid, withAlpha(d.color, 1), 0.6 * k) };
          return { ...d, zIndex: 0, color: mix(solid, st.background, 0.86 * k) };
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
    s.on('enterNode', ({ node }) => {
      hovered.current = node;
      container.current?.style.setProperty('cursor', 'pointer');
      place();
      refocus.current();
    });
    s.on('leaveNode', () => {
      hovered.current = null;
      container.current?.style.setProperty('cursor', 'default');
      setTip(null);
      refocus.current();
    });
    // Keep the card next to its node while the camera or layout moves.
    s.on('afterRender', () => {
      if (hovered.current) place();
    });
    s.on('clickNode', ({ node }) => onSelectRef.current(node));
    s.on('clickStage', () => onSelectRef.current(null));
    s.on('doubleClickNode', ({ node, event }) => {
      event.preventSigmaDefault();
      const p = s.getNodeDisplayData(node);
      if (p) void s.getCamera().animate({ x: p.x, y: p.y, ratio: 0.35 }, { duration: 450, easing: 'cubicInOut' });
    });
    // Stops any layout still running (it checks this counter each frame).
    const runs = layoutRun;
    const dm = dim.current;
    const gr = grow.current;
    return () => {
      runs.current++;
      cancelAnimationFrame(dm.frame);
      cancelAnimationFrame(gr.frame);
      s.kill();
      sigma.current = null;
    };
  }, []);

  // Sync nodes and links with the data, keeping existing positions, then let the layout settle.
  useEffect(() => {
    const g = graph.current;
    nodes.current = new Map(data.nodes.map((n) => [n.id, n]));
    const fields = Math.max(1, ...data.nodes.map((n) => n.field + 1));
    const maxM = Math.max(1e-9, ...data.nodes.map((n) => n.m));
    const want = new Set(data.nodes.map((n) => n.id));
    const added = new Set<string>();
    g.forEachNode((id) => {
      if (!want.has(id)) g.dropNode(id);
    });
    if (hovered.current && !g.hasNode(hovered.current)) {
      hovered.current = null;
      setTip(null);
    }
    // Sizes ease from where they are to where they should be, so the timeline reads as growth.
    const from = new Map<string, number>();
    data.nodes.forEach((n, i) => {
      const target = 3.5 + 19 * Math.sqrt(Math.max(0, n.m) / maxM);
      const attrs = { color: style.nodeColor(n), label: style.label(n), field: n.field, target };
      if (g.hasNode(n.id)) {
        from.set(n.id, g.getNodeAttribute(n.id, 'size'));
        g.mergeNodeAttributes(n.id, attrs);
      } else {
        g.addNode(n.id, { ...seed(n, i, fields), ...attrs, size: 0.5 });
        from.set(n.id, 0.5);
        added.add(n.id);
      }
    });
    const gr = grow.current;
    gr.from = from;
    gr.start = performance.now();
    cancelAnimationFrame(gr.frame);
    const growStep = (now: number): void => {
      const t = Math.min(1, (now - gr.start) / GROW_MS);
      const k = ease(t);
      for (const [id, f] of gr.from) if (g.hasNode(id)) g.setNodeAttribute(id, 'size', f + (g.getNodeAttribute(id, 'target') - f) * k);
      gr.frame = t < 1 ? requestAnimationFrame(growStep) : 0;
    };
    gr.frame = requestAnimationFrame(growStep);

    // Values pulled in around a node start next to it, in a ring, so the picture grows from there.
    if (added.size && added.size < g.order) {
      const placed = new Set<string>();
      for (const e of edges) {
        const [fresh, anchor] = added.has(e.b) && !added.has(e.a) ? [e.b, e.a] : added.has(e.a) && !added.has(e.b) ? [e.a, e.b] : [null, null];
        if (!fresh || !anchor || placed.has(fresh) || !g.hasNode(anchor) || !g.hasNode(fresh)) continue;
        // Golden-angle steps spread the ring evenly however many values arrive.
        const angle = placed.size * 2.39996;
        placed.add(fresh);
        g.mergeNodeAttributes(fresh, { x: g.getNodeAttribute(anchor, 'x') + Math.cos(angle) * 3, y: g.getNodeAttribute(anchor, 'y') + Math.sin(angle) * 3 });
      }
    }
    g.clearEdges();
    const maxShare = Math.max(1e-9, ...edges.map((e) => e.share));
    for (const e of edges) {
      if (!g.hasNode(e.a) || !g.hasNode(e.b)) continue;
      const strength = Math.sqrt(e.share / maxShare);
      g.addEdgeWithKey(e.id, e.a, e.b, {
        size: 0.5 + 3.2 * strength,
        color: style.edgeColor(e),
        // Pairs that occur together more than expected pull harder, so they cluster.
        weight: Math.max(0.05, strength * Math.min(4, Math.max(0.25, e.lift))),
        curvature: 0.18
      });
    }
    setCounts({ nodes: g.order, edges: g.size, settled: false });
    refocus.current();

    // ForceAtlas2 in small slices between frames, so the window stays responsive.
    const run = ++layoutRun.current;
    // A fresh graph settles from scratch; a few new or changed values only need a short nudge.
    const total = added.size > 0 ? (added.size === g.order ? 260 : 120) : 50;
    const settings = { ...forceAtlas2.inferSettings(g), adjustSizes: true, gravity: 1.1, scalingRatio: 8, slowDown: 6, edgeWeightInfluence: 1 };
    let done = 0;
    const step = (): void => {
      if (run !== layoutRun.current || !g.order) return;
      const slice = Math.min(20, total - done);
      forceAtlas2.assign(g, { iterations: slice, settings });
      done += slice;
      if (done < total) requestAnimationFrame(step);
      else {
        separate(g);
        setCounts((c) => ({ ...c, settled: true }));
      }
    };
    requestAnimationFrame(step);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, edges]);

  // Restyle without touching positions.
  useEffect(() => {
    const g = graph.current;
    for (const n of data.nodes) if (g.hasNode(n.id)) g.mergeNodeAttributes(n.id, { color: style.nodeColor(n), label: style.label(n) });
    for (const e of edges) if (g.hasEdge(e.id)) g.setEdgeAttribute(e.id, 'color', style.edgeColor(e));
    refocus.current();
    sigma.current?.refresh({ skipIndexation: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [style, selected, highlight]);

  useEffect(() => {
    const s = sigma.current;
    if (!s || !flyTo || !graph.current.hasNode(flyTo.id)) return;
    const p = s.getNodeDisplayData(flyTo.id);
    if (p) void s.getCamera().animate({ x: p.x, y: p.y, ratio: 0.75 }, { duration: 500, easing: 'cubicInOut' });
  }, [flyTo]);

  const tipNode = tip ? nodes.current.get(tip.id) : undefined;
  const camera = (): ReturnType<Sigma['getCamera']> | undefined => sigma.current?.getCamera();

  return (
    <div className="graph-wrap">
      <div
        ref={container}
        className="graph-canvas"
        data-testid="graph-canvas"
        data-nodes={counts.nodes}
        data-edges={counts.edges}
        data-settled={counts.settled ? 'true' : 'false'}
      />
      {tip && tipNode && <NodeCard n={tipNode} t={style.tooltip(tipNode)} x={tip.x} y={tip.y} r={tip.r} width={tip.w} periods={data.periods.length} />}
      {failed && (
        <div className="graph-fallback banner warning" data-testid="graph-unavailable">
          The graph needs WebGL, which this computer's graphics driver does not offer ({failed}). Insights and details still work.
        </div>
      )}
      <GraphTools camera={camera} />
    </div>
  );
}

/** Zoom in, zoom out and fit, floating over a graph. */
export function GraphTools({ camera }: { camera(): ReturnType<Sigma['getCamera']> | undefined }): React.JSX.Element {
  return (
    <>
      <div className="graph-tools" role="toolbar" aria-label="Graph view">
        <button onClick={() => void camera()?.animatedZoom({ duration: 220 })} aria-label="Zoom in" title="Zoom in">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
            <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
        <button onClick={() => void camera()?.animatedUnzoom({ duration: 220 })} aria-label="Zoom out" title="Zoom out">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
            <path d="M3 8h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
        <span className="graph-tools-sep" />
        <button onClick={() => void camera()?.animatedReset({ duration: 350 })} aria-label="Fit" title="Fit the whole graph">
          <svg
            viewBox="0 0 16 16"
            width="14"
            height="14"
            aria-hidden
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
          </svg>
        </button>
      </div>
    </>
  );
}

/** The card shown while hovering a value: name, field, amount, change and its trend over time. */
function NodeCard({
  n,
  t,
  x,
  y,
  r,
  width,
  periods
}: {
  n: GNode;
  t: GraphTooltip;
  x: number;
  y: number;
  r: number;
  width: number;
  periods: number;
}): React.JSX.Element {
  // Above the node, so its label stays readable; below it near the top edge. The card is 222 px wide.
  const below = y - r - 150 < 0;
  const left = Math.max(8, Math.min(width - 230, x - 111));
  return (
    <div className={`node-card${below ? ' below' : ''}`} style={{ left, top: below ? y + r + 12 : y - r - 12 }} data-testid="node-card" role="tooltip">
      <div className="node-card-head">
        <span className="node-card-dot" style={{ background: t.color }} />
        <span className="node-card-title">{t.title}</span>
      </div>
      <div className="node-card-field">{t.field}</div>
      <div className="node-card-amount">
        {t.amount}
        {t.change && <span className={t.change.up ? 'up' : 'down'}>{t.change.text}</span>}
      </div>
      {periods > 1 && <Sparkline series={n.series} color={t.color} />}
      {t.note && <div className="node-card-note">{t.note}</div>}
    </div>
  );
}

export function Sparkline({ series, color }: { series: number[]; color: string }): React.JSX.Element | null {
  if (series.length < 2) return null;
  const w = 196;
  const h = 34;
  const max = Math.max(1e-9, ...series);
  const min = Math.min(0, ...series);
  const pts = series.map((v, i) => [(i / (series.length - 1)) * w, h - 2 - ((v - min) / (max - min || 1)) * (h - 6)] as const);
  const line = pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join('');
  const area = `${line}L${w},${h}L0,${h}Z`;
  const [lx, ly] = pts[pts.length - 1];
  return (
    <svg className="node-card-spark" viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden>
      <path d={area} fill={withAlpha(color, 0.14)} />
      <path d={line} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" />
      <circle cx={lx} cy={ly} r="2.6" fill={color} />
    </svg>
  );
}
