import { expect, test, type Page } from '@playwright/test';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, ROOT, tempDir } from './helpers';

// Captures the pictures and clips of the landing page (site/) from the real app, using only the
// fictional sample projects. Run with ONTOLOGY_SCREENSHOTS=1 ONTOLOGY_SITE=1, then
// `python scripts/build-site-media.py` turns test-results/site into site/media.
test.skip(!process.env['ONTOLOGY_SITE'], 'set ONTOLOGY_SITE=1 to capture the landing page media');

const OUT = join(ROOT, 'test-results', 'site');
/** Saves the window as it is drawn, at twice the size (page.screenshot would scale it down). */
async function picture(page: Page, name: string): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  await cdp.detach();
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
}

/** Records the page while `act` runs, as numbered JPEG frames with their times. */
async function clip(page: Page, name: string, act: () => Promise<void>): Promise<void> {
  const dir = join(OUT, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const times: number[] = [];
  cdp.on('Page.screencastFrame', (f) => {
    writeFileSync(join(dir, `${String(times.length).padStart(5, '0')}.jpg`), Buffer.from(f.data, 'base64'));
    times.push(f.metadata.timestamp ?? Date.now() / 1000);
    void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId });
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 95, maxWidth: 2880, maxHeight: 1800 });
  await act();
  await cdp.send('Page.stopScreencast');
  writeFileSync(join(dir, 'times.json'), JSON.stringify(times));
}

const sample = (...p: string[]): string => join(ROOT, 'samples', ...p);

test('dashboard, templates, story, sharing and Trust', async () => {
  test.setTimeout(240_000);
  // The sample project, with one more worksheet: a bar chart race.
  const dir = tempDir();
  cpSync(sample(), dir, { recursive: true });
  const file = join(dir, 'sample.ontology');
  const project = JSON.parse(readFileSync(file, 'utf8')) as { worksheets: object[] };
  const column = (table: string, name: string): object => ({ kind: 'column', table, column: name });
  project.worksheets.push({
    id: 'site-race',
    name: 'Subcategories over time',
    spec: {
      chartType: 'race',
      columns: [{ id: 'r1', field: column('orders', 'order_date'), role: 'dimension', dateLevel: 'quarter' }],
      rows: [{ id: 'r2', field: column('orders', 'sales'), role: 'measure', agg: 'SUM', format: { style: 'currency', currency: 'USD', decimals: 0 } }],
      color: { id: 'r3', field: column('products', 'subcategory'), role: 'dimension' },
      tooltip: [],
      filters: []
    }
  });
  writeFileSync(file, JSON.stringify(project));

  const { page, app } = await launch({ firstRun: false, files: [file] });
  const settle = (ms = 1500): Promise<void> => page.waitForTimeout(ms);
  await page.getByText('Sales overview').click();
  await expect(page.getByTestId('dashboard-canvas')).toBeVisible();
  await settle(2500);
  await picture(page, 'dashboard');

  const worksheet = (name: string): Promise<void> => page.locator('.nav-item').filter({ hasText: name }).first().click();
  await worksheet('Subcategory by region');
  for (const t of ['treemap', 'sankey']) {
    await page.getByTestId('chart-gallery').click();
    await page.getByTestId(`template-${t}`).click();
    await settle();
    await picture(page, t);
  }
  await page.getByTestId('chart-gallery').click();
  await settle(600);
  await picture(page, 'templates');
  await page.keyboard.press('Escape');

  await clip(page, 'race', async () => {
    await worksheet('Subcategories over time');
    await settle(16_000);
  });

  await page.getByTestId('nav-story').first().click();
  await page.getByTestId('story-slide').nth(2).click();
  await settle();
  await picture(page, 'story-editor');
  // Without full screen, so the clip has the window's size.
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setFullScreen = () => undefined;
  });
  await page.getByTestId('story-present').click();
  await settle(2500);
  await clip(page, 'story', async () => {
    await settle(1500);
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('ArrowRight');
      await settle(2600);
    }
  });
  await page.keyboard.press('Escape');
  await settle();

  await page.getByText('Sales overview').click();
  await page.getByTestId('share-button').click();
  await page.getByTestId('share-dialog').getByTestId('share-explore').check();
  await settle(600);
  await picture(page, 'share');
  await page.keyboard.press('Escape');

  await page.getByTestId('nav-trust').click();
  await settle();
  await picture(page, 'trust');
  const lineage = page.getByRole('tab', { name: /lineage/i });
  if (await lineage.count()) {
    await lineage.click();
    await settle();
    await picture(page, 'lineage');
  }

  await page.getByTestId('nav-explore').click();
  await page.getByRole('tab', { name: 'Patterns' }).click();
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-settled', 'true', { timeout: 20_000 });
  await settle();
  await picture(page, 'patterns');
  await app.close();
});

