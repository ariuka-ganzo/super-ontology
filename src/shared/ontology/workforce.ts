// HR measures for the records view: headcount, hires, exits, turnover, early attrition and tenure for
// people; time to fill and open posts for job posts; and worked hours against contracted hours from a
// weekly series. They are worked out from columns whose role is recognised by name (hire_date,
// exit_date, contracted_hours, posted_date, filled_date) and can be changed per table in the settings.
//
// Everything is computed over the latest date in the data ("as of"), not today, so a sample or an old
// export reads as it was. Counting rows are fetched grouped by the columns needed (with a count per
// group), so a few thousand people come back as a few hundred numbers and the maths runs here.
import type { Runner } from '../explore/graph';
import type { DataType, FieldRef, FilterDef, Scalar } from '../types';
import { categoryColumns, col, columnValues, dimItem, isIn, listRecords, labelOf, type NodeRef, type Ontology, present, spec, typeOf } from './ontology';

export type Role = 'hire' | 'exit' | 'exitType' | 'exitReason' | 'contracted' | 'posted' | 'filled';

const DATES: DataType[] = ['date', 'datetime'];
const NUMBERS: DataType[] = ['number', 'integer'];
export const ROLES: { role: Role; label: string; types: DataType[]; hint: RegExp }[] = [
  { role: 'hire', label: 'Hire date', types: DATES, hint: /hire|start|join|employ/i },
  { role: 'exit', label: 'Exit date', types: DATES, hint: /exit|terminat|leav|separat|left|end_?date/i },
  { role: 'exitType', label: 'Exit type', types: ['string'], hint: /voluntar|exit_?type|termination_?type|leaver/i },
  { role: 'exitReason', label: 'Exit reason', types: ['string'], hint: /reason/i },
  { role: 'contracted', label: 'Contracted hours', types: NUMBERS, hint: /contract|schedul|standard|fte/i },
  { role: 'posted', label: 'Posted date', types: DATES, hint: /post|open|publish/i },
  { role: 'filled', label: 'Filled date', types: DATES, hint: /fill|closed?_?date|hired?_?date/i }
];
const VOLUNTARY = /^(vol|resign|quit)/i;
const CLOSED = /closed|cancel|withdrawn|on hold/i;
const SUCCESS = /^(hired|placed|accepted|offer accepted|filled|converted)$/i;
const DAY = 864e5;
const YEAR = 365 * DAY;
/** Groups smaller than this are left out of rankings: two people and one exit is not a 50% turnover. */
const MIN_GROUP = 5;

/** The columns that play each role in a table. */
export function rolesOf(o: Ontology, typeId: string): Partial<Record<Role, string>> {
  const t = o.type(typeId);
  if (!t || t.show !== 'records') return {};
  const set = o.settings.types?.[typeId]?.roles ?? {};
  const out: Partial<Record<Role, string>> = {};
  const used = new Set<string>();
  for (const r of ROLES) {
    const chosen = set[r.role];
    if (chosen !== undefined) {
      if (chosen && t.table.columns.some((c) => c.name === chosen)) {
        out[r.role] = chosen;
        used.add(chosen);
      }
      continue;
    }
    const c = t.table.columns.find((x) => !used.has(x.name) && r.types.includes(typeOf(x)) && r.hint.test(x.name) && x.name !== t.key);
    if (c) {
      out[r.role] = c.name;
      used.add(c.name);
    }
  }
  // Exit details mean nothing without people; posts need both dates.
  const drop = (...roles: Role[]): void => roles.forEach((x) => delete out[x]);
  if (!out.hire) drop('exit', 'exitType', 'exitReason');
  if (!out.exit) drop('exitType', 'exitReason');
  if (!out.posted || !out.filled) drop('posted', 'filled');
  return out;
}

export const isPeople = (o: Ontology, typeId: string): boolean => !!rolesOf(o, typeId).hire;
export const isPosts = (o: Ontology, typeId: string): boolean => !!rolesOf(o, typeId).posted;

// ------------------------------------------------------------------ output

export interface Metric {
  id: string;
  label: string;
  value: string;
  /** The comparison: "1.7× the average (34%) · #2 highest of 24". */
  note?: string;
  tone?: 'good' | 'bad';
}

export interface MetricBar {
  label: string;
  /** For the bar's length, relative to the others. */
  value: number;
  text: string;
  tone?: 'good' | 'bad';
  open?: { ref: NodeRef; label: string };
}

export interface MetricSeries {
  label: string;
  periods: string[];
  values: number[];
  /** A level to compare with, such as contracted hours. */
  reference?: number;
  referenceLabel?: string;
}

export interface MetricSection {
  id: string;
  title: string;
  metrics: Metric[];
  bars: { title: string; items: MetricBar[] }[];
  series?: MetricSeries;
  /** "As of 28 Dec 2025", or why something could not be worked out. */
  note?: string;
}

