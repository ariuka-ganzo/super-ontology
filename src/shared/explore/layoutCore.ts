// The force layouts behind the records graph, on plain arrays so they can run in a worker
// (src/renderer/src/explore/layout.worker.ts): ForceAtlas2 for 2D, the d3 simulation for 3D.
import iterate from 'graphology-layout-forceatlas2/iterate';
import { forceCenter, forceLink, forceManyBody, forceSimulation, type SimNode } from 'd3-force-3d';

export interface LayoutJob {
  dims: 2 | 3;
  /** `dims` numbers per node. */
  positions: Float32Array;
  /** Radius per node (2D only: overlapping nodes are pushed apart at the end). */
  sizes: Float32Array;
  /** 1 for nodes that stay where they are (2D only). */
  fixed: Uint8Array;
  /** Two node indexes per link. */
  links: Uint32Array;
  iterations: number;
  /** Iterations between two pictures at most, so small graphs are seen to settle rather than jump. */
  perFrame: number;
  /** How hot the 3D simulation starts (1 for a new graph). */
  alpha?: number;
}

export interface Layout {
  step(): void;
  /** Called once after the last step. */
  finish(): void;
  /** A copy of the positions. */
  read(): Float32Array;
}

/** Above this many nodes, distant ones are treated as groups (Barnes-Hut) instead of comparing every pair. */
const GROUPED = 800;
const PPN = 10;

export function createLayout(job: LayoutJob): Layout {
  return job.dims === 2 ? flat(job) : spatial(job);
}

function flat(job: LayoutJob): Layout {
  const n = job.sizes.length;
  const nodes = new Float32Array(n * PPN);
  for (let i = 0; i < n; i++) {
    const j = i * PPN;
    nodes[j] = job.positions[i * 2];
    nodes[j + 1] = job.positions[i * 2 + 1];
    nodes[j + 6] = 1; // mass: 1 + links
    nodes[j + 7] = 1; // convergence
    nodes[j + 8] = job.sizes[i];
    nodes[j + 9] = job.fixed[i];
  }
  const m = job.links.length / 2;
  const edges = new Float32Array(m * 3);
  for (let i = 0; i < m; i++) {
    const a = job.links[i * 2] * PPN;
    const b = job.links[i * 2 + 1] * PPN;
    nodes[a + 6]++;
    nodes[b + 6]++;
    edges[i * 3] = a;
    edges[i * 3 + 1] = b;
    edges[i * 3 + 2] = 1;
  }
  const settings = {
    linLogMode: false,
    outboundAttractionDistribution: false,
    adjustSizes: true,
    edgeWeightInfluence: 1,
    scalingRatio: 10,
    strongGravityMode: true,
    gravity: 0.6,
    slowDown: 4,
    barnesHutOptimize: n > GROUPED,
    barnesHutTheta: 0.5
  };
  const read = (): Float32Array => {
    const out = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      out[i * 2] = nodes[i * PPN];
      out[i * 2 + 1] = nodes[i * PPN + 1];
    }
    return out;
  };
  return {
    step: () => void iterate(settings, nodes, edges),
    finish: () => {
      const pos = read();
      // A crowded large graph takes more passes to open up.
      separate(pos, job.sizes, n > GROUPED ? 80 : 24);
      for (let i = 0; i < n; i++) {
        nodes[i * PPN] = pos[i * 2];
        nodes[i * PPN + 1] = pos[i * 2 + 1];
      }
    },
    read
  };
}

/**
 * Pushes apart nodes that still overlap once the layout has run, leaving room for a label's height.
 * Nodes are sorted into a grid, so each is compared with its surroundings rather than with every other.
 */
