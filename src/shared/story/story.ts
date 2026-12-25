// Stories: slides of charts and text, presented one after another. See docs/STORIES.md.
//
// A chart slide keeps its own copy of a worksheet's view (its "state"): its fields, filters and chart
// type as they were when the slide was added, plus values to highlight. Changing the worksheet later
// leaves the slide as it is, so a story can show one chart in several states, slide after slide.
import type { Project, Scalar, Story, StorySlide, VizSpec, Worksheet } from '../types';

export function newStory(id: string, name: string): Story {
  return { id, name, slides: [] };
}

/** A chart slide showing the worksheet's view as it is now. */
export function chartSlide(id: string, ws: Worksheet): StorySlide {
  return { id, kind: 'chart', worksheetId: ws.id, spec: structuredClone(ws.spec), title: ws.name, captionAt: 'side' };
}

export function textSlide(id: string): StorySlide {
  return { id, kind: 'text', title: 'Title', text: 'Write the point of this story here.' };
}

/** The slides with the one at `from` moved to `to`. */
export function moveSlide(slides: StorySlide[], from: number, to: number): StorySlide[] {
  if (from === to || from < 0 || from >= slides.length) return slides;
  const out = slides.slice();
  const [s] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(to, out.length)), 0, s);
  return out;
}

/** The slide's view with another chart type, keeping everything else. */
export function withChartType(spec: VizSpec, chartType: VizSpec['chartType']): VizSpec {
  return { ...spec, chartType };
}

/** A short name for a slide in lists: its title, else its worksheet's name, else its kind. */
export function slideLabel(slide: StorySlide, worksheets: Worksheet[]): string {
  if (slide.title?.trim()) return slide.title.trim();
  if (slide.kind === 'chart') return worksheets.find((w) => w.id === slide.worksheetId)?.name ?? 'Chart';
  return 'Text';
}

export interface TextRun {
  text: string;
  bold: boolean;
}

/** Caption text as paragraphs of runs: a blank line starts a paragraph, **bold** is bold. */
export function paragraphs(text: string | undefined): TextRun[][] {
  if (!text?.trim()) return [];
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) =>
      p
        .split(/(\*\*[^*]+\*\*)/)
        .filter(Boolean)
        .map((part) =>
          part.startsWith('**') && part.endsWith('**') && part.length > 4 ? { text: part.slice(2, -2), bold: true } : { text: part, bold: false }
        )
    );
}

/** The key a highlighted value is compared by: values of any type, as the chart's first dimension holds them. */
export function highlightKey(v: Scalar): string {
  return JSON.stringify(v);
}

/** The views every slide of the stories shows, for sharing: a viewer may run only these. */
export function storySpecs(p: Pick<Project, 'stories'>, ids: string[]): VizSpec[] {
  const set = new Set(ids);
  return (p.stories ?? []).filter((s) => set.has(s.id)).flatMap((s) => s.slides.flatMap((sl) => (sl.kind === 'chart' && sl.spec ? [sl.spec] : [])));
}
