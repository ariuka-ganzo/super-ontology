// The story editor: slides on the left, the slide as it will be presented in the middle, and its
// settings on the right. See docs/STORIES.md.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { chartFits, CHART_LABELS, viewShape } from '@shared/recommend/recommend';
import { chartSlide, highlightKey, moveSlide, newStory, slideLabel, textSlide, withChartType } from '@shared/story/story';
import { CHART_TYPES, type QueryResult, type Scalar, type Story, type StorySlide, type VizSpec } from '@shared/types';
import { bind, fmt } from '../chart/options';
import { MenuItem, Popover } from '../components/Popover';
import { SlideView, StoryPlayer, StoryPrint } from '../components/StoryPlayer';
import { newId } from '../ids';
import { useStore } from '../store';

export function StoryView(): React.JSX.Element {
  const storyId = useStore((s) => s.storyId);
  const story = useStore((s) => s.project.stories?.find((x) => x.id === storyId));
  if (!story)
    return (
      <div className="empty">
        <h2>Stories</h2>
        <span>
          A story is a set of slides that walk through your charts one point at a time, with a caption on each. Present it full screen or export it as a PDF.
        </span>
        <button
          className="primary"
          onClick={() => {
            const st = newStory(newId('s'), `Story ${(useStore.getState().project.stories?.length ?? 0) + 1}`);
            useStore.getState().update((p) => void (p.stories ??= []).push(st));
            useStore.getState().go('story', st.id);
          }}
        >
          New story
        </button>
      </div>
    );
  return <StoryEditor key={story.id} story={story} />;
}

