// Draws a large records graph in 3D. The 3D library makes several objects per record and per link
// and rebuilds every curved link on every step, which freezes the window from a few hundred records.
// Here all records are one instanced mesh and all links one set of lines, whatever their number.
// Only the names worth reading are drawn: the most linked records, those near the camera, and the focus.
import * as THREE from 'three';
import SpriteText from 'three-spritetext';
import { flatten, parseColor, withAlpha } from '@shared/color';

export interface BigNode {
  id: string;
  label: string;
  color: string;
  size: number;
  x?: number;
  y?: number;
  z?: number;
}

export interface BigLink {
  id: string;
  color: string;
}

export interface BigStyle {
  background: string;
  text: string;
  accent: string;
  font: string;
}

export interface BigFocus {
  chosen(id: string): boolean;
  selected: string | null;
  selectedEdge: string | null;
  highlight: { nodes: Set<string>; edges: Set<string> } | null;
  near: Set<string> | null;
  nearLinks: Set<string> | null;
  /** How far the focus has faded in, 0 to 1. */
  k: number;
}

const FILTER_FADE = 0.88;
const TOP_LABELS = 16;
const NEAR_LABELS = 50;
const FOCUS_LABELS = 60;
const FOCUS_LINKS = 200;
/** Names appear on records closer to the camera than this. */
const LABEL_DISTANCE = 260;
/** Height of a name, and the least it takes of the distance to it, so the main names read from afar. */
const LABEL_HEIGHT = 2.8;
const LABEL_SHARE = 0.013;
/** Radius of a record. The camera stands further back from a larger graph, so its records are drawn larger. */
const radiusOf = (size: number, count: number): number => 0.36 * size * Math.min(2.2, 1 + count / 4000);
/** Above this many records each is only a few pixels wide: rounder spheres would cost and not show. */
const COARSE = 1500;

const channels = (c: string): [number, number, number] => {
  const [r, g, b] = parseColor(c);
  return [r / 255, g / 255, b / 255];
};

export class BigGraph3D {
  readonly group = new THREE.Group();
  nodes: BigNode[] = [];
  private links: BigLink[] = [];
  /** Two node indexes per link. */
  private ends: Uint32Array = new Uint32Array(0);
  private pos: Float32Array = new Float32Array(0);
  private radii = new Float32Array(0);
  private nodeColors = new Float32Array(0);
  private linkColors = new Float32Array(0);
  private linkStrong = new Float32Array(0);
  private index = new Map<string, number>();
  private top: string[] = [];
  private focusIds: string[] = [];
  private readonly sphere = new THREE.IcosahedronGeometry(1, 2);
  private readonly coarse = new THREE.IcosahedronGeometry(1, 1);
  private readonly material = new THREE.MeshLambertMaterial();
  private mesh: THREE.InstancedMesh;
  private readonly lines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly halo: THREE.Mesh<THREE.IcosahedronGeometry, THREE.MeshBasicMaterial>;
  private haloId: string | null = null;
  private readonly labels = new Map<string, SpriteText>();

