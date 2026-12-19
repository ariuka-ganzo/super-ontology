import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Engine } from '../../src/main/engine/engine';
import { loadProject } from '../../src/main/project/project';
import type { Runner } from '@shared/explore/graph';
import { Ontology } from '@shared/ontology/ontology';
import { duration, peopleStats, postStats, recordMeasures, rolesOf, typeMeasures, type MetricSection } from '@shared/ontology/workforce';
import type { Project } from '@shared/types';

const DIR = join(__dirname, '..', '..', 'samples', 'workforce');
let engine: Engine;
let project: Project;
let run: Runner;
let n = 0;

beforeAll(async () => {
  engine = await Engine.create();
  project = await loadProject(join(DIR, 'workforce.ontology'));
  for (const t of project.model.tables) {
    const r = await engine.importTable(t.id, t.source, t.steps ?? []);
    // What the generator writes matches what the engine imports, after the append step.
    expect(r.columns).toEqual(t.columns);
    expect(r.rowCount).toBe(t.rowCount);
  }
  run = (spec, maxRows) => engine.query({ requestId: `w${++n}`, model: project.model, spec, maxRows });
}, 60_000);

afterAll(() => engine.close());

const csv = (file: string): string[][] =>
  readFileSync(join(DIR, file), 'utf8')
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.split(','));
const metric = (sections: MetricSection[], section: string, id: string) => sections.find((s) => s.id === section)?.metrics.find((m) => m.id === id);
const D = (s: string): number => Date.parse(s);

describe('workforce model', () => {
  it('reads weekly hours as a series, hides the appended exits table and links the rest', () => {
    const o = new Ontology(project.model);
    expect(Object.fromEntries(o.types.map((t) => [t.id, t.show]))).toEqual({
      stores: 'records',
      job_posts: 'records',
      candidates: 'records',
      applications: 'records',
      employees_exited: 'hidden',
      employees: 'records',
      weekly_hours: 'series'
    });
    expect(o.series.map((s) => [s.type.id, s.date, s.measures, s.parents.map((p) => p.type)])).toEqual([
      ['weekly_hours', 'week_start', ['hours_worked'], ['employees', 'stores']]
    ]);
    // Hours rows are never records or a link between employees and stores.
    expect(o.links.some((l) => l.a === 'weekly_hours' || l.b === 'weekly_hours' || l.bridge === 'weekly_hours')).toBe(false);
    expect(o.links.filter((l) => l.on && l.kind !== 'value').map((l) => l.id)).toEqual([
      'via:applications:app_candidate:app_post',
      'rel:post_store',
      'rel:emp_store',
      'rel:emp_candidate'
    ]);
  });

  it('recognises the columns the measures use, and lets them be changed', () => {
    const o = new Ontology(project.model);
    expect(rolesOf(o, 'employees')).toEqual({
      hire: 'hire_date',
      exit: 'exit_date',
      exitType: 'exit_type',
      exitReason: 'exit_reason',
      contracted: 'contracted_hours'
    });
    expect(rolesOf(o, 'job_posts')).toEqual({ contracted: 'contracted_hours', posted: 'posted_date', filled: 'filled_date' });
    expect(rolesOf(o, 'stores')).toEqual({});
    expect(rolesOf(o, 'weekly_hours')).toEqual({});
    const changed = new Ontology(project.model, {
      types: { employees: { roles: { exit: '' } }, weekly_hours: { show: 'records' }, stores: { show: 'hidden' } }
    });
    expect(rolesOf(changed, 'employees')).toEqual({ hire: 'hire_date', contracted: 'contracted_hours' });
    expect(changed.type('weekly_hours')?.show).toBe('records');
    expect(changed.series).toEqual([]);
    expect(changed.links.some((l) => l.a === 'stores' || l.b === 'stores')).toBe(false);
  });
});

describe('measures, worked out by hand', () => {
  const asOf = D('2025-12-31');
  it('people: headcount, turnover, early attrition and tenure', () => {
    const row = (hire: string, exit: string | null, n = 1, voluntary = true) => ({
      group: null,
      hire: D(hire),
      exit: exit ? D(exit) : null,
      voluntary,
      reason: exit ? 'Pay' : null,
      contracted: 20,
      n
    });
    const s = peopleStats(
      [
        row('2020-01-01', null, 8), // long-standing
        row('2025-03-01', '2025-04-15'), // left within 90 days
        row('2025-02-01', null), // stayed
        row('2023-06-01', '2025-06-01', 1, false) // left this year, involuntary
      ],
      asOf
    );
    expect(s.active).toBe(9);
    expect(s.activeYearAgo).toBe(9); // 8 long-standing and the 2023 hire
    expect(s.exits12).toBe(2);
    expect(s.voluntary12).toBe(1);
    expect(s.turnover).toBeCloseTo(2 / 9);
    expect(s.cohort).toBe(2);
    expect(s.attrition90).toBe(0.5);
    expect(s.contracted).toBe(180);
    expect(s.reasons.get('Pay')).toBe(2);
    expect(s.tenureDays).toBeCloseTo((((asOf - D('2020-01-01')) / 864e5) * 8 + (asOf - D('2025-02-01')) / 864e5) / 9);
  });

  it('posts: median time to fill and what is still open', () => {
    const p = (posted: string, filled: string | null, closed = false) => ({ group: null, posted: D(posted), filled: filled ? D(filled) : null, closed, n: 1 });
    const s = postStats(
      [
        p('2025-03-01', '2025-03-11'),
        p('2025-05-01', '2025-05-31'),
        p('2025-06-01', '2025-06-21'),
        p('2025-12-01', null),
        p('2025-10-01', null),
        p('2025-09-01', null, true)
      ],
      asOf
    );
    expect(s.filled12).toBe(3);
    expect(s.medianFill).toBe(20);
    expect(s.open).toBe(2);
    expect(s.openOver30).toBe(1);
    expect(s.daysOpen).toBeCloseTo((30 + 91) / 2);
    expect(duration(45)).toBe('45 days');
    expect(duration(400)).toBe('13 months');
    expect(duration(1000)).toBe('2.7 years');
  });
});

