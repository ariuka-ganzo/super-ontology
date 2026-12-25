import { describe, expect, it } from 'vitest';
import { createLayout, linkDistance } from '@shared/explore/layoutCore';

/** Runs the large-graph 3D layout as the app runs it, from a small random cloud. */
function lay(n: number, links: number[]): Float32Array {
  const positions = new Float32Array(n * 3);
  let seed = 7;
  for (let i = 0; i < positions.length; i++) positions[i] = ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 80;
  const layout = createLayout({
    dims: 3,
    positions,
    sizes: new Float32Array(0),
    fixed: new Uint8Array(0),
    links: Uint32Array.from(links),
    iterations: 160,
    perFrame: 3
  });
  for (let i = 0; i < 160; i++) layout.step();
  layout.finish();
  return layout.read();
}

/** Offices linked in a row, each with `perHub` employees. Offices come first. */
function offices(hubs: number, perHub: number): number[] {
  const links: number[] = [];
  for (let h = 1; h < hubs; h++) links.push(h - 1, h);
  for (let h = 0; h < hubs; h++) for (let k = 0; k < perHub; k++) links.push(h, hubs + h * perHub + k);
  return links;
}

/** Employees each linked to one of 6 offices, 12 departments and 20 job titles. */
function crossed(people: number): { n: number; links: number[] } {
  const groups = [6, 12, 20];
  const hubs = groups.reduce((a, b) => a + b, 0);
  const links: number[] = [];
  let seed = 11;
  for (let p = 0; p < people; p++) {
    let base = 0;
    for (const g of groups) {
      links.push(base + ((seed = (seed * 16807) % 2147483647) % g), hubs + p);
      base += g;
    }
  }
  return { n: hubs + people, links };
}

const dist = (pos: Float32Array, i: number, j: number): number =>
  Math.hypot(pos[i * 3] - pos[j * 3], pos[i * 3 + 1] - pos[j * 3 + 1], pos[i * 3 + 2] - pos[j * 3 + 2]);

/** The median distance from a record to its nearest neighbour. */
function nearest(pos: Float32Array, n: number): number {
  const d: number[] = [];
  for (let i = 0; i < n; i++) {
    let best = Infinity;
    for (let j = 0; j < n; j++) if (i !== j) best = Math.min(best, dist(pos, i, j));
    d.push(best);
  }
  return d.sort((a, b) => a - b)[Math.floor(n / 2)];
}

// Records in the large 3D graph are about 10 units across. Before, an office's employees all sat 38
// units from it, so hundreds of them were packed about 20 apart and a big graph drew as a solid ball.
describe('3D layout of large graphs', () => {
  it('gives a hub with many records a bigger shell, and two linked hubs room for both', () => {
    expect(linkDistance(1, 1)).toBe(38);
    expect(linkDistance(1, 301)).toBeCloseTo(38 + 11 * Math.sqrt(300));
    expect(linkDistance(301, 301)).toBeCloseTo(38 + 22 * Math.sqrt(300));
  });

  it('spreads the employees of busy offices out', () => {
    const pos = lay(6 + 6 * 300, offices(6, 300));
    expect(nearest(pos, 6 + 6 * 300)).toBeGreaterThan(40);
    // Every employee stays nearer its own office than any other.
    for (let h = 0; h < 6; h++)
      for (let k = 0; k < 300; k += 7) {
        const i = 6 + h * 300 + k;
        for (let o = 0; o < 6; o++) if (o !== h) expect(dist(pos, i, h)).toBeLessThan(dist(pos, i, o));
      }
  }, 60_000);

  it('spreads out records linked to several hubs at once', () => {
    const { n, links } = crossed(1500);
    // About 19 with the old layout.
    expect(nearest(lay(n, links), n)).toBeGreaterThan(28);
  }, 60_000);
});
