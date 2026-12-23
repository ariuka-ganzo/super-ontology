// Starts layouts in the worker and hands their positions to the canvas, once per picture drawn.
import { createLayout, type LayoutJob } from '@shared/explore/layoutCore';

export type ToLayout = { type: 'start'; run: number; job: LayoutJob } | { type: 'drawn'; run: number } | { type: 'stop' };
export interface FromLayout {
  run: number;
  positions: Float32Array;
  done: boolean;
}

/** Main-thread time per picture when there is no worker. */
const FALLBACK_MS = 8;

export class LayoutClient {
  private worker: Worker | null = null;
  private run = 0;
  private frame = 0;
  private job: LayoutJob | null = null;

  constructor(private readonly onPositions: (positions: Float32Array, done: boolean) => void) {
    try {
      this.worker = new Worker(new URL('./layout.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (ev: MessageEvent<FromLayout>) => this.receive(ev.data);
      this.worker.onerror = () => this.withoutWorker();
    } catch {
      this.worker = null;
    }
  }

  /** Lays out a graph. A layout still running is dropped; its last positions are where the caller starts from. */
  start(job: LayoutJob): void {
    this.stop();
    this.job = job;
    if (this.worker) this.worker.postMessage({ type: 'start', run: this.run, job } satisfies ToLayout);
    else this.runHere(job);
  }

  stop(): void {
    this.run++;
    this.job = null;
    cancelAnimationFrame(this.frame);
    this.worker?.postMessage({ type: 'stop' } satisfies ToLayout);
  }

  dispose(): void {
    this.stop();
    this.worker?.terminate();
    this.worker = null;
  }

  private receive(m: FromLayout): void {
    if (m.run !== this.run) return;
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      if (m.done) this.job = null;
      this.onPositions(m.positions, m.done);
      if (!m.done) this.worker?.postMessage({ type: 'drawn', run: m.run } satisfies ToLayout);
    });
  }

  /** The worker could not start: carry on here, a few milliseconds per picture. */
  private withoutWorker(): void {
    this.worker?.terminate();
    this.worker = null;
    if (this.job) this.runHere(this.job);
  }

  private runHere(job: LayoutJob): void {
    const layout = createLayout(job);
    let left = job.iterations;
    const step = (): void => {
      const until = performance.now() + FALLBACK_MS;
      for (let i = 0; left > 0 && i < job.perFrame && (i === 0 || performance.now() < until); i++, left--) layout.step();
      const done = left <= 0;
      if (done) {
        layout.finish();
        this.job = null;
      } else this.frame = requestAnimationFrame(step);
      this.onPositions(layout.read(), done);
    };
    this.frame = requestAnimationFrame(step);
  }
}
