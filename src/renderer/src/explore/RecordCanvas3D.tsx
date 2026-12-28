// The records graph in 3D (three.js through 3d-force-graph). Same data and callbacks as the 2D
// canvas. Drag to orbit, scroll to zoom, right-drag to pan. Pointing at a record, or selecting a
// record or a link, keeps it and what it links to bright and fades everything else; links into the
// focus carry moving particles so the direction of attention is easy to follow.
import ForceGraph3D, { type ForceGraph3DInstance } from '3d-force-graph';
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import SpriteText from 'three-spritetext';
import { flatten, mix, parseColor, withAlpha } from '@shared/color';
import { linkDistance } from '@shared/explore/layoutCore';
import { BigGraph3D } from './bigGraph3d';
import { ease, FONT } from './GraphCanvas';
import { LayoutClient } from './layoutClient';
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
  /** Each link has its own material, so fading one never touches another. Made when the library draws it. */
  mat?: THREE.MeshLambertMaterial;
}

const FADE_MS = 170;
const DOUBLE_CLICK_MS = 320;
const radius = (n: N): number => 0.36 * n.size;
const endId = (x: string | N): string => (typeof x === 'string' ? x : x.id);

/**
 * Above this many records the graph is drawn by BigGraph3D and laid out in a worker; the library, which
 * makes several objects per record and link, freezes the window. It goes back below the second number,
 * so removing a record or two does not switch back and forth.
 */