const pct = (v: number): string => `${Math.round(v * 100)}%`;
const num = (v: number): string => (Math.abs(v) >= 100 || Number.isInteger(v) ? Math.round(v).toLocaleString('en-US') : v.toFixed(1));
const ms = (v: Scalar): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const t = typeof v === 'number' ? v : Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
};
const isoDay = (t: number): string => new Date(t).toISOString().slice(0, 10);
export function duration(days: number): string {
  if (days < 60) return `${Math.round(days)} days`;
  const months = days / 30.44;
  return months < 24 ? `${Math.round(months)} months` : `${(months / 12).toFixed(1)} years`;
}
const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
/** "1.7× the average (34%)", with a tone when it is clearly better or worse. Higher is worse unless `higherIsBetter`. */
function compare(value: number, average: number, show: (v: number) => string, higherIsBetter = false): { note: string; tone?: 'good' | 'bad' } {
  if (!average) return { note: `average ${show(average)}` };
  const r = value / average;
  const tone = r >= 1.25 ? (higherIsBetter ? 'good' : 'bad') : r <= 0.8 ? (higherIsBetter ? 'bad' : 'good') : undefined;
  const ratio = r >= 1.1 || r <= 0.9 ? `${r.toFixed(1)}× the average` : 'about the average';
  return { note: `${ratio} (${show(average)})`, ...(tone ? { tone } : {}) };
}
const rankOf = (value: number, all: number[]): number => 1 + all.filter((x) => x > value).length;
/** "#2 highest of 24", or from the other end when that reads better: "lowest of 24", "#3 lowest of 24". */
function rankText(value: number, all: number[], high: string, low: string): string {
  const r = rankOf(value, all);
  const fromLow = all.length - r + 1;
  if (r <= all.length / 2) return r === 1 ? `#1 ${high} of ${all.length}` : `#${r} ${high} of ${all.length}`;
  return fromLow === 1 ? `#1 ${low} of ${all.length}` : `#${fromLow} ${low} of ${all.length}`;
}

// ------------------------------------------------------------------ people

interface PersonRow {
  group: Scalar;
  hire: number | null;
  exit: number | null;
  voluntary: boolean | null;
  reason: string | null;
  contracted: number;
  n: number;
}

export interface PeopleStats {
  active: number;
  activeYearAgo: number;
  hires12: number;
  exits12: number;
  voluntary12: number;
  turnover: number | null;
  /** Hires from 15 to 3 months ago (so all had 90 days), and how many of them left within 90 days. */
  cohort: number;
  early: number;
  attrition90: number | null;
  tenureDays: number | null;
  contracted: number;
  reasons: Map<string, number>;
}

export function peopleStats(rows: PersonRow[], asOf: number): PeopleStats {
  const yearAgo = asOf - YEAR;
  const s: PeopleStats = {
    active: 0,
    activeYearAgo: 0,
    hires12: 0,
    exits12: 0,
    voluntary12: 0,
    turnover: null,
    cohort: 0,
    early: 0,
    attrition90: null,
    tenureDays: null,
    contracted: 0,
    reasons: new Map()
  };
  let tenure = 0;
  for (const r of rows) {
    if (r.hire === null) continue;
    const here = (t: number): boolean => r.hire !== null && r.hire <= t && (r.exit === null || r.exit > t);
    if (here(asOf)) {
      s.active += r.n;
      tenure += ((asOf - r.hire) / DAY) * r.n;
      s.contracted += r.contracted * r.n;
    }
    if (here(yearAgo)) s.activeYearAgo += r.n;
    if (r.hire > yearAgo && r.hire <= asOf) s.hires12 += r.n;
    if (r.exit !== null && r.exit > yearAgo && r.exit <= asOf) {
      s.exits12 += r.n;
      if (r.voluntary) s.voluntary12 += r.n;
      if (r.reason) s.reasons.set(r.reason, (s.reasons.get(r.reason) ?? 0) + r.n);
    }
    if (r.hire > yearAgo - 90 * DAY && r.hire <= asOf - 90 * DAY) {
      s.cohort += r.n;
      if (r.exit !== null && r.exit - r.hire <= 90 * DAY) s.early += r.n;
    }
  }
  const avg = (s.active + s.activeYearAgo) / 2;
  if (avg > 0) s.turnover = s.exits12 / avg;
  if (s.cohort > 0) s.attrition90 = s.early / s.cohort;
  if (s.active > 0) s.tenureDays = tenure / s.active;
  return s;
}

