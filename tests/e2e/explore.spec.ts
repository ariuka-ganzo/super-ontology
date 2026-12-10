import { expect, test, type Page } from '@playwright/test';
import { launch, shot, type Launched } from './helpers';

let l: Launched;
test.beforeEach(async () => {
  // The sample project opens on first launch.
  l = await launch();
});
test.afterEach(async () => {
  expect(l.errors).toEqual([]);
  await l.app.close();
});

/** Opens a value's panel through search: the first match, or the one whose label starts with `exact`. */
async function openValue(page: Page, text = 'a', exact = false): Promise<void> {
  await page.getByLabel('Find a value').fill(text);
  const results = page.getByTestId('search-results').getByRole('button');
  await (exact ? results.filter({ hasText: new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }) : results).first().click();
  await expect(page.getByTestId('node-panel')).toBeVisible();
}

test('explores the sample: suggests a graph, writes a briefing, ranks insights, explains a value, and follows the timeline', async () => {
  const { page } = l;
  await expect(page.getByTestId('dashboard-canvas')).toBeVisible();
  const started = Date.now();
  await page.getByTestId('nav-explore').click();
  await page.getByRole('tab', { name: 'Patterns' }).click();

  // A suggested exploration builds on its own.
  const canvas = page.getByTestId('graph-canvas');
  await expect(canvas).toHaveAttribute('data-settled', 'true', { timeout: 20_000 });
  const firstGraphMs = Date.now() - started;
  expect(Number(await canvas.getAttribute('data-nodes'))).toBeGreaterThan(10);
  expect(Number(await canvas.getAttribute('data-edges'))).toBeGreaterThan(5);
  await expect(page.getByTestId('explore-fields').locator('.pill')).not.toHaveCount(0);
  await expect(page.getByTestId('graph-unavailable')).toHaveCount(0);
  await expect(page.getByTestId('explore-legend')).toContainText('more than expected');

  // Hovering a value shows its card: name, field, amount and trend.
  const box = await canvas.boundingBox();
  if (!box) throw new Error('graph not visible');
  let card = false;
  for (let y = box.y + 100; y < box.y + box.height - 60 && !card; y += 14)
    for (let x = box.x + 100; x < box.x + box.width - 100 && !card; x += 14) {
      await page.mouse.move(x, y);
      card = await page.getByTestId('node-card').isVisible();
    }
  expect(card).toBe(true);
  await expect(page.getByTestId('node-card')).toContainText(/\d/);
  await expect(page.getByTestId('node-card').locator('svg.node-card-spark')).toBeVisible();
  await page.mouse.move(box.x + 4, box.y + box.height - 4);
  await expect(page.getByTestId('node-card')).toHaveCount(0);

  // The briefing comes first: the latest quarter against the one before, then what drove it.
  await expect(page.getByTestId('briefing-headline')).toHaveText(/ was .+, (up|down) \d+% on the \d+ \w+s before \(.+\)\.$|about the same as/);
  await expect(page.getByTestId('briefing-item').first()).not.toBeEmpty();
  await page.getByTestId('copy-briefing').click();
  await expect(page.getByText('Copied the briefing.')).toBeVisible();
  await shot(page, 'explore-overview');

  // Ranked, explained insights.
  await page.getByTestId('tab-insights').click();
  const insights = page.getByTestId('insight');
  await expect(insights.first()).toBeVisible();
  expect(await insights.count()).toBeGreaterThan(3);
  await expect(insights.first().locator('.insight-detail')).not.toBeEmpty();

  // Clicking an insight highlights it; clicking again clears it.
  await insights.first().click();
  await expect(insights.first()).toHaveClass(/active/);
  await insights.first().click();
  await expect(insights.first()).not.toHaveClass(/active/);

  // Find a value and read its story.
  await openValue(page);
  await expect(page.getByTestId('node-amount')).not.toBeEmpty();
  await expect(page.getByTestId('drivers')).toContainText('What makes it different');
  await shot(page, 'explore-node');

  // Move the time window: the graph follows quickly and keeps its nodes.
  const nodesBefore = await canvas.getAttribute('data-nodes');
  const status = page.getByTestId('explore-status');
  await page.getByRole('button', { name: 'All time' }).click();
  await expect(page.getByTestId('timeline-window')).toContainText('all time');
  await expect(status).not.toContainText('Updating');
  const ms = Number((await status.textContent())?.match(/(\d+) ms/)?.[1]);
  expect(ms).toBeLessThan(3000);
  expect(await canvas.getAttribute('data-nodes')).toBe(nodesBefore);
  await page.getByRole('button', { name: 'Latest' }).click();
  await expect(page.getByTestId('timeline-window')).toContainText('compared with');

  // Colour by change, and send a value to a worksheet.
  await page.getByRole('button', { name: 'Colour: change' }).click();
  await shot(page, 'explore-change');
  await page.getByRole('button', { name: 'Open in worksheet' }).click();
  await expect(page.getByTestId('chart-box')).toBeVisible();
  await expect(page.getByTestId('view-error')).toHaveCount(0);

  console.log(`Explore on the sample: first graph in ${firstGraphMs} ms, window change ${ms} ms`);
});