const BIG = 300;
const SMALL = 150;
/** Curved links are rebuilt on every step of the layout, so only a small graph has them. */
const CURVED_LINKS = 120;
/** While the graph grows by itself, the camera steps back this often to keep it in view. */
const FOLLOW_MS = 700;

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
  const big = useRef<BigGraph3D | null>(null);
  /** Links per record in a small graph, for the length of its links. */
  const linkCount = useRef(new Map<string, number>());
  const layout = useRef<LayoutClient | null>(null);
  /** Set once the person moves the camera: from then on it is left alone. */
  const moved = useRef(false);
  const emphasised = useRef('');
  const lastClick = useRef({ id: '', at: 0 });
  const [failed, setFailed] = useState<string | null>(null);
  const [counts, setCounts] = useState({ nodes: 0, edges: 0, settled: false });
  const [tip, setTip] = useState<{ id: string; x: number; y: number; w: number; h: number } | null>(null);
  const pointer = useRef({ x: 0, y: 0 });

  /** Moves the camera back, along the way it looks, until a large graph (or part of it) is in view. */
  const fit = useRef((_ms: number, _only?: Set<string>, _room?: number): void => undefined);
  fit.current = (ms, only, room = 1.1) => {
    const f = fg.current;
    const at = big.current?.bounds(only ? (id) => only.has(id) : undefined);
    if (!f || !at) return;
    const camera = f.camera() as THREE.PerspectiveCamera;
    const target = (f.controls() as { target?: THREE.Vector3 }).target ?? new THREE.Vector3();
    const way = camera.position.clone().sub(target);
    if (way.lengthSq() < 1) way.set(0, 0, 1);
    const half = Math.atan(Math.tan((camera.fov * Math.PI) / 360) * Math.min(1, camera.aspect));
    const p = way.setLength((at.radius * room) / Math.sin(half)).add(at.center);
    f.cameraPosition({ x: p.x, y: p.y, z: p.z }, { x: at.center.x, y: at.center.y, z: at.center.z }, ms);
  };

  /** Restyles nodes and links for the current focus, faded by `focus.t`. */
  const paint = useRef((): void => undefined);
  paint.current = () => {
    const f = fg.current;
    if (!f) return;
    const st = state.current;
    const fc = focus.current;
    const k = ease(fc.t);
    const hl = st.highlight;
    if (big.current) {
      big.current.paint({
        chosen: (id) => id === st.selected || id === hovered.current,
        selected: st.selected,
        selectedEdge: st.selectedEdge,
        highlight: hl ?? null,
        near: fc.near,
        nearLinks: fc.nearLinks,
        k
      });
      return;
    }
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
      if (!l.mat) continue;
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
    if (!f || big.current) return;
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
    // Nothing lit and nothing fading: there is nothing to animate.
    if (fc.frame || (fc.target === 0 && fc.t === 0)) return;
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
      .linkMaterial(
        (l: L) =>
          (l.mat ??= new THREE.MeshLambertMaterial({
            color: new THREE.Color(...rgb(flatten(l.color, state.current.background))),
            transparent: true,
            opacity: 0.95
          }))
      )
      .linkCurvature(() => (links.current.size > CURVED_LINKS ? 0 : 0.12))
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
      .onBackgroundClick(() => {
        if (!big.current) state.current.onSelect(null);
      })
      .onEngineStop(() => {
        if (big.current) return;
        if (!fitted.current && byId.current.size) {
          fitted.current = true;
          f.zoomToFit(600, 40);
        }
        setCounts((c) => ({ ...c, settled: true }));
      });
    f.d3Force('charge')?.strength(-70);
    // As in a large graph: the records around a hub get a shell that grows with their number.
    (f.d3Force('link') as unknown as { distance(fn: (l: L) => number): void } | undefined)?.distance((l: L) => {
      const deg = (x: string | N): number => linkCount.current.get(endId(x)) ?? 1;
      return linkDistance(deg(l.source), deg(l.target));
    });
    layout.current = new LayoutClient((pos, done) => {
      const b = big.current;
      if (!b || pos.length !== b.nodes.length * 3) return;
      b.place(pos);
      if (!done) return;
      if (!fitted.current && !state.current.growing) {
        fitted.current = true;
        fit.current(600);
      }
      setCounts((c) => ({ ...c, settled: true }));
    });

    // The library knows nothing of a large graph's records, so pointing and clicking are worked out here.
    const caster = new THREE.Raycaster();
    const aim = (): THREE.Ray => {
      const at = new THREE.Vector2((pointer.current.x / el.clientWidth) * 2 - 1, 1 - (pointer.current.y / el.clientHeight) * 2);
      caster.setFromCamera(at, f.camera());
      return caster.ray;
    };
    /** Five pixels, as a distance per unit of depth. */
    const reach = (): number => (10 * Math.tan((((f.camera() as THREE.PerspectiveCamera).fov ?? 50) * Math.PI) / 360)) / el.clientHeight;
    let pointing = 0;
    const point = (): void => {
      pointing = 0;
      const b = big.current;
      if (!b) return;
      const n = b.pickNode(aim());
      el.style.cursor = n ? 'pointer' : 'default';
      if ((n?.id ?? null) === hovered.current) return;
      hovered.current = n?.id ?? null;
      setTip(n ? { id: n.id, x: pointer.current.x, y: pointer.current.y, w: el.clientWidth, h: el.clientHeight } : null);
      refocus.current();
      paint.current();
    };
    const onMove = (ev: PointerEvent): void => {
      const r = el.getBoundingClientRect();
      pointer.current = { x: ev.clientX - r.left, y: ev.clientY - r.top };
      if (hovered.current) setTip((t) => (t ? { ...t, x: pointer.current.x, y: pointer.current.y } : t));
      if (big.current && !ev.buttons && !pointing) pointing = requestAnimationFrame(point);
    };
    let down = { x: 0, y: 0 };
    const onDown = (ev: PointerEvent): void => {
      down = { x: ev.clientX, y: ev.clientY };
    };
    const onUp = (ev: PointerEvent): void => {
      const b = big.current;
      const drag = Math.hypot(ev.clientX - down.x, ev.clientY - down.y);
      if (drag > 4) moved.current = true;
      if (!b || ev.button !== 0 || drag > 4) return;
      const r = el.getBoundingClientRect();
      pointer.current = { x: ev.clientX - r.left, y: ev.clientY - r.top };
      const ray = aim();
      const n = b.pickNode(ray);
      if (n) {
        const now = performance.now();
        const twice = lastClick.current.id === n.id && now - lastClick.current.at < DOUBLE_CLICK_MS;
        lastClick.current = { id: n.id, at: now };
        if (twice) state.current.onDive(n.id);
        else state.current.onSelect(n.id);
        return;
      }
      const l = b.pickLink(ray, reach());
      if (l) state.current.onSelectEdge(l);
      else state.current.onSelect(null);
    };
    const onLeave = (): void => {
      if (!big.current || !hovered.current) return;
      hovered.current = null;
      setTip(null);
      refocus.current();
      paint.current();
    };
    const onWheel = (): void => {
      moved.current = true;
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointerleave', onLeave);
    el.addEventListener('wheel', onWheel, { passive: true });
    let followed = 0;
    const follow = setInterval(() => {
      const b = big.current;
      if (!b) return;
      b.updateLabels(f.camera().position, focus.current.target === 1);
      const now = performance.now();
      if (state.current.growing && !moved.current && now - followed > FOLLOW_MS) {
        followed = now;
        fit.current(FOLLOW_MS);
      }
    }, 200);
    const resize = new ResizeObserver(() => f.width(el.clientWidth).height(el.clientHeight));
    resize.observe(el);
    const fc = focus.current;
    return () => {
      cancelAnimationFrame(fc.frame);
      cancelAnimationFrame(pointing);
      clearInterval(follow);
      resize.disconnect();
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointerleave', onLeave);
      el.removeEventListener('wheel', onWheel);
      layout.current?.dispose();
      layout.current = null;
      big.current?.dispose();
      big.current = null;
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
        if (old.label !== v.label || old.size !== v.size || old.color !== v.color) rebuild = true;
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
        nextLinks.set(e.id, { id: e.id, source: e.a, target: e.b, color: e.color, size: e.size });
      }
    }
    const changed =
      fresh.length > 0 || next.size !== prev.size || nextLinks.size !== links.current.size || [...nextLinks.keys()].some((k) => !links.current.has(k));
    for (const [id, l] of links.current) if (!nextLinks.has(id)) l.mat?.dispose();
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
    if (!next.size) {
      fitted.current = false;
      moved.current = false;
    }
    const wasBig = !!big.current;
    // A graph growing by itself will be large, so it is drawn as one from the start.
    const isBig = next.size > (wasBig ? SMALL : BIG) || (next.size > 0 && !!state.current.growing);
    if (isBig && !wasBig) {
      f.graphData({ nodes: [], links: [] });
      big.current = new BigGraph3D(styleOf(state.current));
      f.scene().add(big.current.group);
    } else if (!isBig && wasBig) {
      layout.current?.stop();
      big.current?.dispose();
      big.current = null;
    }
    const b = big.current;
    if (b && (changed || rebuild || !wasBig)) {
      const list = [...next.values()];
      const at = new Map(list.map((n, i) => [n.id, i]));
      const positions = new Float32Array(list.length * 3);
      list.forEach((n, i) => {
        const spread = (): number => (Math.random() - 0.5) * 80;
        n.x ??= spread();
        n.y ??= spread();
        n.z ??= spread();
        positions.set([n.x, n.y, n.z], i * 3);
      });
      const ls = [...nextLinks.values()];
      const ends = new Uint32Array(ls.length * 2);
      ls.forEach((l, i) => {
        ends[i * 2] = at.get(endId(l.source)) as number;
        ends[i * 2 + 1] = at.get(endId(l.target)) as number;
      });
      b.setData(list, ls, ends);
      if (changed || !wasBig) {
        setCounts({ nodes: next.size, edges: nextLinks.size, settled: false });
        layout.current?.start({
          dims: 3,
          positions,
          sizes: new Float32Array(0),
          fixed: new Uint8Array(0),
          links: ends,
          iterations: 160,
          perFrame: 3,
          alpha: state.current.growing ? 0.6 : 1
        });
      }
    } else if (!b && (changed || wasBig)) {
      const count = new Map<string, number>();
      for (const l of nextLinks.values()) for (const end of [endId(l.source), endId(l.target)]) count.set(end, (count.get(end) ?? 0) + 1);
      linkCount.current = count;
      f.graphData({ nodes: [...next.values()], links: [...nextLinks.values()] });
      setCounts({ nodes: next.size, edges: nextLinks.size, settled: false });
    } else if (rebuild) f.nodeThreeObject(f.nodeThreeObject());
    refocus.current();
    paint.current();
  }, [nodes, edges]);

  useEffect(() => {
    big.current?.setStyle(styleOf(state.current));
  }, [props.background, props.text, props.accent]);

  useEffect(() => {
    refocus.current();
    paint.current();
  }, [selected, selectedEdge, props.background, props.text, props.accent, props.highlight]);

  // Fly to a record: in front of it, a little way back, looking at it.
  useEffect(() => {
    const f = fg.current;
    if (!f || !flyTo) return;
    const t = setTimeout(() => {
      // A large graph: frame the two ends of a path, as it frames the whole graph.
      if (big.current && flyTo.also) {
        // The first fit, when the layout settles, must not take the view away again.
        fitted.current = true;
        // Extra room: the filter panel covers part of the graph.
        fit.current(900, new Set([flyTo.id, flyTo.also]), 2);
        return;
      }
      const a = byId.current.get(flyTo.id);
      if (!a || a.x === undefined) return;
      // With a second record (the two ends of a path), look at the middle from far enough to see both.
      const b = flyTo.also ? byId.current.get(flyTo.also) : undefined;
      const two = b && b.x !== undefined ? b : null;
      const n = two
        ? { x: ((a.x ?? 0) + (two.x ?? 0)) / 2, y: ((a.y ?? 0) + (two.y ?? 0)) / 2, z: ((a.z ?? 0) + (two.z ?? 0)) / 2 }
        : { x: a.x ?? 0, y: a.y ?? 0, z: a.z ?? 0 };
      if (two) {
        // From the side of the line between them, so neither hides the other.
        const u = new THREE.Vector3((two.x ?? 0) - (a.x ?? 0), (two.y ?? 0) - (a.y ?? 0), (two.z ?? 0) - (a.z ?? 0));
        const span = u.length();
        u.normalize();
        const out = new THREE.Vector3(n.x, n.y, n.z);
        if (out.lengthSq() < 1e-6) out.set(0, 0, 1);
        out.normalize();
        let side = out.clone().sub(u.clone().multiplyScalar(out.dot(u)));
        if (side.lengthSq() < 1e-4) side = new THREE.Vector3(0, 1, 0).cross(u);
        if (side.lengthSq() < 1e-4) side = new THREE.Vector3(1, 0, 0).cross(u);
        side.normalize().multiplyScalar(80 + 1.05 * span);
        f.cameraPosition({ x: n.x + side.x, y: n.y + side.y, z: n.z + side.z }, n, 900);
        return;
      }
      const d = Math.hypot(n.x, n.y, n.z) || 1;
      const ratio = 1 + 240 / d;
      f.cameraPosition({ x: n.x * ratio, y: n.y * ratio, z: n.z * ratio }, n, 900);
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
            if (big.current) fit.current(500, near ?? undefined);
            else fg.current?.zoomToFit(500, 40, near ? (n: N) => near.has(n.id) : undefined);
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

const styleOf = (p: RecordCanvasProps): { background: string; text: string; accent: string; font: string } => ({
  background: p.background,
  text: p.text,
  accent: p.accent,
  font: FONT
});

/** three.js colours take 0–1 channels. */
function rgb(c: string): [number, number, number] {
  const [r, g, b] = parseColor(c);
  return [r / 255, g / 255, b / 255];
}