/** People rows grouped by `group` (a column of this table or of one it links to), with what the measures need. */
async function peopleRows(
  o: Ontology,
  run: Runner,
  typeId: string,
  group: FieldRef | null,
  filters: FilterDef[]
): Promise<{ rows: PersonRow[]; truncated: boolean }> {
  const t = o.type(typeId);
  const r = rolesOf(o, typeId);
  if (!t || !r.hire) return { rows: [], truncated: false };
  const cols = [
    group,
    col(t.id, r.hire),
    r.exit ? col(t.id, r.exit) : null,
    r.exitType ? col(t.id, r.exitType) : null,
    r.exitReason ? col(t.id, r.exitReason) : null,
    r.contracted ? col(t.id, r.contracted) : null
  ];
  const items = cols.flatMap((f, i) => (f ? [{ id: `c${i}`, field: f, role: 'dimension' as const }] : []));
  const res = await run(spec(items, [{ id: 'n', field: col(t.id, t.key), role: 'measure', agg: 'COUNTD' }], [...o.filters(t.id), ...filters]), 50000);
  const at = (row: Scalar[], i: number): Scalar => {
    const k = items.findIndex((x) => x.id === `c${i}`);
    return k < 0 ? null : row[k];
  };
  return {
    rows: res.rows.map((row) => {
      const type = at(row, 3);
      return {
        group: at(row, 0),
        hire: ms(at(row, 1)),
        exit: ms(at(row, 2)),
        voluntary: type === null ? null : VOLUNTARY.test(String(type)),
        reason: at(row, 4) === null ? null : String(at(row, 4)),
        contracted: Number(at(row, 5) ?? 0) || 0,
        n: Number(row[row.length - 1] ?? 0)
      };
    }),
    truncated: res.truncated
  };
}

const latest = (rows: PersonRow[]): number => Math.max(0, ...rows.flatMap((r) => [r.hire ?? 0, r.exit ?? 0]));

