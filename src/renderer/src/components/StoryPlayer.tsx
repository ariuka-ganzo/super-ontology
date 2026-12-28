// Story slides, the presenter that plays them, and the pages a story prints to. See docs/STORIES.md.
import { useCallback, useEffect, useRef, useState } from 'react';
import { paragraphs } from '@shared/story/story';
import type { QueryResult, Story, StorySlide } from '@shared/types';
import { ViewChart } from './ViewChart';

function Text({ text }: { text?: string }): React.JSX.Element {
  return (
    <>
      {paragraphs(text).map((runs, i) => (
        <p key={i}>{runs.map((r, j) => (r.bold ? <b key={j}>{r.text}</b> : <span key={j}>{r.text}</span>))}</p>
      ))}
    </>
  );
}

/**
 * One slide, scaled to its frame (sizes are in units of the frame's height). Consecutive chart slides
 * keep the same chart, so it morphs from one slide's state to the next instead of being redrawn.
 */
export function SlideView({
  slide,
  motion = 'story',
  onResult
}: {
  slide: StorySlide;
  motion?: 'story' | 'none';
  onResult?: (r: QueryResult | null) => void;
}): React.JSX.Element {
  if (slide.kind === 'text')
    return (
      <div className="slide slide-text" data-testid="slide">
        <div className="slide-words fade-in" key={slide.id}>
          {slide.title && <h1>{slide.title}</h1>}
          <Text text={slide.text} />
        </div>
      </div>
    );
  const hasWords = !!(slide.title?.trim() || slide.text?.trim());
  return (
    <div className={`slide slide-chart caption-${slide.captionAt ?? 'side'}${hasWords ? '' : ' no-words'}`} data-testid="slide">
      <div className="slide-words fade-in" key={slide.id}>
        {slide.title && <h2>{slide.title}</h2>}
        <Text text={slide.text} />
      </div>
      <div className="slide-chart-box">
        {slide.spec ? (
          <ViewChart spec={slide.spec} highlight={slide.highlight} motion={motion} onResult={onResult} />
        ) : (
          <div className="empty">This slide has no chart.</div>
        )}
      </div>
    </div>
  );
}

/**
 * Plays a story: full screen in the app, or inside the page in a shared link. Arrow keys, Page Up and
 * Down, Space, Home and End move between slides; Esc closes; P plays or pauses.
 */