test('searches around a value, shows its rows, and runs a what-if scenario', async () => {
  const { page } = l;
  await expect(page.getByTestId('dashboard-canvas')).toBeVisible();
  await page.getByTestId('nav-explore').click();
  await page.getByRole('tab', { name: 'Patterns' }).click();
  const canvas = page.getByTestId('graph-canvas');
  await expect(canvas).toHaveAttribute('data-settled', 'true', { timeout: 20_000 });
  const nodes = Number(await canvas.getAttribute('data-nodes'));

  // Its rows, largest first.
  await openValue(page);
  const title = (await page.getByTestId('node-title').textContent()) ?? '';
  await page.getByTestId('show-records').click();
  const rows = page.getByTestId('records-table').locator('tbody tr');
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThan(0);

  // Search around: pull in another field's values; they join the graph next to the value.
  await page.getByTestId('expand-node').click();
  await page.getByRole('menuitem').first().click();
  await expect(page.getByTestId('expansion')).toHaveCount(1);
  await expect.poll(async () => Number(await canvas.getAttribute('data-nodes')), { timeout: 15_000 }).toBeGreaterThan(nodes);
  await expect(page.locator('.explore-legend')).toContainText('pulled in');
  await expect(canvas).toHaveAttribute('data-settled', 'true', { timeout: 20_000 });
  await shot(page, 'explore-expand');

  // What if this value grew by half? The engine recomputes the graph; the side panel explains it.
  await page.getByTestId('node-whatif').getByRole('button', { name: '+50%' }).click();
  await expect(page.getByTestId('whatif-bar')).toContainText(title.trim());
  await expect(page.getByTestId('whatif-bar')).toContainText('Sizes and colours show the scenario against actual.', { timeout: 15_000 });
  await expect(page.getByTestId('node-scenario')).toContainText('+50%');
  await page.getByRole('button', { name: '← Back' }).click();
  await expect(page.getByTestId('tab-whatif')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('whatif-total')).toContainText('would be');
  expect(await page.getByTestId('whatif-effect').count()).toBeGreaterThan(1);
  await shot(page, 'explore-whatif');

  // Clearing the scenario returns to the actual graph.
  await page.getByTestId('whatif-bar').getByRole('button', { name: 'Clear' }).click();
  await expect(page.getByTestId('whatif-bar')).toHaveCount(0);
  await expect(page.getByTestId('tab-whatif')).toHaveCount(0);

  // Collapse the expansion: the graph goes back to its own values.
  await openValue(page, title.trim(), true);
  await page.getByTestId('expansion').getByRole('button').click();
  await expect.poll(async () => Number(await canvas.getAttribute('data-nodes')), { timeout: 15_000 }).toBe(nodes);
});
