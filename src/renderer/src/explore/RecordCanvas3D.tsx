// The records graph in 3D (three.js through 3d-force-graph). Same data and callbacks as the 2D
// canvas. Drag to orbit, scroll to zoom, right-drag to pan. Pointing at a record, or selecting a
// record or a link, keeps it and what it links to bright and fades everything else; links into the
// focus carry moving particles so the direction of attention is easy to follow.
import ForceGraph3D, { type ForceGraph3DInstance } from '3d-force-graph';
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import SpriteText from 'three-spritetext';
import { flatten, mix, parseColor, withAlpha } from '@shared/color';
import { ease, FONT } from './GraphCanvas';
import type { RecordCanvasProps } from './RecordCanvas';

interface N {
  id: string;
  label: string;
  color: string;
  size: number;
  x?: number;
  y?: number;
  z?: number;
  __view?: { sphere: THREE.Mesh; halo: THREE.Mesh; label: SpriteText };
}

interface L {
  id: string;
  source: string | N;
  target: string | N;
  color: string;
  size: number;
  /** Each link has its own material, so fading one never touches another. */
  mat: THREE.MeshLambertMaterial;
}

const FADE_MS = 170;
const DOUBLE_CLICK_MS = 320;
const radius = (n: N): number => 0.36 * n.size;
const endId = (x: string | N): string => (typeof x === 'string' ? x : x.id);

/** How far records and links the filters leave out fade; a little less than a focus, so they stay as context. */
const FILTER_FADE = 0.88;

