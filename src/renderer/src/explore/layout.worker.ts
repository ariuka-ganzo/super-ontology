// Runs the records graph's layout off the window's thread, so the window stays responsive while
// thousands of records settle. It sends positions only as fast as the window draws them.
import { createLayout, type Layout } from '@shared/explore/layoutCore';
import type { FromLayout, ToLayout } from './layoutClient';

const scope = globalThis as unknown as { postMessage(m: FromLayout, transfer: Transferable[]): void; onmessage: ((ev: MessageEvent<ToLayout>) => void) | null };

/** Milliseconds between two looks at the messages. */
const SLICE_MS = 20;

let current: { run: number; layout: Layout; left: number; perFrame: number; sinceFrame: number; drawn: boolean } | null = null;
let scheduled = false;

function schedule(): void {
  if (scheduled) return;
  scheduled = true;
  setTimeout(work, 0);
}

function work(): void {
  scheduled = false;
  const c = current;
  if (!c) return;
  const until = performance.now() + SLICE_MS;
  while (c.left > 0 && c.sinceFrame < c.perFrame && performance.now() < until) {
    c.layout.step();
    c.left--;
    c.sinceFrame++;
  }
  const done = c.left <= 0;
  if (done) c.layout.finish();
  if (done || c.drawn) {
    c.drawn = false;
    c.sinceFrame = 0;
    const positions = c.layout.read();
    scope.postMessage({ run: c.run, positions, done }, [positions.buffer]);
  }
  if (done) current = null;
  // Enough iterations for the next picture: wait until the last one is drawn.
  else if (c.sinceFrame < c.perFrame) schedule();
}

scope.onmessage = ({ data }) => {
  if (data.type === 'start') {
    current = { run: data.run, layout: createLayout(data.job), left: data.job.iterations, perFrame: data.job.perFrame, sinceFrame: 0, drawn: true };
    schedule();
  } else if (data.type === 'stop') current = null;
  else if (current && data.run === current.run) {
    current.drawn = true;
    schedule();
  }
};