export function StoryPlayer({
  story,
  start = 0,
  onClose,
  inline
}: {
  story: Story;
  start?: number;
  onClose?: () => void;
  inline?: boolean;
}): React.JSX.Element {
  const count = story.slides.length;
  const [index, setIndex] = useState(Math.min(start, Math.max(0, count - 1)));
  const [playing, setPlaying] = useState(!!story.autoplay && !inline);
  const root = useRef<HTMLDivElement>(null);

  const go = useCallback((i: number) => setIndex(Math.max(0, Math.min(count - 1, i))), [count]);
  const next = useCallback(() => {
    if (index < count - 1) setIndex(index + 1);
    else if (story.loop && playing) setIndex(0);
    else setPlaying(false);
  }, [index, count, story.loop, playing]);

  useEffect(() => {
    if (index >= count) setIndex(Math.max(0, count - 1));
  }, [index, count]);

  // Presenting from the app puts the window in full screen (the app's main process does it: a page's
  // own request comes too late after the click and is refused), and takes it out when it ends.
  // In a shared link the player asks the browser for full screen when its button is pressed.
  const [full, setFull] = useState(false);
  // What was last asked of the window, at once: a key pressed before the window has answered (or
  // changed) toggles from there, not from a state that is about to change.
  const wantFull = useRef(false);
  const askFull = useCallback((on: boolean) => {
    wantFull.current = on;
    setFull(on);
    void window.ontology.setFullScreen(on).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (inline) {
      const onChange = (): void => setFull(document.fullscreenElement === root.current);
      document.addEventListener('fullscreenchange', onChange);
      return () => document.removeEventListener('fullscreenchange', onChange);
    }
    askFull(true);
    return () => {
      wantFull.current = false;
      void window.ontology.setFullScreen(false).catch(() => undefined);
    };
  }, [inline, askFull]);
  const toggleFull = useCallback(() => {
    if (inline) {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      else void root.current?.requestFullscreen?.().catch(() => undefined);
      return;
    }
    askFull(!wantFull.current);
  }, [inline, askFull]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (inline && !root.current?.contains(document.activeElement) && document.activeElement !== document.body) return;
      const k = e.key;
      if (k === 'ArrowRight' || k === 'PageDown' || k === ' ' || k === 'Enter') next();
      else if (k === 'ArrowLeft' || k === 'PageUp' || k === 'Backspace') go(index - 1);
      else if (k === 'Home') go(0);
      else if (k === 'End') go(count - 1);
      else if (k === 'Escape' && !inline) onClose?.();
      else if (k.toLowerCase() === 'p' && story.autoplay) setPlaying((p) => !p);
      else if (k.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey) toggleFull();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [next, go, index, count, inline, onClose, story.autoplay, toggleFull]);

  useEffect(() => {
    if (!playing || !story.autoplay) return;
    const t = setTimeout(next, story.autoplay * 1000);
    return () => clearTimeout(t);
  }, [playing, index, story.autoplay, next]);

  const slide = story.slides[index];
  return (
    <div ref={root} className={`story-player${inline ? ' inline' : ''}`} data-testid="story-player" tabIndex={-1}>
      {playing && story.autoplay ? <div className="player-progress" key={index} style={{ animationDuration: `${story.autoplay}s` }} /> : null}
      <div className="player-stage">
        <div className="slide-frame">{slide ? <SlideView slide={slide} /> : <div className="empty">This story has no slides yet.</div>}</div>
      </div>
      <div className="player-bar">
        <button className="ghost" onClick={() => go(index - 1)} disabled={index === 0} aria-label="Previous slide" data-testid="player-prev">
          ‹
        </button>
        <div className="player-dots">
          {story.slides.map((s, i) => (
            <button
              key={s.id}
              className={`player-dot${i === index ? ' active' : ''}`}
              onClick={() => go(i)}
              aria-label={`Slide ${i + 1}`}
              title={s.title || `Slide ${i + 1}`}
              data-testid="player-dot"
            />
          ))}
        </div>
        <button className="ghost" onClick={next} disabled={index >= count - 1 && !(story.loop && playing)} aria-label="Next slide" data-testid="player-next">
          ›
        </button>
        <span className="player-count" data-testid="player-count">
          {count ? index + 1 : 0} / {count}
        </span>
        <span className="spacer" />
        {!!story.autoplay && (
          <button className="ghost small" onClick={() => setPlaying((p) => !p)} data-testid="player-play" title="Play or pause (P)">
            {playing ? '❚❚ Pause' : '▶ Play'}
          </button>
        )}
        <button
          className="ghost small"
          onClick={toggleFull}
          data-testid="player-fullscreen"
          aria-pressed={full}
          title={full ? 'Leave full screen (F)' : 'Full screen (F)'}
        >
          {full ? '⤡ Exit full screen' : '⤢ Full screen'}
        </button>
        {onClose && (
          <button className="ghost small" onClick={onClose} data-testid="player-close" title="End the presentation (Esc)">
            ✕ Close
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Every slide of a story, one per page, for exporting a PDF. Charts draw without animation; `onReady`
 * fires once every chart has its data (or after a while, so a failing query cannot block the export).
 */
export function StoryPrint({ story, onReady }: { story: Story; onReady: () => void }): React.JSX.Element {
  const charts = story.slides.filter((s) => s.kind === 'chart' && s.spec).length;
  const done = useRef(new Set<string>());
  const fired = useRef(false);
  const ready = useRef(onReady);
  ready.current = onReady;

  const fire = useCallback(() => {
    if (fired.current) return;
    fired.current = true;
    setTimeout(() => ready.current(), 400);
  }, []);

  useEffect(() => {
    if (charts === 0) fire();
    const t = setTimeout(fire, 15_000);
    return () => clearTimeout(t);
  }, [charts, fire]);

  return (
    <div className="story-print" data-testid="story-print">
      {story.slides.map((s) => (
        <div className="story-page" key={s.id}>
          <div className="slide-frame">
            <SlideView
              slide={s}
              motion="none"
              onResult={(r) => {
                if (!r) return;
                done.current.add(s.id);
                if (done.current.size >= charts) fire();
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
