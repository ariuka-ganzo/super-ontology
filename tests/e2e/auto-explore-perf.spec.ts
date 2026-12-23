import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, ROOT, shot } from './helpers';

// A benchmark, not a check: how smooth the window stays while auto-explore grows a graph over
// 526,240 rows. Timings depend on the computer, so it only runs when asked for:
//   ONTOLOGY_PERF=1 npx playwright test auto-explore-perf
const BUDGET = process.env['ONTOLOGY_PERF_BUDGET'] ?? '5000';

interface Perf {
  frames: number[];
  long: number[];
  start: number;
}

for (const dims of ['2D', '3D'] as const)
  test(`auto-explore stays smooth in ${dims}`, async () => {
    test.skip(!process.env['ONTOLOGY_PERF'], 'set ONTOLOGY_PERF=1 to run the benchmark');
    test.setTimeout(900_000);
    const dir = mkdtempSync(join(tmpdir(), 'ontology-perf-'));
    execFileSync(process.execPath, [join(ROOT, 'scripts', 'generate-marketplace.mjs'), dir]);
    const l = await launch({ firstRun: false, files: [join(dir, 'marketplace.ontology')] });
    const { page } = l;
    // A window behind others is slowed to one frame a second, which would hide what is measured.
    await l.app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      w.webContents.setBackgroundThrottling(false);
      w.setAlwaysOnTop(true);
    });
    try {
      await expect(page.getByLabel('Project name')).toHaveValue('Marketplace (generated)', { timeout: 60_000 });
      await page.getByTestId('nav-explore').click();
      await page.getByRole('tab', { name: 'Records' }).click();
      await page.getByRole('tab', { name: dims, exact: true }).click();
      await page.getByTestId('auto-explore-button').click();
      await page.getByTestId('auto-budget').selectOption(BUDGET);
      await page.evaluate(() => {
        const p: Perf = { frames: [], long: [], start: performance.now() };
        (window as unknown as { __perf: Perf }).__perf = p;
        let last = performance.now();
        const tick = (now: number): void => {
          p.frames.push(now - last);
          last = now;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) p.long.push(e.duration);
        }).observe({ entryTypes: ['longtask'] });
      });
      const read = (): Promise<Record<string, number>> =>
        page.evaluate(() => {
          const p = (window as unknown as { __perf: Perf }).__perf;
          const s = [...p.frames].sort((a, b) => a - b);
          const at = (q: number): number => Math.round(s[Math.min(s.length - 1, Math.floor(s.length * q))] ?? 0);
          const elapsed = performance.now() - p.start;
          const blocked = p.long.reduce((n, x) => n + x, 0);
          return {
            seconds: Math.round(elapsed / 100) / 10,
            fps: Math.round((p.frames.length / elapsed) * 10_000) / 10,
            medianFrameMs: at(0.5),
            p95FrameMs: at(0.95),
            worstFrameMs: at(1),
            blockedPercent: Math.round((100 * blocked) / elapsed)
          };
        });
      await page.getByTestId('auto-apply').click();
      await expect(page.getByTestId('auto-status')).toHaveAttribute('data-done', /budget|complete/, { timeout: 800_000 });
      const explored = await read();
      await expect(page.getByTestId('record-canvas')).toHaveAttribute('data-settled', 'true', { timeout: 300_000 });
      const settled = await read();
      const canvas = page.getByTestId('record-canvas');
      const size = { nodes: await canvas.getAttribute('data-nodes'), edges: await canvas.getAttribute('data-edges') };
      console.log(`PERF ${dims} ${JSON.stringify({ size, explored, settled })}`);
      // The camera takes a moment to show all of it.
      await page.waitForTimeout(1200);
      await shot(page, `auto-explore-perf-${dims}`);
      expect(size.nodes).toBe(BUDGET);
    } finally {
      await l.app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