function groupStats(rows: PersonRow[], asOf: number): Map<string, { key: Scalar; s: PeopleStats }> {
  const by = new Map<string, PersonRow[]>();
  for (const r of rows) {
    const k = JSON.stringify(r.group);
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  return new Map([...by].map(([k, rs]) => [k, { key: rs[0].group, s: peopleStats(rs, asOf) }]));
}

/** The direct links from a people type to the records it belongs to (employees to stores, by store_id). */
function parentLinks(o: Ontology, peopleType: string): { other: string; fromCol: string; toCol: string }[] {
  return o
    .linksOf(peopleType)
    .flatMap((l) => (l.kind === 'direct' ? o.sides(l, peopleType) : []))
    .filter((s) => s.other !== peopleType && s.toCol === o.type(s.other)?.key && s.fromCol !== o.type(peopleType)?.key)
    .map((s) => ({ other: s.other, fromCol: s.fromCol, toCol: s.toCol }));
}

function peopleMetrics(s: PeopleStats, asOf: number, avg?: { all: PeopleStats[]; mean: (f: (x: PeopleStats) => number | null) => number | null }): Metric[] {
  const out: Metric[] = [];
  const cmp = (
    id: string,
    label: string,
    value: number | null,
    pick: (x: PeopleStats) => number | null,
    show: (v: number) => string,
    extra = '',
    rank = false,
    tooFew = false
  ): void => {
    if (value === null) return;
    const m: Metric = { id, label, value: show(value) + extra };
    const mean = avg?.mean(pick);
    if (avg && tooFew) m.note = 'too few to compare';
    else if (avg && mean !== null && mean !== undefined) {
      const c = compare(value, mean, show);
      const ranked = avg.all.map(pick).filter((x): x is number => x !== null);
      m.note = c.note + (rank && ranked.length > 1 ? ` · ${rankText(value, ranked, 'highest', 'lowest')}` : '');
      if (c.tone) m.tone = c.tone;
    }
    out.push(m);
  };
  out.push({ id: 'active', label: 'Active now', value: num(s.active), note: `as of ${isoDay(asOf)}` });
  cmp('turnover', 'Turnover, last 12 months', s.turnover, (x) => x.turnover, pct, '', true);
  cmp(
    'attrition90',
    'Left within 90 days',
    s.attrition90,
    (x) => (x.cohort >= MIN_GROUP ? x.attrition90 : null),
    pct,
    s.cohort ? ` of ${num(s.cohort)} ${s.cohort === 1 ? 'hire' : 'hires'}` : '',
    true,
    s.cohort < MIN_GROUP
  );
  out.push({
    id: 'flow',
    label: 'Hires and exits, last 12 months',
    value: `${num(s.hires12)} in · ${num(s.exits12)} out`,
    ...(s.exits12 ? { note: `${pct(s.voluntary12 / s.exits12)} of exits voluntary` } : {})
  });
  if (s.tenureDays !== null) {
    const m: Metric = { id: 'tenure', label: 'Average tenure', value: duration(s.tenureDays) };
    const mean = avg?.mean((x) => x.tenureDays);
    if (avg && mean) {
      const c = compare(s.tenureDays, mean, duration, true);
      m.note = c.note;
      if (c.tone) m.tone = c.tone;
    }
    out.push(m);
  }
  return out;
}

const reasonBars = (s: PeopleStats): { title: string; items: MetricBar[] }[] => {
  const items = [...s.reasons].sort((a, b) => b[1] - a[1]).slice(0, 6);
  return items.length ? [{ title: 'Exits by reason, last 12 months', items: items.map(([label, n]) => ({ label, value: n, text: num(n) })) }] : [];
};

// ------------------------------------------------------------------ posts

interface PostRow {
  group: Scalar;
  posted: number | null;
  filled: number | null;
  closed: boolean;
  n: number;
}

export interface PostStats {
  open: number;
  openOver30: number;
  daysOpen: number | null;
  filled12: number;
  medianFill: number | null;
}

export function postStats(rows: PostRow[], asOf: number): PostStats {
  const fills: number[] = [];
  let open = 0;
  let over = 0;
  let days = 0;
  for (const r of rows) {
    if (r.posted === null || r.posted > asOf) continue;
    if (r.filled !== null && r.filled <= asOf) {
      if (r.filled > asOf - YEAR) for (let i = 0; i < r.n; i++) fills.push((r.filled - r.posted) / DAY);
    } else if (!r.closed) {
      const d = (asOf - r.posted) / DAY;
      open += r.n;
      days += d * r.n;
      if (d > 30) over += r.n;
    }
  }
  return { open, openOver30: over, daysOpen: open ? days / open : null, filled12: fills.length, medianFill: median(fills) };
}

async function postRows(o: Ontology, run: Runner, typeId: string, group: FieldRef | null, filters: FilterDef[]): Promise<PostRow[]> {
  const t = o.type(typeId);
  const r = rolesOf(o, typeId);
  if (!t || !r.posted || !r.filled) return [];
  const status = t.table.columns.find((c) => typeOf(c) === 'string' && /status|state|stage/i.test(c.name))?.name;
  const cols = [group, col(t.id, r.posted), col(t.id, r.filled), status ? col(t.id, status) : null];
  const items = cols.flatMap((f, i) => (f ? [{ id: `c${i}`, field: f, role: 'dimension' as const }] : []));
  const res = await run(spec(items, [{ id: 'n', field: col(t.id, t.key), role: 'measure', agg: 'COUNTD' }], [...o.filters(t.id), ...filters]), 50000);
  const at = (row: Scalar[], i: number): Scalar => {
    const k = items.findIndex((x) => x.id === `c${i}`);
    return k < 0 ? null : row[k];
  };
  return res.rows.map((row) => ({
    group: at(row, 0),
    posted: ms(at(row, 1)),
    filled: ms(at(row, 2)),
    closed: CLOSED.test(String(at(row, 3) ?? '')),
    n: Number(row[row.length - 1] ?? 0)
  }));
}

function postMetrics(s: PostStats, all?: PostStats[]): Metric[] {
  const out: Metric[] = [];
  const meanOf = (f: (x: PostStats) => number | null): number | null => {
    const xs = (all ?? []).map(f).filter((x): x is number => x !== null);
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  };
  const fill: Metric = { id: 'timeToFill', label: 'Time to fill, last 12 months', value: s.medianFill === null ? '—' : `${Math.round(s.medianFill)} days` };
  if (s.medianFill !== null) {
    const parts = [`median of ${num(s.filled12)} filled`];
    const mean = meanOf((x) => x.medianFill);
    if (all && mean) {
      const c = compare(s.medianFill, mean, (v) => `${Math.round(v)} days`);
      const ranked = all.map((x) => x.medianFill).filter((x): x is number => x !== null);
      parts.push(`${c.note} · ${rankText(s.medianFill, ranked, 'slowest', 'fastest')}`);
      if (c.tone) fill.tone = c.tone;
    }
    fill.note = parts.join(' · ');
  }
  out.push(fill);
  out.push({
    id: 'open',
    label: 'Open posts',
    value: num(s.open),
    ...(s.open ? { note: `open ${Math.round(s.daysOpen ?? 0)} days on average${s.openOver30 ? ` · ${num(s.openOver30)} for more than 30 days` : ''}` } : {}),
    ...(s.openOver30 >= 3 ? { tone: 'bad' as const } : {})
  });
  return out;
}

// ------------------------------------------------------------------ series

/** Weekly totals of a series for the records given, newest last. */
async function seriesFor(o: Ontology, run: Runner, typeId: string, keys: Scalar[]): Promise<{ label: string; periods: string[]; values: number[] } | null> {
  for (const s of o.series) {
    const p = s.parents.find((x) => x.type === typeId);
    if (!p) continue;
    const t = o.type(typeId);
    const vals = p.parentCol === t?.key ? keys : (await Promise.all(keys.map((k) => columnValues(o, run, typeId, k, p.parentCol)))).flat();
    const res = await run(
      spec(
        [{ ...dimItem('d', s.type.id, s.date), dateLevel: 'week' }],
        [{ id: 'v', field: col(s.type.id, s.measures[0]), role: 'measure', agg: 'SUM' }],
        [isIn('k', s.type.id, p.col, present(vals)), ...o.filters(s.type.id)],
        { itemId: 'd', dir: 'asc' }
      ),
      400
    );
    const rows = res.rows.filter((r) => r[0] !== null);
    if (!rows.length) return null;
    return { label: `${s.measures[0].replace(/_/g, ' ')} per week`, periods: rows.map((r) => String(r[0])), values: rows.map((r) => Number(r[1] ?? 0)) };
  }
  return null;
}

/** "Last 4 weeks: 31.5 a week (83% of contracted)" and the change against the 4 weeks before. */
function seriesMetrics(sr: { values: number[] }, contracted: number | null, people: number | null): Metric[] {
  const v = sr.values;
  if (v.length < 2) return [];
  const last = v.slice(-4);
  const before = v.slice(-8, -4);
  const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
  const now = mean(last);
  const out: Metric[] = [];
  const m: Metric = { id: 'hours', label: 'Hours, last 4 weeks', value: `${num(now)} a week` };
  if (contracted) {
    const r = now / contracted;
    m.note = `${pct(r)} of contracted (${num(contracted)})`;
    if (r < 0.75) m.tone = 'bad';
    else if (r > 1.15) m.note += ', overtime';
  }
  if (people) m.note = `${num(now / people)} per person${m.note ? ` · ${m.note}` : ''}`;
  out.push(m);
  if (before.length) {
    const b = mean(before);
    const ch = b ? now / b - 1 : 0;
    out.push({
      id: 'hoursChange',
      label: 'Change against the 4 weeks before',
      value: `${ch >= 0 ? '+' : '−'}${pct(Math.abs(ch))}`,
      ...(ch <= -0.2 ? { tone: 'bad' as const } : {})
    });
  }
  return out;
}

// ------------------------------------------------------------------ type panels

/** Measures for a type as a whole. Empty when it has neither people nor posts. */
export async function typeMeasures(o: Ontology, run: Runner, typeId: string): Promise<MetricSection[]> {
  const t = o.type(typeId);
  if (!t) return [];
  const out: MetricSection[] = [];
  if (isPeople(o, typeId)) {
    const { rows, truncated } = await peopleRows(o, run, typeId, null, []);
    const asOf = latest(rows);
    if (asOf) {
      const s = peopleStats(rows, asOf);
      const section: MetricSection = {
        id: 'people',
        title: 'Workforce',
        metrics: peopleMetrics(s, asOf),
        bars: reasonBars(s),
        note: truncated ? 'Worked out from the first 50,000 groups of rows.' : undefined
      };
      // Turnover by the records people belong to (stores), and by their own categories (department).
      for (const p of parentLinks(o, typeId)) {
        const g = groupStats((await peopleRows(o, run, typeId, col(t.id, p.fromCol), [])).rows, asOf);
        const ranked = [...g.values()].filter((x) => x.s.turnover !== null && (x.s.active + x.s.activeYearAgo) / 2 >= MIN_GROUP);
        ranked.sort((a, b) => (b.s.turnover ?? 0) - (a.s.turnover ?? 0));
        const names = new Map(
          (
            await listRecords(
              o,
              run,
              p.other,
              200,
              ranked.map((x) => x.key)
            )
          ).items.map((x) => [JSON.stringify(x.key), x.label])
        );
        const other = o.type(p.other);
        if (ranked.length > 1)
          section.bars.push({
            title: `Highest turnover by ${other?.one.toLowerCase() ?? p.other}`,
            items: ranked.slice(0, 5).map((x) => ({
              label: names.get(JSON.stringify(x.key)) ?? labelOf(x.key),
              value: x.s.turnover ?? 0,
              text: `${pct(x.s.turnover ?? 0)} · ${num(x.s.exits12)} exits`,
              ...((x.s.turnover ?? 0) >= 1.25 * (s.turnover ?? 0) ? { tone: 'bad' as const } : {}),
              open: { ref: { kind: 'record', type: p.other, key: x.key }, label: names.get(JSON.stringify(x.key)) ?? labelOf(x.key) }
            }))
          });
      }
      for (const c of categoryColumns(o, t.id, Object.values(rolesOf(o, typeId)) as string[]).slice(0, 1)) {
        const g = groupStats((await peopleRows(o, run, typeId, col(t.id, c), [])).rows, asOf);
        const items = [...g.values()].filter((x) => x.s.turnover !== null && (x.s.active + x.s.activeYearAgo) / 2 >= MIN_GROUP);
        if (items.length > 1)
          section.bars.push({
            title: `Turnover by ${c.replace(/_/g, ' ')}`,
            items: items
              .sort((a, b) => (b.s.turnover ?? 0) - (a.s.turnover ?? 0))
              .slice(0, 6)
              .map((x) => ({ label: labelOf(x.key), value: x.s.turnover ?? 0, text: `${pct(x.s.turnover ?? 0)} · ${num(x.s.exits12)} exits` }))
          });
      }
      // Early attrition by where people were found: a category of the records they came from (candidates' source).
      for (const l of o.linksOf(typeId)) {
        if (l.kind !== 'direct') continue;
        const side = o.sides(l, typeId)[0];
        if (!side || side.other === typeId || isPeople(o, side.other)) continue;
        const other = o.type(side.other);
        if (!other || side.toCol !== other.key) continue;
        const c = categoryColumns(o, other.id, []).find((x) => /source|channel|origin|referr/i.test(x));
        if (!c) continue;
        const g = groupStats((await peopleRows(o, run, typeId, col(other.id, c), [])).rows, asOf);
        const items = [...g.values()].filter((x) => x.key !== null && x.s.attrition90 !== null && x.s.cohort >= MIN_GROUP);
        if (items.length > 1)
          section.bars.push({
            title: `Left within 90 days, by ${c.replace(/_/g, ' ')}`,
            items: items
              .sort((a, b) => (b.s.attrition90 ?? 0) - (a.s.attrition90 ?? 0))
              .map((x) => ({
                label: labelOf(x.key),
                value: x.s.attrition90 ?? 0,
                text: `${pct(x.s.attrition90 ?? 0)} of ${num(x.s.cohort)}`,
                ...((x.s.attrition90 ?? 0) >= 1.25 * (s.attrition90 ?? 0)
                  ? { tone: 'bad' as const }
                  : (x.s.attrition90 ?? 0) <= 0.8 * (s.attrition90 ?? 0)
                    ? { tone: 'good' as const }
                    : {})
              }))
          });
      }
      out.push(section);
      const hours = await typeSeries(o, run, typeId);
      if (hours) out.push({ id: 'hours', title: 'Hours', metrics: seriesMetrics(hours, s.contracted || null, s.active || null), bars: [], series: hours });
    }
  }
  if (isPosts(o, typeId)) {
    const rows = await postRows(o, run, typeId, null, []);
    const asOf = Math.max(0, ...rows.flatMap((r) => [r.posted ?? 0, r.filled ?? 0]));
    if (asOf) {
      const s = postStats(rows, asOf);
      const section: MetricSection = { id: 'posts', title: 'Hiring', metrics: postMetrics(s), bars: [], note: `as of ${isoDay(asOf)}` };
      for (const l of o.linksOf(typeId)) {
        if (l.kind !== 'direct') continue;
        const side = o.sides(l, typeId)[0];
        const other = side ? o.type(side.other) : undefined;
        if (!side || !other || side.toCol !== other.key || side.fromCol === t.key) continue;
        const grouped = await postRows(o, run, typeId, col(t.id, side.fromCol), []);
        const by = new Map<string, PostRow[]>();
        for (const row of grouped) by.set(JSON.stringify(row.group), [...(by.get(JSON.stringify(row.group)) ?? []), row]);
        const stats = [...by.values()].map((rs) => ({ key: rs[0].group, s: postStats(rs, asOf) })).filter((x) => x.s.medianFill !== null && x.s.filled12 >= 3);
        stats.sort((a, b) => (b.s.medianFill ?? 0) - (a.s.medianFill ?? 0));
        const names = new Map(
          (
            await listRecords(
              o,
              run,
              other.id,
              200,
              stats.map((x) => x.key)
            )
          ).items.map((x) => [JSON.stringify(x.key), x.label])
        );
        if (stats.length > 1)
          section.bars.push({
            title: `Slowest to fill by ${other.one.toLowerCase()}`,
            items: stats.slice(0, 5).map((x) => ({
              label: names.get(JSON.stringify(x.key)) ?? labelOf(x.key),
              value: x.s.medianFill ?? 0,
              text: `${Math.round(x.s.medianFill ?? 0)} days · ${num(x.s.open)} open`,
              ...((x.s.medianFill ?? 0) >= 1.25 * (s.medianFill ?? 0) ? { tone: 'bad' as const } : {}),
              open: { ref: { kind: 'record', type: other.id, key: x.key }, label: names.get(JSON.stringify(x.key)) ?? labelOf(x.key) }
            }))
          });
        break;
      }
      out.push(section);
    }
  }
  return out;
}

/** The weekly series of a whole type (all employees' hours), and how many records it covers in its last weeks. */
async function typeSeries(o: Ontology, run: Runner, typeId: string): Promise<MetricSeries | null> {
  for (const s of o.series) {
    const p = s.parents.find((x) => x.type === typeId);
    if (!p) continue;
    const res = await run(
      spec(
        [{ ...dimItem('d', s.type.id, s.date), dateLevel: 'week' }],
        [{ id: 'v', field: col(s.type.id, s.measures[0]), role: 'measure', agg: 'SUM' }],
        o.filters(s.type.id),
        {
          itemId: 'd',
          dir: 'asc'
        }
      ),
      400
    );
    const rows = res.rows.filter((r) => r[0] !== null);
    if (rows.length < 2) return null;
    return { label: `${s.measures[0].replace(/_/g, ' ')} per week`, periods: rows.map((r) => String(r[0])), values: rows.map((r) => Number(r[1] ?? 0)) };
  }
  return null;
}

// ------------------------------------------------------------------ record panels

/** Measures for one record: a person, a post, a record people or posts belong to, or a candidate who was hired. */
export async function recordMeasures(o: Ontology, run: Runner, typeId: string, key: Scalar): Promise<MetricSection[]> {
  const t = o.type(typeId);
  if (!t) return [];
  const out: MetricSection[] = [];
  const roles = rolesOf(o, typeId);

  // A person: status, tenure, exit, and their hours against their contract.
  if (roles.hire) {
    const { rows } = await peopleRows(o, run, typeId, null, [isIn('me', t.id, t.key, [key])]);
    const all = await peopleRows(o, run, typeId, null, []);
    const asOf = latest(all.rows);
    const me = rows[0];
    if (me && me.hire !== null) {
      const end = me.exit !== null && me.exit <= asOf ? me.exit : asOf;
      const metrics: Metric[] = [
        me.exit !== null && me.exit <= asOf
          ? {
              id: 'status',
              label: 'Status',
              value: `Left on ${isoDay(me.exit)}`,
              note: [me.voluntary === null ? '' : me.voluntary ? 'Voluntary' : 'Involuntary', me.reason ?? ''].filter(Boolean).join(' · '),
              tone: 'bad'
            }
          : { id: 'status', label: 'Status', value: 'Active', note: `as of ${isoDay(asOf)}`, tone: 'good' },
        {
          id: 'tenure',
          label: me.exit !== null && me.exit <= asOf ? 'Stayed' : 'Tenure',
          value: duration((end - me.hire) / DAY),
          note: `hired ${isoDay(me.hire)}`
        }
      ];
      const sr = await seriesFor(o, run, typeId, [key]);
      const section: MetricSection = { id: 'person', title: 'Employment', metrics, bars: [] };
      if (sr) {
        section.metrics.push(...seriesMetrics(sr, me.contracted || null, null));
        section.series = {
          ...sr,
          periods: sr.periods.slice(-26),
          values: sr.values.slice(-26),
          ...(me.contracted ? { reference: me.contracted, referenceLabel: 'contracted' } : {})
        };
      }
      out.push(section);
    }
  }

  // A record that people belong to (a store): its workforce against every other one.
  for (const peopleType of o.recordTypes.filter((x) => x.id !== typeId && isPeople(o, x.id)).map((x) => x.id)) {
    const p = parentLinks(o, peopleType).find((x) => x.other === typeId);
    if (!p) continue;
    const pt = o.type(peopleType);
    if (!pt) continue;
    const { rows } = await peopleRows(o, run, peopleType, col(peopleType, p.fromCol), []);
    const asOf = latest(rows);
    const g = groupStats(rows, asOf);
    const mine = g.get(JSON.stringify(key))?.s;
    if (!mine) continue;
    const big = [...g.values()].map((x) => x.s).filter((x) => (x.active + x.activeYearAgo) / 2 >= MIN_GROUP);
    const mean = (f: (x: PeopleStats) => number | null): number | null => {
      const xs = big.map(f).filter((x): x is number => x !== null);
      return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
    };
    const section: MetricSection = {
      id: `people:${peopleType}`,
      title: pt.name,
      metrics: peopleMetrics(mine, asOf, { all: big, mean }),
      bars: reasonBars(mine)
    };
    const sr = await seriesFor(o, run, typeId, [key]);
    if (sr) {
      section.metrics.push(...seriesMetrics(sr, mine.contracted || null, mine.active || null));
      section.series = {
        ...sr,
        periods: sr.periods.slice(-26),
        values: sr.values.slice(-26),
        ...(mine.contracted ? { reference: mine.contracted, referenceLabel: 'contracted' } : {})
      };
    }
    out.push(section);
  }

  // A record that posts belong to (a store): how fast its posts fill against the others.
  for (const postType of o.recordTypes.filter((x) => x.id !== typeId && isPosts(o, x.id)).map((x) => x.id)) {
    const side = o
      .linksOf(postType)
      .flatMap((l) => (l.kind === 'direct' ? o.sides(l, postType) : []))
      .find((s) => s.other === typeId && s.toCol === t.key);
    if (!side) continue;
    const rows = await postRows(o, run, postType, col(postType, side.fromCol), []);
    const asOf = Math.max(0, ...rows.flatMap((r) => [r.posted ?? 0, r.filled ?? 0]));
    const by = new Map<string, PostRow[]>();
    for (const r of rows) by.set(JSON.stringify(r.group), [...(by.get(JSON.stringify(r.group)) ?? []), r]);
    const mine = by.get(JSON.stringify(key));
    if (!mine) continue;
    const all = [...by.values()].map((rs) => postStats(rs, asOf)).filter((x) => x.filled12 >= 3);
    out.push({ id: `posts:${postType}`, title: o.type(postType)?.name ?? 'Posts', metrics: postMetrics(postStats(mine, asOf), all), bars: [] });
  }

  // A post: how long it took or has been open, and whether the person hired stayed.
  if (roles.posted && roles.filled) {
    const rows = await postRows(o, run, typeId, null, []);
    const asOf = Math.max(0, ...rows.flatMap((r) => [r.posted ?? 0, r.filled ?? 0]));
    const all = postStats(rows, asOf);
    const mine = (await postRows(o, run, typeId, null, [isIn('me', t.id, t.key, [key])]))[0];
    if (mine && mine.posted !== null) {
      const metrics: Metric[] = [];
      if (mine.filled !== null) {
        const days = (mine.filled - mine.posted) / DAY;
        const c = all.medianFill ? compare(days, all.medianFill, (v) => `${Math.round(v)} days`) : null;
        metrics.push({
          id: 'filledIn',
          label: 'Filled in',
          value: `${Math.round(days)} days`,
          ...(c ? { note: c.note.replace('average', 'median') } : {}),
          ...(c?.tone ? { tone: c.tone } : {})
        });
      } else if (!mine.closed) {
        const days = (asOf - mine.posted) / DAY;
        metrics.push({
          id: 'openFor',
          label: 'Open for',
          value: `${Math.round(days)} days`,
          note: `as of ${isoDay(asOf)}`,
          ...(all.medianFill && days > all.medianFill * 1.25 ? { tone: 'bad' as const } : {})
        });
      } else metrics.push({ id: 'closed', label: 'Closed', value: 'without a hire' });
      metrics.push(...(await hiresOf(o, run, typeId, key)));
      out.push({ id: 'post', title: 'Hiring', metrics, bars: [] });
    }
  }

  // A candidate who became an employee.
  const hired = await becameEmployee(o, run, typeId, [key]);
  if (hired.length) out.push({ id: 'hired', title: 'Hired', metrics: hired, bars: [] });
  return out;
}

/** People found through a record (a post's hired candidates), and whether they stayed. */
async function hiresOf(o: Ontology, run: Runner, postType: string, key: Scalar): Promise<Metric[]> {
  for (const l of o.linksOf(postType)) {
    if (l.kind !== 'via' || !l.bridge) continue;
    const side = o.sides(l, postType)[0];
    const bridge = o.type(l.bridge);
    const status = bridge?.table.columns.find((c) => typeOf(c) === 'string' && /status|stage|outcome|result/i.test(c.name))?.name;
    if (!side || !bridge || !status || !side.viaFrom || !side.viaTo) continue;
    const res = await run(
      spec([dimItem('to', bridge.id, side.viaTo), dimItem('st', bridge.id, status)], [], [isIn('me', bridge.id, side.viaFrom, [key])]),
      1000
    );
    const keys = res.rows.filter((r) => SUCCESS.test(String(r[1] ?? ''))).map((r) => r[0]);
    if (!keys.length) continue;
    const m = await becameEmployee(o, run, side.other, keys);
    if (m.length) return m;
  }
  return [];
}

/** For records of a type that people point at one-to-one (candidates): who they became and whether they stayed. */
async function becameEmployee(o: Ontology, run: Runner, typeId: string, keys: Scalar[]): Promise<Metric[]> {
  for (const pt of o.recordTypes) {
    if (pt.id === typeId || !isPeople(o, pt.id)) continue;
    // Only a one-to-one link says who a record became (a candidate and the employee they turned into).
    const oneToOne = (id: string): boolean => o.model.relationships.some((r) => `rel:${r.id}` === id && r.cardinality === 'one-to-one');
    const link = o
      .linksOf(pt.id)
      .find((l) => l.kind === 'direct' && oneToOne(l.id) && o.sides(l, pt.id).some((s) => s.other === typeId && s.toCol === o.type(typeId)?.key));
    const side = link ? o.sides(link, pt.id).find((s) => s.other === typeId) : undefined;
    if (!side) continue;
    const r = rolesOf(o, pt.id);
    const all = await peopleRows(o, run, pt.id, null, []);
    const asOf = latest(all.rows);
    const res = await run(
      spec(
        [dimItem('l', pt.id, pt.label), dimItem('h', pt.id, r.hire as string), ...(r.exit ? [dimItem('x', pt.id, r.exit)] : [])],
        [],
        [isIn('k', pt.id, side.fromCol, present(keys)), ...o.filters(pt.id)]
      ),
      50
    );
    return res.rows.map((row, i): Metric => {
      const hire = ms(row[1]);
      const exit = r.exit ? ms(row[2]) : null;
      const left = exit !== null && exit <= asOf;
      const days = hire === null ? 0 : ((left ? (exit as number) : asOf) - hire) / DAY;
      return {
        id: `hire${i}`,
        label: `${pt.one} ${labelOf(row[0])}`,
        value: left ? `Left after ${duration(days)}` : `Still employed, ${duration(days)}`,
        note: hire === null ? '' : `hired ${isoDay(hire)}`,
        tone: left ? (days <= 90 ? 'bad' : undefined) : 'good'
      };
    });
  }
  return [];
}