export function separate(pos: Float32Array, sizes: Float32Array, passes = 24): void {
  const n = sizes.length;
  let largest = 0;
  for (const s of sizes) largest = Math.max(largest, s);
  const cell = largest * 2.5 + 6;
  const cx = new Int32Array(n);
  const cy = new Int32Array(n);
  for (let pass = 0; pass < passes; pass++) {
    const grid = new Map<number, number[]>();
    // Unique for any cell within a million cells of the middle.
    const key = (x: number, y: number): number => (x + 1_000_000) * 2_097_152 + (y + 1_000_000);
    for (let i = 0; i < n; i++) {
      cx[i] = Math.floor(pos[i * 2] / cell);
      cy[i] = Math.floor(pos[i * 2 + 1] / cell);
      const k = key(cx[i], cy[i]);
      const list = grid.get(k);
      if (list) list.push(i);
      else grid.set(k, [i]);
    }
    let moved = false;
    for (let i = 0; i < n; i++)
      for (let gx = cx[i] - 1; gx <= cx[i] + 1; gx++)
        for (let gy = cy[i] - 1; gy <= cy[i] + 1; gy++)
          for (const j of grid.get(key(gx, gy)) ?? []) {
            if (j <= i) continue;
            const min = (sizes[i] + sizes[j]) * 1.25 + 6;
            let dx = pos[j * 2] - pos[i * 2];
            let dy = pos[j * 2 + 1] - pos[i * 2 + 1];
            let dist = Math.hypot(dx, dy);
            if (dist >= min - 1e-3) continue;
            if (dist < 1e-6) {
              dx = Math.cos(i + j);
              dy = Math.sin(i + j);
              dist = 1;
            }
            const push = (min - dist) / 2 / dist;
            pos[i * 2] -= dx * push;
            pos[i * 2 + 1] -= dy * push;
            pos[j * 2] += dx * push;
            pos[j * 2 + 1] += dy * push;
            moved = true;
          }
    if (!moved) break;
  }
}

/**
 * How long a 3D link is. The records linked to a hub (the employees of an office, say) sit on a shell
 * around it, which grows with their number to keep the same room between them: a sphere's surface
 * grows with the square of its radius. A link between two hubs is as long as both shells, so their
 * records do not sink into each other.
 */
export function linkDistance(degreeA: number, degreeB: number): number {
  const shell = (d: number): number => 11 * Math.sqrt(Math.max(0, d - 1));
  return 38 + shell(degreeA) + shell(degreeB);
}

/** Links per node, from pairs of node indexes. */
export function degrees(n: number, links: ArrayLike<number>): Uint32Array {
  const deg = new Uint32Array(n);
  for (let i = 0; i < links.length; i++) deg[links[i]]++;
  return deg;
}

function spatial(job: LayoutJob): Layout {
  const n = job.positions.length / 3;
  const nodes: SimNode[] = Array.from({ length: n }, (_, i) => ({ x: job.positions[i * 3], y: job.positions[i * 3 + 1], z: job.positions[i * 3 + 2] }));
  const links = Array.from({ length: job.links.length / 2 }, (_, i) => ({ source: job.links[i * 2], target: job.links[i * 2 + 1] }));
  const deg = degrees(n, job.links);
  const sim = forceSimulation(nodes, 3)
    .stop()
    .force(
      'link',
      forceLink(links).distance((_: unknown, i: number) => linkDistance(deg[job.links[i * 2]], deg[job.links[i * 2 + 1]]))
    )
    .force(
      'charge',
      forceManyBody()
        // Records push each other apart harder than in a small graph: a ball of a thousand records
        // shows on screen as a disc, and only wider gaps leave room to see between them.
        .strength(-140)
        .theta(n > GROUPED ? 1.2 : 0.9)
    )
    .force('center', forceCenter())
    .alpha(job.alpha ?? 1);
  return {
    step: () => void sim.tick(),
    finish: () => undefined,
    read: () => {
      const out = new Float32Array(n * 3);
      nodes.forEach((p, i) => {
        out[i * 3] = p.x ?? 0;
        out[i * 3 + 1] = p.y ?? 0;
        out[i * 3 + 2] = p.z ?? 0;
      });
      return out;
    }
  };
}