export function RecordCanvas3D(props: RecordCanvasProps): React.JSX.Element {
  const { nodes, edges, selected, selectedEdge, flyTo } = props;
  const container = useRef<HTMLDivElement>(null);
  const fg = useRef<ForceGraph3DInstance<N, L> | null>(null);
  const state = useRef(props);
  state.current = props;
  const byId = useRef(new Map<string, N>());
  /** Records hidden by a filter, with their last position. */
  const parked = useRef(new Map<string, N>());
  const links = useRef(new Map<string, L>());
  const hovered = useRef<string | null>(null);
  const focus = useRef<{ near: Set<string> | null; nearLinks: Set<string> | null; t: number; target: number; frame: number }>({
    near: null,
    nearLinks: null,
    t: 0,
    target: 0,
    frame: 0
  });
  const fitted = useRef(false);
  const emphasised = useRef('');
  const lastClick = useRef({ id: '', at: 0 });
  const [failed, setFailed] = useState<string | null>(null);
  const [counts, setCounts] = useState({ nodes: 0, edges: 0, settled: false });
  const [tip, setTip] = useState<{ id: string; x: number; y: number; w: number; h: number } | null>(null);
  const pointer = useRef({ x: 0, y: 0 });

  /** Restyles nodes and links for the current focus, faded by `focus.t`. */
  const paint = useRef((): void => undefined);
  paint.current = () => {
    const f = fg.current;
    if (!f) return;
    const st = state.current;
    const fc = focus.current;
    const k = ease(fc.t);
    const hl = st.highlight;
    for (const n of byId.current.values()) {
      const v = n.__view;
      if (!v) continue;
      const chosen = n.id === st.selected || n.id === hovered.current;
      // Dimmed when the filters leave it out, or when something else has the focus; whichever is stronger.
      const fade = Math.max(hl && !hl.nodes.has(n.id) && !chosen ? FILTER_FADE : 0, fc.near && !fc.near.has(n.id) ? k : 0);
      const near = fade === 0;
      const c = near ? n.color : mix(n.color, st.background, 0.92 * fade);
      const m = v.sphere.material as THREE.MeshLambertMaterial;
      m.color.set(new THREE.Color(...rgb(c)));
      m.opacity = 1 - 0.95 * fade;
      m.depthWrite = near || fade < 0.5;
      v.label.material.opacity = 1 - fade;
      v.label.visible = fade < 0.98;
      v.halo.visible = chosen;
      (v.halo.material as THREE.MeshBasicMaterial).color.set(new THREE.Color(...rgb(n.id === st.selected ? st.accent : n.color)));
    }
    for (const l of links.current.values()) {
      const solid = flatten(l.color, st.background);
      const out = !!hl && !hl.edges.has(l.id) && l.id !== st.selectedEdge;
      const inFocus = !!fc.near && !!fc.nearLinks?.has(l.id);
      const fade = Math.max(out ? FILTER_FADE : 0, fc.near && !inFocus ? k : 0);
      const c = fade
        ? mix(solid, st.background, 0.97 * fade)
        : !fc.near
          ? solid
          : l.id === st.selectedEdge
            ? mix(solid, st.accent, k)
            : mix(solid, withAlpha(l.color, 1), k);
      l.mat.color.set(new THREE.Color(...rgb(c)));
      l.mat.opacity = 0.95 - 0.93 * fade;
      l.mat.depthWrite = fade < 0.5;
    }
  };

  /** Thicker links with moving particles into the focus; set once per focus change, as it rebuilds them. */
  const emphasise = useRef((): void => undefined);
  emphasise.current = () => {
    const f = fg.current;
    if (!f) return;
    const fc = focus.current;
    const on = fc.target === 1 ? fc.nearLinks : null;
    f.linkWidth((l: L) => 0.45 * l.size * (on?.has(l.id) ? 1.7 : on ? 0.6 : 1));
    f.linkDirectionalParticles((l: L) => (on?.has(l.id) ? 2 : 0));
  };

  /** Works out the focus (hover, else the selected link, else the selected record) and fades to it. */
  const refocus = useRef((): void => undefined);
  refocus.current = () => {
    const st = state.current;
    const fc = focus.current;
    const around = (id: string): void => {
      fc.near = new Set([id]);
      fc.nearLinks = new Set();
      for (const l of links.current.values()) {
        const a = endId(l.source);
        const b = endId(l.target);
        if (a === id || b === id) {
          fc.near.add(a === id ? b : a);
          fc.nearLinks.add(l.id);
        }
      }
      fc.target = 1;
    };
    const edge = st.selectedEdge ? links.current.get(st.selectedEdge) : undefined;
    if (hovered.current && byId.current.has(hovered.current)) around(hovered.current);
    else if (edge) {
      fc.near = new Set([endId(edge.source), endId(edge.target)]);
      fc.nearLinks = new Set([edge.id]);
      fc.target = 1;
    } else if (st.selected && byId.current.has(st.selected)) around(st.selected);
    else fc.target = 0;
    const key = fc.target ? [...(fc.nearLinks ?? [])].sort().join(',') : '';
    if (key !== emphasised.current) {
      emphasised.current = key;
      emphasise.current();
    }
    if (fc.frame) return;
    let last = performance.now();
    const tick = (now: number): void => {
      const step = (now - last) / FADE_MS;
      last = now;
      fc.t = fc.target > fc.t ? Math.min(fc.target, fc.t + step) : Math.max(fc.target, fc.t - step);
      if (fc.t === 0 && fc.target === 0) {
        fc.near = null;
        fc.nearLinks = null;
      }
      paint.current();
      fc.frame = fc.t === fc.target ? 0 : requestAnimationFrame(tick);
    };
    fc.frame = requestAnimationFrame(tick);
  };

  useEffect(() => {
    const el = container.current;
    if (!el) return;
    let f: ForceGraph3DInstance<N, L>;
    try {
      f = new (ForceGraph3D as unknown as new (el: HTMLElement, o?: object) => ForceGraph3DInstance<N, L>)(el, {
        controlType: 'orbit',
        rendererConfig: { antialias: true, alpha: true }
      });
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
      return;
    }
    fg.current = f;
    f.backgroundColor('rgba(0,0,0,0)')
      .showNavInfo(false)
      .width(el.clientWidth)
      .height(el.clientHeight)
      .nodeId('id')
      .nodeLabel(() => '')
      .nodeThreeObject((n: N) => {
        const r = radius(n);
        const st = state.current;
        const group = new THREE.Group();
        const sphere = new THREE.Mesh(
          new THREE.SphereGeometry(r, 24, 16),
          new THREE.MeshLambertMaterial({ color: new THREE.Color(...rgb(n.color)), transparent: true })
        );
        const halo = new THREE.Mesh(
          new THREE.SphereGeometry(r * 1.65, 24, 16),
          new THREE.MeshBasicMaterial({ color: new THREE.Color(...rgb(n.color)), transparent: true, opacity: 0.22, depthWrite: false })
        );
        halo.visible = false;
        const label = new SpriteText(n.label, 2.8, st.text);
        label.fontFace = FONT;
        label.fontWeight = '600';
        label.strokeWidth = 0.6;
        label.strokeColor = st.background;
        label.material.depthWrite = false;
        label.material.transparent = true;
        label.position.set(0, r + 3, 0);
        group.add(halo, sphere, label);
        n.__view = { sphere, halo, label };
        return group;
      })
      .linkSource('source')
      .linkTarget('target')
      .linkMaterial((l: L) => l.mat)
      .linkCurvature(0.12)
      .linkOpacity(0.9)
      .linkDirectionalParticleWidth(1.8)
      .linkDirectionalParticleSpeed(0.006)
      .cooldownTicks(160)
      .onNodeHover((n: N | null) => {
        hovered.current = n?.id ?? null;
        el.style.cursor = n ? 'pointer' : 'default';
        setTip(n ? { id: n.id, x: pointer.current.x, y: pointer.current.y, w: el.clientWidth, h: el.clientHeight } : null);
        refocus.current();
      })
      .onLinkHover((l: L | null) => {
        if (!hovered.current) el.style.cursor = l ? 'pointer' : 'default';
      })
      .onNodeClick((n: N) => {
        const now = performance.now();
        const twice = lastClick.current.id === n.id && now - lastClick.current.at < DOUBLE_CLICK_MS;
        lastClick.current = { id: n.id, at: now };
        if (twice) state.current.onDive(n.id);
        else state.current.onSelect(n.id);
      })
      .onLinkClick((l: L) => state.current.onSelectEdge(l.id))
      .onBackgroundClick(() => state.current.onSelect(null))
      .onEngineStop(() => {
        if (!fitted.current && byId.current.size) {
          fitted.current = true;
          f.zoomToFit(600, 40);
        }
        setCounts((c) => ({ ...c, settled: true }));
      });
    f.d3Force('charge')?.strength(-70);
    f.d3Force('link')?.distance(38);
    const onMove = (ev: PointerEvent): void => {
      const r = el.getBoundingClientRect();
      pointer.current = { x: ev.clientX - r.left, y: ev.clientY - r.top };
      if (hovered.current) setTip((t) => (t ? { ...t, x: pointer.current.x, y: pointer.current.y } : t));
    };
    el.addEventListener('pointermove', onMove);
    const resize = new ResizeObserver(() => f.width(el.clientWidth).height(el.clientHeight));
    resize.observe(el);
    const fc = focus.current;
    return () => {
      cancelAnimationFrame(fc.frame);
      resize.disconnect();
      el.removeEventListener('pointermove', onMove);
      f._destructor();
      fg.current = null;
    };
  }, []);

  // Sync with the records shown. Existing records keep their place; new ones start next to the record
  // they were reached from, so the picture grows from where you clicked.
  useEffect(() => {
    const f = fg.current;
    if (!f) return;
    const prev = byId.current;
    const next = new Map<string, N>();
    let rebuild = false;
    const fresh: N[] = [];
    for (const v of nodes) {
      const old = prev.get(v.id) ?? parked.current.get(v.id);
      if (old) {
        if (old.label !== v.label || old.size !== v.size) rebuild = true;
        Object.assign(old, { label: v.label, color: v.color, size: v.size });
        next.set(v.id, old);
      } else {
        const n: N = { id: v.id, label: v.label, color: v.color, size: v.size };
        next.set(v.id, n);
        fresh.push(n);
      }
    }
    const freshIds = new Set(fresh.map((n) => n.id));
    for (const e of edges) {
      const [a, b] = freshIds.has(e.b) && !freshIds.has(e.a) ? [e.a, e.b] : freshIds.has(e.a) && !freshIds.has(e.b) ? [e.b, e.a] : [null, null];
      const anchor = a ? next.get(a) : undefined;
      const n = b ? next.get(b) : undefined;
      if (anchor && n && n.x === undefined && anchor.x !== undefined) {
        const jitter = (): number => (Math.random() - 0.5) * 30;
        n.x = (anchor.x ?? 0) + jitter();
        n.y = (anchor.y ?? 0) + jitter();
        n.z = (anchor.z ?? 0) + jitter();
      }
    }
    const nextLinks = new Map<string, L>();
    for (const e of edges) {
      if (!next.has(e.a) || !next.has(e.b)) continue;
      const old = links.current.get(e.id);
      if (old) {
        old.color = e.color;
        old.size = e.size;
        nextLinks.set(e.id, old);
      } else {
        const mat = new THREE.MeshLambertMaterial({
          color: new THREE.Color(...rgb(flatten(e.color, state.current.background))),
          transparent: true,
          opacity: 0.95
        });
        nextLinks.set(e.id, { id: e.id, source: e.a, target: e.b, color: e.color, size: e.size, mat });
      }
    }
    const changed =
      fresh.length > 0 || next.size !== prev.size || nextLinks.size !== links.current.size || [...nextLinks.keys()].some((k) => !links.current.has(k));
    for (const [id, l] of links.current) if (!nextLinks.has(id)) l.mat.dispose();
    // Records hidden by a filter keep their place for when they come back.
    for (const [id, n] of prev) if (!next.has(id)) parked.current.set(id, n);
    for (const id of next.keys()) parked.current.delete(id);
    byId.current = next;
    links.current = nextLinks;
    if (changed) emphasised.current = '';
    if (hovered.current && !next.has(hovered.current)) {
      hovered.current = null;
      setTip(null);
    }
    if (!next.size) fitted.current = false;
    if (changed) {
      f.graphData({ nodes: [...next.values()], links: [...nextLinks.values()] });
      setCounts({ nodes: next.size, edges: nextLinks.size, settled: false });
    } else if (rebuild) f.nodeThreeObject(f.nodeThreeObject());
    refocus.current();
    paint.current();
  }, [nodes, edges]);

  useEffect(() => {
    refocus.current();
    paint.current();
  }, [selected, selectedEdge, props.background, props.text, props.accent, props.highlight]);

  // Fly to a record: in front of it, a little way back, looking at it.
  useEffect(() => {
    const f = fg.current;
    if (!f || !flyTo) return;
    const t = setTimeout(() => {
      const n = byId.current.get(flyTo.id);
      if (!n || n.x === undefined) return;
      const d = Math.hypot(n.x ?? 0, n.y ?? 0, n.z ?? 0) || 1;
      const ratio = 1 + 240 / d;
      f.cameraPosition({ x: (n.x ?? 0) * ratio, y: (n.y ?? 0) * ratio, z: (n.z ?? 0) * ratio }, { x: n.x ?? 0, y: n.y ?? 0, z: n.z ?? 0 }, 900);
    }, 450);
    return () => clearTimeout(t);
  }, [flyTo]);

  const zoom = (factor: number): void => {
    const f = fg.current;
    if (!f) return;
    const p = f.cameraPosition();
    const target = (f.controls() as { target?: THREE.Vector3 }).target ?? new THREE.Vector3();
    f.cameraPosition(
      { x: target.x + (p.x - target.x) * factor, y: target.y + (p.y - target.y) * factor, z: target.z + (p.z - target.z) * factor },
      undefined,
      250
    );
  };

  const card = tip ? props.tip(tip.id) : null;
  return (
    <div className="graph-wrap">
      <div
        ref={container}
        className="graph-canvas"
        data-testid="record-canvas"
        data-dims="3d"
        data-nodes={counts.nodes}
        data-edges={counts.edges}
        data-settled={counts.settled ? 'true' : 'false'}
      />
      {tip && card && (
        <div
          className="node-card below"
          style={{ left: Math.max(8, Math.min(tip.w - 230, tip.x + 16)), top: Math.max(8, Math.min(tip.h - 120, tip.y + 16)) }}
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
          The 3D graph needs WebGL, which this computer&apos;s graphics driver does not offer ({failed}). Switch to 2D, or use the panel.
        </div>
      )}
      <div className="graph-tools" role="toolbar" aria-label="Graph view">
        <button onClick={() => zoom(0.7)} aria-label="Zoom in" title="Zoom in">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
            <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
        <button onClick={() => zoom(1.4)} aria-label="Zoom out" title="Zoom out">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
            <path d="M3 8h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
        <span className="graph-tools-sep" />
        <button
          onClick={() => {
            const near = focus.current.target ? focus.current.near : null;
            fg.current?.zoomToFit(500, 40, near ? (n: N) => near.has(n.id) : undefined);
          }}
          aria-label="Fit"
          title="Fit what is lit, or the whole graph"
        >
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
    </div>
  );
}

/** three.js colours take 0–1 channels. */
function rgb(c: string): [number, number, number] {
  const [r, g, b] = parseColor(c);
  return [r / 255, g / 255, b / 255];
}
