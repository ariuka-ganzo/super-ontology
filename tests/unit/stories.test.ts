import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadProject } from '../../src/main/project/project';
import { bind, buildOption, highlighted, LIGHT, withMotion } from '../../src/renderer/src/chart/options';
import { projectSchema } from '@shared/schema';
import { dashboardFields, fieldKey, sharedProject, viewerModel, ShareDenied } from '@shared/share/share';
import { chartSlide, moveSlide, paragraphs, slideLabel, storySpecs, textSlide, withChartType } from '@shared/story/story';
import type { QueryResult, StorySlide, VizSpec, Worksheet } from '@shared/types';

const SAMPLE = join(__dirname, '..', '..', 'samples', 'sample.ontology');

const spec: VizSpec = {
  chartType: 'bar',
  columns: [{ id: 'd', field: { kind: 'column', table: 't', column: 'region' }, role: 'dimension' }],
  rows: [{ id: 'm', field: { kind: 'column', table: 't', column: 'sales' }, role: 'measure', agg: 'SUM' }],
  tooltip: [],
  filters: []
};
const result: QueryResult = {
  columns: [
    { key: 'd', alias: 'd', role: 'dimension', type: 'string', label: 'region' },
    { key: 'm', alias: 'm', role: 'measure', type: 'number', label: 'Sum of sales' }
  ],
  rows: [
    ['North', 10],
    ['South', 30],
    ['West', 20]
  ],
  truncated: false,
  limit: 10000,
  warnings: [],
  elapsedMs: 1
};
const ws: Worksheet = { id: 'w1', name: 'Sales by region', spec };

describe('story slides', () => {
  it('a chart slide keeps its own copy of the view', () => {
    const s = chartSlide('s1', ws);
    expect(s).toMatchObject({ kind: 'chart', worksheetId: 'w1', title: 'Sales by region' });
    expect(s.spec).toEqual(spec);
    expect(s.spec).not.toBe(spec);
    expect(withChartType(s.spec as VizSpec, 'lollipop').chartType).toBe('lollipop');
    expect(textSlide('t').kind).toBe('text');
  });

  it('moves slides', () => {
    const list = ['a', 'b', 'c', 'd'].map((id) => ({ id, kind: 'text' }) as StorySlide);
    expect(moveSlide(list, 0, 2).map((s) => s.id)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveSlide(list, 3, 0).map((s) => s.id)).toEqual(['d', 'a', 'b', 'c']);
    expect(moveSlide(list, 1, 9).map((s) => s.id)).toEqual(['a', 'c', 'd', 'b']);
    expect(moveSlide(list, 5, 0)).toBe(list);
  });

  it('names slides by title, then worksheet', () => {
    expect(slideLabel({ id: 'x', kind: 'chart', worksheetId: 'w1' }, [ws])).toBe('Sales by region');
    expect(slideLabel({ id: 'x', kind: 'chart', worksheetId: 'w1', title: ' Big ' }, [ws])).toBe('Big');
    expect(slideLabel({ id: 'x', kind: 'text' }, [])).toBe('Text');
  });

  it('reads captions as paragraphs with bold runs', () => {
    expect(paragraphs('One **two** three.\n\n  Next  ')).toEqual([
      [
        { text: 'One ', bold: false },
        { text: 'two', bold: true },
        { text: ' three.', bold: false }
      ],
      [{ text: 'Next', bold: false }]
    ]);
    expect(paragraphs('  ')).toEqual([]);
    expect(paragraphs('a ** b')).toEqual([[{ text: 'a ** b', bold: false }]]);
  });

  it('project files accept stories', () => {
    const project = {
      formatVersion: 8,
      name: 'p',
      model: { tables: [], relationships: [], calcs: [] },
      worksheets: [ws],
      dashboards: [],
      stories: [{ id: 'st', name: 'Story', autoplay: 5, loop: true, slides: [chartSlide('s1', ws), { ...textSlide('s2'), title: 'End' }] }]
    };
    expect(projectSchema.safeParse(project).success).toBe(true);
    const bad = { ...project, stories: [{ id: 'st', name: 'Story', slides: [{ id: 's1', kind: 'video' }] }] };
    expect(projectSchema.safeParse(bad).success).toBe(false);
  });
});

describe('story charts', () => {
  it('highlights first-dimension values and dims the rest', () => {
    const L = bind(spec, result);
    expect(highlighted(L, result.rows[0], undefined, ['South'])).toBe(false);
    expect(highlighted(L, result.rows[1], undefined, ['South'])).toBe(true);
    expect(highlighted(L, result.rows[1])).toBeUndefined();
    // A dashboard's cross-filter wins over a highlight.
    expect(highlighted(L, result.rows[0], JSON.stringify(['North']), ['South'])).toBe(true);
    const o = buildOption({ type: 'bar', spec, result, theme: LIGHT, highlight: ['South'] });
    const data = (o?.series as { data: { itemStyle?: { opacity?: number } }[] }[])[0].data;
    expect(data.map((d) => d.itemStyle?.opacity)).toEqual([0.2, 1, 0.2]);
  });

  it('story motion gives series stable ids so marks move instead of regrowing', () => {
    const o = buildOption({ type: 'bar', spec, result, theme: LIGHT });
    const story = withMotion(o, 'story');
    expect((story?.series as { id: string }[]).map((s) => s.id)).toEqual(['story-0']);
    expect(story?.animationDurationUpdate).toBeGreaterThan(0);
    expect(withMotion(o, 'none')?.animation).toBe(false);
    expect(withMotion(o, 'normal')).toBe(o);
    expect(withMotion(null, 'story')).toBeNull();
  });
});

describe('sharing stories', () => {
  it('shares only the chosen stories, and lets viewers query only their fields', async () => {
    const project = await loadProject(SAMPLE);
    expect(project.stories?.[0].slides).toHaveLength(7);
    const scope = { dashboardIds: [], explore: false, storyIds: ['profit-story'] };
    const shared = sharedProject(project, scope);
    expect(shared.stories?.map((s) => s.id)).toEqual(['profit-story']);
    expect(shared.dashboards).toEqual([]);
    expect(sharedProject(project, { dashboardIds: [], explore: false }).stories).toEqual([]);

    const allowed = dashboardFields(project, scope);
    const specs = storySpecs(project, ['profit-story']);
    expect(specs).toHaveLength(5);
    expect(allowed.has(fieldKey({ kind: 'column', table: 'products', column: 'subcategory' }))).toBe(true);
    // The story's views can run; a field no slide uses cannot.
    expect(() => viewerModel(project.model, scope, allowed, { model: project.model, spec: specs[0] })).not.toThrow();
    const other: VizSpec = { ...spec, columns: [{ id: 'x', field: { kind: 'column', table: 'customers', column: 'city' }, role: 'dimension' }] };
    expect(() => viewerModel(project.model, scope, allowed, { model: project.model, spec: other })).toThrow(ShareDenied);
  });
});