describe('measures on the sample', () => {
  it('a workforce overview that agrees with the data and finds what is unusual', async () => {
    const o = new Ontology(project.model);
    const m = await typeMeasures(o, run, 'employees');
    expect(metric(m, 'people', 'active')?.value).toBe(String(csv('employees_active.csv').length));
    expect(metric(m, 'people', 'active')?.note).toBe('as of 2025-12-28');
    const people = m.find((s) => s.id === 'people');
    // The store that loses the most people comes first, and opens that store.
    const stores = people?.bars.find((b) => b.title === 'Highest turnover by store');
    expect(stores?.items[0].open?.ref).toEqual({ kind: 'record', type: 'stores', key: 'S15' });
    expect(stores?.items[0].tone).toBe('bad');
    // Referrals stay; the sample was generated that way.
    const bySource = people?.bars.find((b) => b.title === 'Left within 90 days, by source');
    expect(bySource?.items.at(-1)?.label).toBe('Referral');
    expect(bySource?.items.at(-1)?.tone).toBe('good');
    const hours = m.find((s) => s.id === 'hours');
    expect(hours?.series?.values.length).toBe(104);
    expect(metric(m, 'hours', 'hours')?.note).toMatch(/per person · \d+% of contracted/);

    const posts = await typeMeasures(o, run, 'job_posts');
    expect(metric(posts, 'posts', 'timeToFill')?.value).toMatch(/^\d+ days$/);
    expect(posts[0].bars[0].title).toBe('Slowest to fill by store');
  });

  it('a store against every other store', async () => {
    const o = new Ontology(project.model);
    const m = await recordMeasures(o, run, 'stores', 'S15');
    const turnover = metric(m, 'people:employees', 'turnover');
    expect(turnover?.note).toMatch(/× the average \(\d+%\) · #1 highest of 24$/);
    expect(turnover?.tone).toBe('bad');
    expect(metric(m, 'posts:job_posts', 'timeToFill')?.note).toMatch(/#1 slowest of \d+/);
    expect(m.find((s) => s.id === 'people:employees')?.series?.reference).toBeGreaterThan(0);
    // A store's employees are not people it "hired".
    expect(m.some((s) => s.id === 'hired')).toBe(false);
    const calm = await recordMeasures(o, run, 'stores', 'S03');
    expect(metric(calm, 'people:employees', 'turnover')?.tone).toBe('good');
    expect(metric(calm, 'people:employees', 'turnover')?.note).toMatch(/lowest of 24/);
  });

  it('a person: status, tenure and hours against their contract', async () => {
    const o = new Ontology(project.model);
    const left = csv('employees_exited.csv')[0];
    const m = await recordMeasures(o, run, 'employees', left[0]);
    expect(metric(m, 'person', 'status')?.value).toBe(`Left on ${left[11]}`);
    expect(metric(m, 'person', 'status')?.note).toBe(`${left[12]} · ${left[13]}`);
    expect(m[0].series?.reference).toBe(Number(left[7]));
    const here = csv('employees_active.csv')[0];
    const a = await recordMeasures(o, run, 'employees', here[0]);
    expect(metric(a, 'person', 'status')?.value).toBe('Active');
    expect(metric(a, 'person', 'hours')?.note).toMatch(/% of contracted/);
  });

  it('a post and the person it hired, and a candidate who became an employee', async () => {
    const o = new Ontology(project.model);
    const hired = csv('applications.csv').find((a) => a[4] === 'Hired');
    if (!hired) throw new Error('no hire in the sample');
    const post = await recordMeasures(o, run, 'job_posts', hired[2]);
    expect(metric(post, 'post', 'filledIn')?.value).toMatch(/^\d+ days$/);
    expect(post.find((s) => s.id === 'post')?.metrics.find((x) => x.id === 'hire0')?.value).toMatch(/^(Still employed|Left after)/);
    const cand = await recordMeasures(o, run, 'candidates', hired[1]);
    expect(cand.find((s) => s.id === 'hired')?.metrics).toHaveLength(1);
    const notHired = csv('applications.csv').find((a) => a[4] === 'Rejected');
    expect((await recordMeasures(o, run, 'candidates', notHired?.[1] ?? '')).some((s) => s.id === 'hired')).toBe(false);
  });
});
