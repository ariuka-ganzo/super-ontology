// Small colour helpers for the graph: parse #rgb, #rrggbb, #rrggbbaa and rgb()/rgba(), mix, and set alpha.

export type Rgba = [number, number, number, number];

const cache = new Map<string, Rgba>();

export function parseColor(c: string): Rgba {
  const hit = cache.get(c);
  if (hit) return hit;
  let out: Rgba = [128, 128, 128, 1];
  const s = c.trim();
  if (s.startsWith('#')) {
    let h = s.slice(1);
    if (h.length === 3 || h.length === 4)
      h = h
        .split('')
        .map((x) => x + x)
        .join('');
    const n = (i: number): number => parseInt(h.slice(i, i + 2), 16);
    out = [n(0), n(2), n(4), h.length >= 8 ? n(6) / 255 : 1];
  } else {
    const m = s.match(/rgba?\(([^)]+)\)/);
    if (m) {
      const p = m[1]
        .split(/[\s,/]+/)
        .filter(Boolean)
        .map(Number);
      out = [p[0] ?? 128, p[1] ?? 128, p[2] ?? 128, p[3] ?? 1];
    }
  }
  if (cache.size > 2000) cache.clear();
  cache.set(c, out);
  return out;
}

export function rgba([r, g, b, a]: Rgba): string {
  return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${Math.round(a * 1000) / 1000})`;
}

/** `a` moved towards `b` by `k` (0 to 1), alpha included. */
export function mix(a: string, b: string, k: number): string {
  const x = parseColor(a);
  const y = parseColor(b);
  return rgba([0, 1, 2, 3].map((i) => x[i] + (y[i] - x[i]) * k) as Rgba);
}

/** Solid colours by background and colour: a graph asks for the same few for every link in every frame. */
const flattened = new Map<string, Map<string, string>>();

/** The solid colour a translucent `c` shows over the solid `background`. */
export function flatten(c: string, background: string): string {
  let over = flattened.get(background);
  if (!over) flattened.set(background, (over = new Map()));
  const hit = over.get(c);
  if (hit) return hit;
  const x = parseColor(c);
  const b = parseColor(background);
  const out = rgba([0, 1, 2].map((i) => b[i] + (x[i] - b[i]) * x[3]).concat(1) as Rgba);
  if (over.size > 2000) over.clear();
  over.set(c, out);
  return out;
}

/** The colour with alpha set to `a`. */
export function withAlpha(c: string, a: number): string {
  const x = parseColor(c);
  return rgba([x[0], x[1], x[2], a]);
}
