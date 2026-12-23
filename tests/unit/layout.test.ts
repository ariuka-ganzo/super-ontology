import { describe, expect, it } from 'vitest';
import { createLayout, separate, type LayoutJob } from '../../src/shared/explore/layoutCore';

/** A star of `n` records around the first, starting in a spiral as the 2D canvas places new records. */
function star(dims: 2 | 3, n: number, fixed: number[] = []): LayoutJob {
  const positions = new Float32Array(n * dims);
  const links = new Uint32Array((n - 1) * 2);
  for (let i = 1; i < n; i++) {
    positions[i * dims] = 30 * Math.sqrt(i + 1) * Math.cos(i * 2.39996);
    positions[i * dims + 1] = 30 * Math.sqrt(i + 1) * Math.sin(i * 2.39996);
    links[(i - 1) * 2 + 1] = i;
  }
  return {
    dims,
    positions,
    sizes: new Float32Array(n).fill(6),
    fixed: Uint8Array.from({ length: n }, (_, i) => (fixed.includes(i) ? 1 : 0)),
    links,
    iterations: 60,
    perFrame: 15
  };
}

function settle(job: LayoutJob): Float32Array {
  const l = createLayout(job);
  for (let i = 0; i < job.iterations; i++) l.step();
  l.finish();
  return l.read();
}

describe('graph layout', () => {
  it('leaves room between records in 2D, in small graphs and in large ones', () => {
    // Above 800 records distant ones are grouped rather than compared one by one.
    for (const n of [40, 1200]) {
      const p = settle(star(2, n));
      expect(p.every(Number.isFinite)).toBe(true);
      let overlapping = 0;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (Math.hypot(p[i * 2] - p[j * 2], p[i * 2 + 1] - p[j * 2 + 1]) < 12) overlapping++;
      expect(overlapping).toBeLessThan(n * 0.05);
    }
  });

  it('keeps fixed records where they are while the rest settle', () => {
    const job = star(2, 30, [0, 1, 2]);
    const l = createLayout(job);
    for (let i = 0; i < 30; i++) l.step();
    const p = l.read();
    expect([...p.slice(0, 6)]).toEqual([...job.positions.slice(0, 6)]);
    expect([...p.slice(6)]).not.toEqual([...job.positions.slice(6)]);
  });

  it('spreads records out in 3D', () => {
    const p = settle(star(3, 200));
    expect(p.every(Number.isFinite)).toBe(true);
    for (const d of [0, 1]) expect(Math.max(...p.filter((_, i) => i % 3 === d))).toBeGreaterThan(20);
  });

  it('separates records on the same spot, and leaves distant ones alone', () => {
    const pos = new Float32Array([0, 0, 0, 0, 5000, 5000]);
    separate(pos, new Float32Array([6, 6, 6]));
    expect(Math.hypot(pos[0] - pos[2], pos[1] - pos[3])).toBeGreaterThan(20);
    expect([pos[4], pos[5]]).toEqual([5000, 5000]);
  });
});
