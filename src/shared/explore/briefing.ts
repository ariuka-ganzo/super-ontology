// A written briefing for an Explore graph: what happened, what drove it, and what to look at. It is
// worked out from the graph and its insights on this computer, with no AI service, so every sentence
// can be traced to numbers in the graph. See docs/EXPLORE.md.
import type { GNode, GraphData } from './graph';
import { pct, type Insight, type Labels } from './insights';

export interface BriefItem {
  text: string;
  /** Nodes to show when the sentence is clicked. */
  nodes: string[];
  /** The insight the sentence comes from, if any. */
  insight?: string;
}

export interface Briefing {
  headline: string;
  sections: { title: string; items: BriefItem[] }[];
}

export interface BriefingContext {
  /** What is measured, as the subject of a sentence: "Sales", "The number of rows". */
  measure: string;
  /** The window, for example "in Oct–Dec 2024". Empty when there is no timeline. */
  window: string;
  /** The window before, for example "the 3 months before". */
  previous: string;
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The field whose values explain most of the change in the total: the one where the two largest moves
 * in the direction of the total add up to the biggest part of it. Null when no field explains a third.
 */
function driverField(g: GraphData, dT: number): number | null {
  let best: number | null = null;
  let bestScore = 0.3;
  for (let f = 0; f < g.core; f++) {
    const moves = g.nodes
      .filter((n) => n.field === f && n.mPrev !== undefined)
      .map((n) => n.m - (n.mPrev as number))
      .filter((d) => Math.sign(d) === Math.sign(dT))
      .sort((a, b) => Math.abs(b) - Math.abs(a));
    const score = (Math.abs(moves[0] ?? 0) + Math.abs(moves[1] ?? 0)) / Math.abs(dT);
    if (score > bestScore) {
      bestScore = score;
      best = f;
    }
  }
  return best;
}

/** The briefing for a graph of the exploration's own fields (see coreGraph) and its insights. */
export function makeBriefing(g: GraphData, insights: Insight[], L: Labels, ctx: BriefingContext): Briefing {
  const T = g.total;
  const Tp = g.totalPrev;
  const when = ctx.window ? ` ${ctx.window}` : '';
  let headline: string;
  if (Tp !== undefined) {
    const d = T - Tp;
    const change = Tp > 0 ? (Math.abs(d) < Tp * 0.005 ? 'about the same as' : `${d > 0 ? 'up' : 'down'} ${pct(Math.abs(d) / Tp)} on`) : 'against nothing in';
    headline = `${ctx.measure} was ${L.amount(T)}${when}, ${change} ${ctx.previous} (${L.amount(Tp)}).`;
  } else headline = `${ctx.measure} was ${L.amount(T)}${when}.`;

  const sections: Briefing['sections'] = [];
  const used = new Set<string>();

  // What drove the change: the largest moves in the field that explains most of it.
  if (Tp !== undefined && Math.abs(T - Tp) >= Math.max(1e-9, Math.abs(Tp) * 0.005)) {
    const dT = T - Tp;
    const f = driverField(g, dT);
    if (f !== null) {
      const nodes = g.nodes.filter((n) => n.field === f && n.mPrev !== undefined);
      const delta = (n: GNode): number => n.m - (n.mPrev as number);
      const along = nodes.filter((n) => Math.sign(delta(n)) === Math.sign(dT)).sort((a, b) => Math.abs(delta(b)) - Math.abs(delta(a)));
      const against = nodes.filter((n) => Math.sign(delta(n)) === -Math.sign(dT)).sort((a, b) => Math.abs(delta(b)) - Math.abs(delta(a)));
      const items: BriefItem[] = [];
      along.slice(0, 2).forEach((n, k) => {
        if (k > 0 && Math.abs(delta(n)) < Math.abs(dT) * 0.15) return;
        const d = delta(n);
        items.push({
          text: `${k === 0 ? `By ${L.field(f)}, ` : ''}${L.node(n)} ${d > 0 ? 'grew' : 'fell'} by ${L.amount(Math.abs(d))} (${L.amount(n.mPrev as number)} → ${L.amount(n.m)}), ${pct(Math.abs(d) / Math.abs(dT))} of the ${dT > 0 ? 'rise' : 'fall'}.`,
          nodes: [n.id]
        });
        used.add(`mv:${n.id}`);
      });
      const o = against[0];
      if (o && Math.abs(delta(o)) >= Math.abs(dT) * 0.15)
        items.push({ text: `Partly offset by ${L.node(o)}, which ${delta(o) > 0 ? 'grew' : 'fell'} by ${L.amount(Math.abs(delta(o)))}.`, nodes: [o.id] });
      sections.push({ title: 'What drove it', items });
    }
  }

  const pick = (kinds: Insight['kind'][], n: number): BriefItem[] =>
    insights
      .filter((i) => kinds.includes(i.kind) && !used.has(i.id))
      .slice(0, n)
      .map((i) => {
        used.add(i.id);
        return { text: `${cap(i.title)}.`, nodes: i.nodes, insight: i.id };
      });

  const relations = pick(['hiddenLink', 'avoidedPair', 'shiftingLink'], 3);
  if (relations.length) sections.push({ title: 'Relationships', items: relations });
  const movers = Tp !== undefined && !sections.length ? pick(['mover'], 2) : [];
  const watch = [...movers, ...pick(['spike', 'outlier', 'concentration'], 3 - movers.length)];
  if (watch.length) sections.push({ title: 'Worth a look', items: watch });
  if (!sections.length)
    sections.push({ title: 'Nothing unusual', items: [{ text: 'Nothing stands out in this period. Try a longer window or more values.', nodes: [] }] });
  return { headline, sections };
}

/** The briefing as plain text, to paste into an email or a document. */
export function briefingText(b: Briefing): string {
  return [b.headline, ...b.sections.map((s) => `\n${s.title}\n${s.items.map((i) => `- ${i.text}`).join('\n')}`)].join('\n');
}