/** A text input that saves when it loses focus, so typing is one undo step. */
function Commit({
  value,
  onCommit,
  multiline,
  ...rest
}: { value: string; onCommit: (v: string) => void; multiline?: boolean } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value'>): React.JSX.Element {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const done = (): void => {
    if (v !== value) onCommit(v);
  };
  if (multiline)
    return (
      <textarea
        value={v}
        rows={6}
        onChange={(e) => setV(e.target.value)}
        onBlur={done}
        placeholder={rest.placeholder}
        aria-label={rest['aria-label']}
        data-testid={(rest as Record<string, string>)['data-testid']}
      />
    );
  return (
    <input
      {...rest}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={done}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

function StoryEditor({ story }: { story: Story }): React.JSX.Element {
  const update = useStore((s) => s.update);
  const toast = useStore((s) => s.toast);
  const worksheets = useStore((s) => s.project.worksheets);
  const [selId, setSelId] = useState<string | null>(story.slides[0]?.id ?? null);
  const [presenting, setPresenting] = useState<number | null>(null);
  const [printing, setPrinting] = useState(false);
  const [addMenu, setAddMenu] = useState<HTMLElement | null>(null);
  const [result, setResult] = useState<QueryResult | null>(null);
  const [drag, setDrag] = useState<number | null>(null);

  const index = Math.max(
    0,
    story.slides.findIndex((s) => s.id === selId)
  );
  const slide = story.slides[index] as StorySlide | undefined;

  const editStory = useCallback(
    (fn: (s: Story) => void) =>
      update((p) => {
        const s = p.stories?.find((x) => x.id === story.id);
        if (s) fn(s);
      }),
    [update, story.id]
  );
  const editSlide = useCallback(
    (fn: (s: StorySlide) => void) =>
      editStory((st) => {
        const s = st.slides.find((x) => x.id === slide?.id);
        if (s) fn(s);
      }),
    [editStory, slide?.id]
  );

  const insert = (s: StorySlide): void => {
    editStory((st) => void st.slides.splice(story.slides.length ? index + 1 : 0, 0, s));
    setSelId(s.id);
  };

  const exportPdf = async (): Promise<void> => {
    try {
      const path = await window.ontology.exportPdf(story.name);
      if (path) toast('info', `Saved ${path}`);
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      document.body.classList.remove('printing-story');
      setPrinting(false);
    }
  };

  return (
    <div className="view">
      <div className="view-header">
        <Commit
          className="project-name"
          style={{ fontSize: 15, width: 220 }}
          aria-label="Story name"
          value={story.name}
          onCommit={(v) => v.trim() && editStory((s) => void (s.name = v.trim()))}
        />
        <span className="spacer" />
        <button onClick={(e) => setAddMenu(e.currentTarget)} data-testid="story-add-chart">
          + Chart slide
        </button>
        <button onClick={() => insert(textSlide(newId('sl')))} data-testid="story-add-text">
          + Text slide
        </button>
        <label className="row story-auto" title="Move to the next slide by itself when presenting">
          Autoplay
          <select
            value={story.autoplay ?? 0}
            onChange={(e) => editStory((s) => void (Number(e.target.value) ? (s.autoplay = Number(e.target.value)) : delete s.autoplay))}
            data-testid="story-autoplay"
          >
            <option value={0}>Off</option>
            {[3, 5, 8, 12, 20].map((n) => (
              <option key={n} value={n}>
                Every {n} s
              </option>
            ))}
          </select>
        </label>
        {!!story.autoplay && (
          <label className="row story-auto">
            <input type="checkbox" checked={!!story.loop} onChange={(e) => editStory((s) => void (e.target.checked ? (s.loop = true) : delete s.loop))} />
            Loop
          </label>
        )}
        <button
          onClick={() => {
            document.body.classList.add('printing-story');
            setPrinting(true);
          }}
          disabled={!story.slides.length || printing}
          data-testid="story-pdf"
        >
          Export PDF
        </button>
        <button
          className="primary"
          onClick={() => setPresenting(index)}
          disabled={!story.slides.length}
          data-testid="story-present"
          title="Present full screen from this slide"
        >
          ▶ Present
        </button>
        {addMenu && (
          <Popover anchor={addMenu} onClose={() => setAddMenu(null)}>
            {worksheets.length === 0 && (
              <div className="muted" style={{ padding: 8 }}>
                Make a worksheet first.
              </div>
            )}
            {worksheets.map((w) => (
              <MenuItem
                key={w.id}
                onClick={() => {
                  insert(chartSlide(newId('sl'), w));
                  setAddMenu(null);
                }}
              >
                {w.name}
              </MenuItem>
            ))}
          </Popover>
        )}
      </div>
      <div className="story-editor">
        <div className="story-slides" data-testid="story-slides">
          {story.slides.map((s, i) => (
            <div
              key={s.id}
              className={`story-thumb${s.id === slide?.id ? ' active' : ''}${drag === i ? ' dragging' : ''}`}
              onClick={() => setSelId(s.id)}
              onDoubleClick={() => setPresenting(i)}
              draggable
              onDragStart={(e) => {
                setDrag(i);
                e.dataTransfer.effectAllowed = 'move';
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (drag !== null && drag !== i) editStory((st) => void (st.slides = moveSlide(st.slides, drag, i)));
                setDrag(null);
              }}
              onDragEnd={() => setDrag(null)}
              data-testid="story-slide"
              title="Drag to reorder, double-click to present from here"
            >
              <span className="thumb-num">{i + 1}</span>
              <span className="thumb-kind">{s.kind === 'chart' ? '▦' : '¶'}</span>
              <span className="thumb-label">{slideLabel(s, worksheets)}</span>
            </div>
          ))}
          {story.slides.length === 0 && (
            <div className="muted story-hint">
              Add a chart slide from a worksheet, or a text slide. Each chart slide keeps the view as it is now, so you can change the worksheet and add it
              again to show the next step.
            </div>
          )}
        </div>
        <div className="story-stage">
          {slide ? (
            <div className="slide-frame" data-testid="story-stage">
              <SlideView slide={slide} onResult={setResult} />
            </div>
          ) : (
            <div className="empty">No slides yet.</div>
          )}
        </div>
        <div className="story-panel">
          {slide && (
            <SlidePanel
              slide={slide}
              index={index}
              count={story.slides.length}
              result={result}
              editSlide={editSlide}
              onMove={(to) => editStory((st) => void (st.slides = moveSlide(st.slides, index, to)))}
              onDuplicate={() => insert({ ...structuredClone(slide), id: newId('sl') })}
              onDelete={() => {
                const nextSel = story.slides[index + 1]?.id ?? story.slides[index - 1]?.id ?? null;
                editStory((st) => void (st.slides = st.slides.filter((x) => x.id !== slide.id)));
                setSelId(nextSel);
              }}
            />
          )}
        </div>
      </div>
      {presenting !== null && <StoryPlayer story={story} start={presenting} onClose={() => setPresenting(null)} />}
      {printing && <StoryPrint story={story} onReady={() => void exportPdf()} />}
    </div>
  );
}

function SlidePanel({
  slide,
  index,
  count,
  result,
  editSlide,
  onMove,
  onDuplicate,
  onDelete
}: {
  slide: StorySlide;
  index: number;
  count: number;
  result: QueryResult | null;
  editSlide: (fn: (s: StorySlide) => void) => void;
  onMove: (to: number) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}): React.JSX.Element {
  const model = useStore((s) => s.project.model);
  const ws = useStore((s) => s.project.worksheets.find((w) => w.id === slide.worksheetId));
  const go = useStore((s) => s.go);
  const spec = slide.spec;

  const types = useMemo(() => {
    if (!spec) return [];
    const shape = viewShape(spec, model);
    return CHART_TYPES.filter((t) => chartFits(t, shape) || t === spec.chartType);
  }, [spec, model]);

  // The first dimension's values, to pick which to highlight.
  const values = useMemo(() => {
    if (!spec || !result) return [] as { v: Scalar; label: string }[];
    try {
      const L = bind(spec, result);
      const d = L.dims[0];
      if (!d) return [];
      const seen = new Map<string, { v: Scalar; label: string }>();
      for (const r of result.rows) {
        const v = r[d.index];
        if (!seen.has(highlightKey(v))) seen.set(highlightKey(v), { v, label: fmt(d, v) });
        if (seen.size >= 60) break;
      }
      return [...seen.values()];
    } catch {
      return [];
    }
  }, [spec, result]);
  const chosen = new Set((slide.highlight ?? []).map(highlightKey));

  return (
    <div className="col story-form" data-testid="slide-panel">
      <div className="row">
        <h3 className="grow">
          Slide {index + 1} of {count}
        </h3>
        <button className="small ghost" onClick={() => onMove(index - 1)} disabled={index === 0} title="Move up" data-testid="slide-up">
          ↑
        </button>
        <button className="small ghost" onClick={() => onMove(index + 1)} disabled={index >= count - 1} title="Move down" data-testid="slide-down">
          ↓
        </button>
        <button className="small ghost" onClick={onDuplicate} title="Duplicate this slide" data-testid="slide-duplicate">
          ⧉
        </button>
        <button className="small ghost" onClick={onDelete} title="Delete this slide" data-testid="slide-delete">
          ✕
        </button>
      </div>
      <label className="col">
        <span className="field-label">Title</span>
        <Commit value={slide.title ?? ''} onCommit={(v) => editSlide((s) => void (v.trim() ? (s.title = v) : delete s.title))} data-testid="slide-title" />
      </label>
      <label className="col">
        <span className="field-label">{slide.kind === 'chart' ? 'Caption' : 'Text'}</span>
        <Commit
          multiline
          value={slide.text ?? ''}
          placeholder={
            slide.kind === 'chart' ? 'What should people notice? A blank line starts a paragraph; **bold** is bold.' : 'A blank line starts a paragraph.'
          }
          onCommit={(v) => editSlide((s) => void (v.trim() ? (s.text = v) : delete s.text))}
          data-testid="slide-text"
        />
      </label>
      {slide.kind === 'chart' && spec && (
        <>
          <div className="col">
            <span className="field-label">Caption position</span>
            <div className="segmented">
              {(['side', 'below'] as const).map((p) => (
                <button key={p} className={(slide.captionAt ?? 'side') === p ? 'active' : ''} onClick={() => editSlide((s) => void (s.captionAt = p))}>
                  {p === 'side' ? 'Beside' : 'Below'}
                </button>
              ))}
            </div>
          </div>
          <label className="col">
            <span className="field-label">Chart</span>
            <select
              value={spec.chartType}
              onChange={(e) => editSlide((s) => void (s.spec = withChartType(s.spec as VizSpec, e.target.value as VizSpec['chartType'])))}
              data-testid="slide-chart-type"
            >
              <option value="auto">Automatic</option>
              {types.map((t) => (
                <option key={t} value={t}>
                  {CHART_LABELS[t]}
                </option>
              ))}
            </select>
          </label>
          {values.length > 0 && (
            <div className="col">
              <div className="row">
                <span className="field-label grow">Highlight</span>
                {chosen.size > 0 && (
                  <button className="small ghost" onClick={() => editSlide((s) => void delete s.highlight)} data-testid="slide-highlight-clear">
                    Clear
                  </button>
                )}
              </div>
              <div className="story-values" data-testid="slide-highlight">
                {values.map(({ v, label }) => (
                  <label key={highlightKey(v)} className="row">
                    <input
                      type="checkbox"
                      checked={chosen.has(highlightKey(v))}
                      onChange={(e) =>
                        editSlide((s) => {
                          const rest = (s.highlight ?? []).filter((h) => highlightKey(h) !== highlightKey(v));
                          const list = e.target.checked ? [...rest, v] : rest;
                          if (list.length) s.highlight = list;
                          else delete s.highlight;
                        })
                      }
                    />
                    {label}
                  </label>
                ))}
              </div>
              <span className="faint">Highlighted values stand out; the others are dimmed.</span>
            </div>
          )}
          <div className="col">
            <span className="field-label">View</span>
            {ws ? (
              <>
                <span className="muted">
                  Captured from <b>{ws.name}</b>.
                </span>
                <div className="row">
                  <button
                    className="small"
                    onClick={() => editSlide((s) => void (s.spec = structuredClone(ws.spec)))}
                    title="Replace this slide's view with the worksheet's view as it is now"
                    data-testid="slide-recapture"
                  >
                    Update from worksheet
                  </button>
                  <button className="small ghost" onClick={() => go('worksheet', ws.id)}>
                    Open worksheet
                  </button>
                </div>
              </>
            ) : (
              <span className="muted">The worksheet this view came from was deleted; the slide keeps its own copy.</span>
            )}
          </div>
        </>
      )}
    </div>
  );
}