  constructor(private style: BigStyle) {
    this.mesh = this.makeMesh(1024);
    this.lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
    this.lines.frustumCulled = false;
    this.halo = new THREE.Mesh(this.sphere, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.3, depthWrite: false }));
    this.halo.visible = false;
    this.group.add(this.mesh, this.lines, this.halo);
  }

  private makeMesh(capacity: number): THREE.InstancedMesh {
    const m = new THREE.InstancedMesh(this.sphere, this.material, capacity);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    m.frustumCulled = false;
    m.count = 0;
    return m;
  }

  setStyle(style: BigStyle): void {
    if (style.text !== this.style.text || style.background !== this.style.background) this.clearLabels();
    this.style = style;
    this.colour();
  }

  /** The graph to draw. `ends` holds two node indexes per link. */
  setData(nodes: BigNode[], links: BigLink[], ends: Uint32Array): void {
    this.nodes = nodes;
    this.links = links;
    this.ends = ends;
    const n = nodes.length;
    if (n > this.mesh.instanceMatrix.count) {
      this.group.remove(this.mesh);
      this.mesh.dispose();
      this.mesh = this.makeMesh(Math.max(n, this.mesh.instanceMatrix.count * 2));
      this.group.add(this.mesh);
    }
    this.mesh.geometry = n > COARSE ? this.coarse : this.sphere;
    this.mesh.count = n;
    this.index = new Map(nodes.map((x, i) => [x.id, i]));
    this.pos = new Float32Array(n * 3);
    this.radii = new Float32Array(n);
    nodes.forEach((x, i) => {
      this.pos[i * 3] = x.x ?? 0;
      this.pos[i * 3 + 1] = x.y ?? 0;
      this.pos[i * 3 + 2] = x.z ?? 0;
      this.radii[i] = radiusOf(x.size, n);
      const label = this.labels.get(x.id);
      if (label && label.text !== x.label) this.dropLabel(x.id);
    });
    for (const id of [...this.labels.keys()]) if (!this.index.has(id)) this.dropLabel(id);
    this.top = [...nodes]
      .sort((a, b) => b.size - a.size)
      .slice(0, TOP_LABELS)
      .map((x) => x.id);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(links.length * 6), 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(links.length * 8), 4));
    this.lines.geometry.dispose();
    this.lines.geometry = geometry;
    this.colour();
    this.draw();
  }

  private colour(): void {
    this.nodeColors = new Float32Array(this.nodes.length * 3);
    this.nodes.forEach((x, i) => this.nodeColors.set(channels(x.color), i * 3));
    this.linkColors = new Float32Array(this.links.length * 3);
    this.linkStrong = new Float32Array(this.links.length * 3);
    this.links.forEach((l, i) => {
      this.linkColors.set(channels(flatten(l.color, this.style.background)), i * 3);
      this.linkStrong.set(channels(withAlpha(l.color, 1)), i * 3);
    });
  }

  /** Moves the records (three numbers each, in the order given to setData). */
  place(positions: Float32Array): void {
    this.pos = positions;
    this.nodes.forEach((x, i) => {
      x.x = positions[i * 3];
      x.y = positions[i * 3 + 1];
      x.z = positions[i * 3 + 2];
    });
    this.draw();
  }

  private draw(): void {
    const m = this.mesh.instanceMatrix.array;
    const p = this.pos;
    for (let i = 0; i < this.nodes.length; i++) {
      const j = i * 16;
      m[j] = m[j + 5] = m[j + 10] = this.radii[i];
      m[j + 12] = p[i * 3];
      m[j + 13] = p[i * 3 + 1];
      m[j + 14] = p[i * 3 + 2];
      m[j + 15] = 1;
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    const at = this.lines.geometry.getAttribute('position') as THREE.BufferAttribute;
    const l = at.array;
    for (let i = 0; i < this.ends.length; i++) {
      const e = this.ends[i] * 3;
      l[i * 3] = p[e];
      l[i * 3 + 1] = p[e + 1];
      l[i * 3 + 2] = p[e + 2];
    }
    at.needsUpdate = true;
    for (const [id, s] of this.labels) this.placeLabel(id, s);
    this.placeHalo();
  }

  private placeLabel(id: string, s: SpriteText): void {
    const i = this.index.get(id);
    if (i !== undefined) s.position.set(this.pos[i * 3], this.pos[i * 3 + 1] + this.radii[i] + 3, this.pos[i * 3 + 2]);
  }

  private placeHalo(): void {
    const i = this.haloId ? this.index.get(this.haloId) : undefined;
    this.halo.visible = i !== undefined;
    if (i === undefined) return;
    this.halo.position.set(this.pos[i * 3], this.pos[i * 3 + 1], this.pos[i * 3 + 2]);
    this.halo.scale.setScalar(this.radii[i] * 1.65);
  }

  /** Colours everything for the current focus and filters. */
  paint(f: BigFocus): void {
    const bg = channels(this.style.background);
    const accent = channels(this.style.accent);
    const colors = this.mesh.instanceColor as THREE.InstancedBufferAttribute;
    const nc = colors.array;
    this.haloId = null;
    this.nodes.forEach((x, i) => {
      const chosen = f.chosen(x.id);
      if (chosen && (this.haloId === null || x.id !== f.selected)) this.haloId = x.id;
      const fade = 0.94 * Math.max(f.highlight && !chosen && !f.highlight.nodes.has(x.id) ? FILTER_FADE : 0, f.near && !f.near.has(x.id) ? f.k : 0);
      for (let c = 0; c < 3; c++) nc[i * 3 + c] = this.nodeColors[i * 3 + c] + (bg[c] - this.nodeColors[i * 3 + c]) * fade;
    });
    colors.needsUpdate = true;
    if (this.haloId)
      this.halo.material.color.setRGB(...(this.haloId === f.selected ? accent : channels(this.nodes[this.index.get(this.haloId) as number].color)));
    this.placeHalo();

    const at = this.lines.geometry.getAttribute('color') as THREE.BufferAttribute;
    const lc = at.array;
    // The more links, the fainter each: thousands of solid lines would hide the records behind them.
    const alpha = Math.min(0.9, Math.max(0.16, 900 / Math.max(1, this.links.length)));
    // A few links lit by the filters (a path between two records) are drawn solid, so they stand out.
    const litAlpha = f.highlight && f.highlight.edges.size <= FOCUS_LINKS ? 1 : alpha;
    this.links.forEach((l, i) => {
      const inFocus = !!f.nearLinks?.has(l.id);
      const out = !!f.highlight && l.id !== f.selectedEdge && !f.highlight.edges.has(l.id);
      const fade = Math.max(out ? FILTER_FADE : 0, f.near && !inFocus ? 0.97 * f.k : 0);
      for (let c = 0; c < 3; c++) {
        const base = this.linkColors[i * 3 + c];
        const to = fade ? bg[c] : l.id === f.selectedEdge ? accent[c] : this.linkStrong[i * 3 + c];
        const v = base + (to - base) * (fade || (inFocus ? f.k : 0));
        lc[i * 8 + c] = lc[i * 8 + 4 + c] = v;
      }
      const a = f.highlight && !out ? litAlpha : alpha;
      lc[i * 8 + 3] = lc[i * 8 + 7] = inFocus ? a + (1 - a) * f.k : a * (1 - fade);
    });
    at.needsUpdate = true;
    const lit = f.near ?? (f.highlight && f.highlight.nodes.size <= FOCUS_LABELS ? f.highlight.nodes : null);
    this.focusIds = lit ? [...lit].slice(0, FOCUS_LABELS) : [];
  }

  /** Chooses which names to draw from where the camera is. */
  updateLabels(camera: THREE.Vector3, focused: boolean): void {
    const want = new Set(focused || this.focusIds.length ? this.focusIds : this.top);
    if (!focused) {
      const near: { id: string; d: number }[] = [];
      for (let i = 0; i < this.nodes.length; i++) {
        const d = Math.hypot(this.pos[i * 3] - camera.x, this.pos[i * 3 + 1] - camera.y, this.pos[i * 3 + 2] - camera.z);
        if (d < LABEL_DISTANCE) near.push({ id: this.nodes[i].id, d });
      }
      near.sort((a, b) => a.d - b.d);
      for (const x of near.slice(0, NEAR_LABELS)) want.add(x.id);
    }
    for (const id of [...this.labels.keys()]) if (!want.has(id)) this.dropLabel(id);
    for (const id of want) {
      const i = this.index.get(id);
      if (i === undefined || this.labels.has(id)) continue;
      const s = new SpriteText(this.nodes[i].label, LABEL_HEIGHT, this.style.text);
      s.fontFace = this.style.font;
      s.fontWeight = '600';
      s.strokeWidth = 0.6;
      s.strokeColor = this.style.background;
      s.material.depthWrite = false;
      s.material.transparent = true;
      this.placeLabel(id, s);
      this.labels.set(id, s);
      s.userData['scale'] = s.scale.clone();
      this.group.add(s);
    }
    for (const s of this.labels.values()) {
      const k = Math.max(1, (s.position.distanceTo(camera) * LABEL_SHARE) / LABEL_HEIGHT);
      s.scale.copy(s.userData['scale'] as THREE.Vector3).multiplyScalar(k);
      // Names drawn large stand for the whole graph, so records in front do not cover them.
      s.material.depthTest = k < 1.5;
      s.renderOrder = k < 1.5 ? 0 : 1;
    }
  }

  private dropLabel(id: string): void {
    const s = this.labels.get(id);
    if (!s) return;
    this.group.remove(s);
    s.material.map?.dispose();
    s.material.dispose();
    this.labels.delete(id);
  }

  private clearLabels(): void {
    for (const id of [...this.labels.keys()]) this.dropLabel(id);
  }

  /** The record under a ray, nearest first. */
  pickNode(ray: THREE.Ray): BigNode | null {
    let best: BigNode | null = null;
    let bestAt = Infinity;
    const { origin: o, direction: d } = ray;
    for (let i = 0; i < this.nodes.length; i++) {
      const x = this.pos[i * 3] - o.x;
      const y = this.pos[i * 3 + 1] - o.y;
      const z = this.pos[i * 3 + 2] - o.z;
      const t = x * d.x + y * d.y + z * d.z;
      if (t <= 0 || t >= bestAt) continue;
      const r = this.radii[i] * 1.15;
      if (x * x + y * y + z * z - t * t <= r * r) {
        best = this.nodes[i];
        bestAt = t;
      }
    }
    return best;
  }

  /** The link closest to a ray, within `slope` of it (distance from the ray per unit of depth). */
  pickLink(ray: THREE.Ray, slope: number): string | null {
    let best: string | null = null;
    let bestAt = slope;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const on = new THREE.Vector3();
    for (let i = 0; i < this.links.length; i++) {
      a.fromArray(this.pos, this.ends[i * 2] * 3);
      b.fromArray(this.pos, this.ends[i * 2 + 1] * 3);
      const d = Math.sqrt(ray.distanceSqToSegment(a, b, on));
      const s = d / Math.max(1, on.distanceTo(ray.origin));
      if (s < bestAt) {
        bestAt = s;
        best = this.links[i].id;
      }
    }
    return best;
  }

  /** The middle and the reach of some records (all by default). */
  bounds(only?: (id: string) => boolean): { center: THREE.Vector3; radius: number } | null {
    const v = new THREE.Vector3();
    const center = new THREE.Vector3();
    const ids: number[] = [];
    this.nodes.forEach((x, i) => {
      if (only && !only(x.id)) return;
      ids.push(i);
      center.add(v.fromArray(this.pos, i * 3));
    });
    if (!ids.length) return null;
    center.divideScalar(ids.length);
    const reach = ids.map((i) => v.fromArray(this.pos, i * 3).distanceTo(center)).sort((a, b) => a - b);
    // A few stragglers far out do not make everything else small.
    return { center, radius: Math.max(20, reach[Math.floor((reach.length - 1) * 0.99)]) };
  }
  dispose(): void {
    this.clearLabels();
    this.mesh.dispose();
    this.sphere.dispose();
    this.coarse.dispose();
    this.material.dispose();
    this.lines.geometry.dispose();
    this.lines.material.dispose();
    this.halo.material.dispose();
    this.group.removeFromParent();
  }
}
