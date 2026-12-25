// The layout packages' parts that ship without types.
declare module 'graphology-layout-forceatlas2/iterate' {
  /** One ForceAtlas2 iteration, in place: 10 numbers per node, 3 per edge. */
  export default function iterate(options: Record<string, number | boolean>, nodes: Float32Array, edges: Float32Array): unknown;
}

declare module 'd3-force-3d' {
  export interface SimNode {
    index?: number;
    x?: number;
    y?: number;
    z?: number;
  }
  export interface Force {
    (alpha: number): void;
    strength(v: number): this;
    distance(v: number | ((link: unknown, i: number) => number)): this;
    theta(v: number): this;
  }
  export interface Simulation {
    force(name: string, f: Force): this;
    alpha(v: number): this;
    stop(): this;
    tick(): this;
  }
  export function forceSimulation(nodes: SimNode[], dimensions: number): Simulation;
  export function forceManyBody(): Force;
  export function forceLink(links: { source: number; target: number }[]): Force;
  export function forceCenter(): Force;
}