test('the record graph: whole, and a path', async () => {
  test.setTimeout(240_000);
  const { page, app } = await launch({ firstRun: false, files: [sample('recruiting', 'recruiting.ontology')] });
  const settle = (ms = 1500): Promise<void> => page.waitForTimeout(ms);
  await expect(page.getByLabel('Project name')).toHaveValue('Recruiting sample');
  await page.getByLabel('Toggle theme').click();
  await page.getByTestId('nav-explore').click();
  const canvas = page.getByTestId('record-canvas');
  const box = (await canvas.boundingBox())!;
  const zoom = async (steps: number): Promise<void> => {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < steps; i++) {
      await page.mouse.wheel(0, -120);
      await page.waitForTimeout(60);
    }
    await page.mouse.move(box.x + 4, box.y + box.height / 2);
  };

  const fit = async (): Promise<void> => {
    await page.getByRole('button', { name: 'Fit', exact: true }).click();
    await settle(2000);
  };

  // Every record in 3D, with nothing selected, turning slowly.
  await page.getByTestId('graph-mode').getByRole('tab', { name: 'Full graph' }).click();
  await page.getByTestId('per-type').selectOption('2500');
  await expect(page.getByTestId('records-status')).toContainText('1,456 records', { timeout: 30_000 });
  await settle(9000);
  await fit();
  await zoom(6);
  await settle(1000);
  await picture(page, 'full');
  const y = box.y + box.height * 0.9;
  await clip(page, 'graph', async () => {
    await page.mouse.move(box.x + box.width * 0.12, y);
    await page.mouse.down();
    for (let i = 1; i <= 260; i++) {
      await page.mouse.move(box.x + box.width * (0.12 + 0.0029 * i), y);
      await page.waitForTimeout(26);
    }
    await page.mouse.up();
  });

  // A path between two records, flat, with only the path drawn.
  await page.getByTestId('dims').getByRole('tab', { name: '2D' }).click();
  await page.getByTestId('filters-button').click();
  const panel = page.getByTestId('graph-filters');
  await panel.getByTestId('gf-path-from').fill('CA0001');
  await panel.getByTestId('gf-path-to').fill('Arfen Retail');
  await expect(panel.getByTestId('gf-path-result')).toContainText('Shortest: 2 links');
  await panel.getByTestId('gf-path-mode').getByRole('tab', { name: 'All paths' }).click();
  await settle(1500);
  await panel.getByTestId('gf-rest').getByRole('tab', { name: 'Hide' }).click();
  await settle(3000);
  await page.getByTestId('filters-button').click();
  await fit();
  await picture(page, 'path');
  await page.getByTestId('filters-button').click();
  await panel.getByTestId('gf-reset').click();
  await page.getByTestId('filters-button').click();

  // One job order with its candidates and client.
  await page.getByTestId('graph-mode').getByRole('tab', { name: 'Explored' }).click();
  const leaders = page.getByTestId('leaders').filter({ hasText: 'Most candidates' });
  await leaders.locator('.rec-leader').first().click();
  await expect(page.getByTestId('rank').first()).toBeVisible();
  await settle(4000);
  await fit();
  await picture(page, 'records');
  await app.close();
});
