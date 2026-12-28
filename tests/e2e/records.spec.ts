import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { launch, ROOT, shot, type Launched } from './helpers';

let l: Launched;

test.beforeAll(async () => {
  l = await launch({ firstRun: false, files: [join(ROOT, 'samples', 'recruiting', 'recruiting.ontology')] });
  await expect(l.page.getByLabel('Project name')).toHaveValue('Recruiting sample');
});

test.afterAll(async () => {
  expect(l.errors).toEqual([]);
  await l.app.close();
});

test('dives from job order to candidates to job orders, with answers at every step', async () => {
  const { page } = l;
  await page.getByTestId('nav-explore').click();
  await expect(page.getByRole('tab', { name: 'Records' })).toHaveAttribute('aria-selected', 'true');

  // It starts at the type with the most links, with the records that link to the most others.
  const canvas = page.getByTestId('record-canvas');
  const panel = page.getByTestId('records-panel');
  await expect(page.getByTestId('type-count')).toHaveText('220 job orders');
  // Each opened a little, so the first picture is connected.
  await expect.poll(async () => Number(await canvas.getAttribute('data-edges'))).toBeGreaterThan(5);
  const leaders = panel.getByTestId('leaders').filter({ hasText: 'Most candidates' });
  await expect(leaders.locator('.rec-leader')).toHaveCount(5);
  await expect(panel.getByTestId('breakdown').first()).toContainText('by status');
  await shot(page, 'records-start');

  // Clicking a job order brings in its candidates and its client, and says how it compares.
  const jobTitle = (await leaders.locator('.rec-leader .rec-bar-label').first().textContent()) ?? '';
  await leaders.locator('.rec-leader').first().click();
  await expect(page.getByTestId('record-title')).toHaveText(jobTitle);
  await expect(page.getByTestId('record-details')).toContainText('salary');
  const candidates = panel.getByTestId('link-section').filter({ has: page.locator('h3', { hasText: 'Candidates' }) });
  await expect(candidates.getByTestId('rank')).toContainText('#1 of 220');
  await expect(candidates.getByTestId('breakdown').first()).toContainText('by status');
  await expect(candidates.locator('.rec-item')).not.toHaveCount(0);
  await expect(
    panel
      .getByTestId('link-section')
      .filter({ has: page.locator('h3', { hasText: 'Clients' }) })
      .locator('.rec-item')
  ).toHaveCount(1);
  await expect.poll(async () => Number(await canvas.getAttribute('data-nodes'))).toBeGreaterThan(15);
  await expect(canvas).toHaveAttribute('data-settled', 'true');
  await expect(page.getByTestId('records-trail').locator('button')).toHaveCount(1);
  await shot(page, 'records-job');

  // More candidates than the first dive shows.
  const more = candidates.getByTestId('show-more');
  if (await more.isVisible()) {
    const before = await candidates.locator('.rec-item').count();
    await more.click();
    await expect.poll(() => candidates.locator('.rec-item').count()).toBeGreaterThan(before);
  }

  // A candidate: the job orders they applied to, each with its application's status.
  const cand = candidates.locator('.rec-item').first();
  const candName = (await cand.locator('.rec-item-label').textContent()) ?? '';
  await expect(cand.locator('.rec-item-detail')).toHaveText(/Applied|Screening|Interview|Offer|Hired|Rejected/);
  await cand.click();
  await expect(page.getByTestId('record-title')).toHaveText(candName);
  const jobs = panel.getByTestId('link-section').filter({ has: page.locator('h3', { hasText: 'Job orders' }) });
  await expect(jobs.locator('.rec-item').filter({ hasText: jobTitle })).toHaveCount(1);
  await expect(page.getByTestId('records-trail').locator('button')).toHaveCount(2);

  // Back along the path.
  await page.getByTestId('records-trail').locator('button').first().click();
  await expect(page.getByTestId('record-title')).toHaveText(jobTitle);

  // Hovering a record shows its card.
  const box = await canvas.boundingBox();
  if (!box) throw new Error('graph not visible');
  let card = false;
  for (let y = box.y + 60; y < box.y + box.height - 40 && !card; y += 12)
    for (let x = box.x + 40; x < box.x + box.width - 40 && !card; x += 12) {
      await page.mouse.move(x, y);
      card = await page.getByTestId('node-card').isVisible();
    }
  expect(card).toBe(true);
  await page.mouse.move(box.x + 2, box.y + box.height - 2);

  // Search finds a record of any type.
  await page.getByLabel('Find a record').fill(candName.slice(0, 6));
  await page
    .getByTestId('record-matches')
    .getByRole('button', { name: new RegExp(candName) })
    .click();
  await expect(page.getByTestId('record-title')).toHaveText(candName);
});

test('links can be chosen, and filters narrow every dive', async () => {
  const { page } = l;
  const panel = page.getByTestId('records-panel');
  await page.getByTestId('nav-explore').click();
  await page.getByRole('tab', { name: 'Records' }).click();

  // Candidates who share a city become linked through the city.
  await page.getByTestId('links-button').click();
  await page.getByTestId('links-menu').getByRole('menuitem', { name: 'Candidates with the same city' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('links-button')).toHaveText('Links (3)');

  // Only hired applications.
  await page.getByTestId('type-chips').getByRole('button', { name: 'Applications' }).click();
  await page.getByTestId('add-filter').click();
  await page.getByRole('menuitem', { name: 'status' }).click();
  await page.getByRole('dialog').getByText('Hired', { exact: true }).click();
  await page.getByRole('button', { name: 'Apply filter' }).click();
  await expect(page.getByTestId('type-filters')).toContainText('status: Hired');
  await expect(page.getByTestId('type-count')).toHaveText(/^\d+ applications after filters$/);

  await page.getByTestId('type-chips').getByRole('button', { name: 'Candidates' }).click();
  const leaders = panel.getByTestId('leaders').filter({ hasText: 'Most job orders' });
  await leaders.locator('.rec-leader').first().click();
  const jobs = panel.getByTestId('link-section').filter({ has: page.locator('h3', { hasText: 'Job orders' }) });
  await expect(jobs.locator('.rec-item')).not.toHaveCount(0);
  for (const d of await jobs.locator('.rec-item-detail').allTextContents()) expect(d).toContain('Hired');
  await expect(panel.getByTestId('link-section').filter({ has: page.locator('h3', { hasText: 'Same city' }) })).toBeVisible();
  await shot(page, 'records-filtered');

  // Patterns are one click away, and back.
  await page.getByRole('tab', { name: 'Patterns' }).click();
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-settled', 'true', { timeout: 20_000 });
  await page.getByRole('tab', { name: 'Records' }).click();
  await expect(page.getByTestId('record-canvas')).toBeVisible();

  // The graph is 3D by default and can be drawn flat; the records shown stay.
  const canvas = page.getByTestId('record-canvas');
  await expect(canvas).toHaveAttribute('data-dims', '3d');
  const shown = Number(await canvas.getAttribute('data-nodes'));
  await page.getByTestId('dims').getByRole('tab', { name: '2D' }).click();
  await expect(canvas).toHaveAttribute('data-dims', '2d');
  await expect.poll(async () => Number(await canvas.getAttribute('data-nodes'))).toBe(shown);
  await page.getByTestId('dims').getByRole('tab', { name: '3D' }).click();
  await expect(canvas).toHaveAttribute('data-dims', '3d');
});

test('switches to the full graph and narrows it with the filter panel', async () => {
  // A fresh start: the tests above turn links and filters on, which change every count.
  const own = await launch({ firstRun: false, files: [join(ROOT, 'samples', 'recruiting', 'recruiting.ontology')] });
  try {
    await fullGraph(own);
    expect(own.errors).toEqual([]);
  } finally {
    await own.app.close();
  }
});

async function fullGraph({ page }: Launched): Promise<void> {
  await expect(page.getByLabel('Project name')).toHaveValue('Recruiting sample');
  await page.getByTestId('nav-explore').click();
  const canvas = page.getByTestId('record-canvas');
  const status = page.getByTestId('records-status');
  // Flat: this is about the filters, and CI machines have no graphics card. Drawing 1,456 records in
  // 3D in software can keep the Windows runner's page too busy to answer (the 3D graph is tested above).
  await page.getByTestId('dims').getByRole('tab', { name: '2D' }).click();
  await expect(canvas).toHaveAttribute('data-dims', '2d');

  // Every candidate, job order and client, with the applications drawn as links.
  await page.getByTestId('graph-mode').getByRole('tab', { name: 'Full graph' }).click();
  await expect(status).toContainText('records', { timeout: 30_000 });
  await expect(page.getByTestId('full-note')).toContainText('1,000 of 1,200 Candidates loaded');
  await page.getByTestId('per-type').selectOption('2500');
  await expect(page.getByTestId('full-note')).toHaveCount(0, { timeout: 30_000 });
  await expect(status).toContainText('1,456 records');
  await expect(status).toContainText('2,512 links');
  await expect(canvas).toHaveAttribute('data-edges', '2512');
  await shot(page, 'records-full');

  // Leaving out a type dims its records and their links in place; the graph keeps its shape.
  await page.getByTestId('filters-button').click();
  const panel = page.getByTestId('graph-filters');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('gf-rest').getByRole('tab', { name: 'Dim' })).toHaveAttribute('aria-selected', 'true');
  await panel.getByTestId('gf-type-clients').uncheck();
  await expect(page.getByTestId('filters-button')).toHaveText('Filters (1)');
  await expect(status).toContainText('1,420 of 1,456 records');
  await expect(status).toContainText('2,292 of 2,512 links lit');
  await expect(status).toHaveAttribute('data-links', '2292');
  await expect(canvas).toHaveAttribute('data-nodes', '1456');
  await expect(canvas).toHaveAttribute('data-edges', '2512');

  // Only hires: links whose details say Hired stay lit.
  await panel.getByTestId('gf-outcome-bad').uncheck();
  await panel.getByTestId('gf-outcome-other').uncheck();
  await expect.poll(async () => Number(await status.getAttribute('data-links'))).toBeLessThan(2292);
  expect(Number(await status.getAttribute('data-links'))).toBeGreaterThan(0);
  await expect(canvas).toHaveAttribute('data-edges', '2512');
  await shot(page, 'records-full-dimmed');

  // Or hidden: then only the matches are drawn.
  const lit = Number(await status.getAttribute('data-links'));
  await panel.getByTestId('gf-rest').getByRole('tab', { name: 'Hide' }).click();
  await expect(canvas).toHaveAttribute('data-edges', String(lit));
  await expect(status).not.toContainText('lit');
  await shot(page, 'records-full-filtered');

  // A path between two records: Arar Galtor applied to an Accountant job of Arfen Retail.
  await panel.getByTestId('gf-reset').click();
  await panel.getByTestId('gf-rest').getByRole('tab', { name: 'Dim' }).click();
  // The search finds a record by its code as well as its name.
  await panel.getByTestId('gf-search').fill('CA0001');
  await panel.getByLabel('With what they link to').uncheck();
  await expect(status).toContainText('1 of 1,456 records');
  await panel.getByTestId('gf-search').fill('');
  await panel.getByLabel('With what they link to').check();
  // So do the path's ends: the code shows as the record's name.
  await panel.getByTestId('gf-path-from').fill('CA0001');
  await expect(panel.getByTestId('gf-path-from')).toHaveValue('Arar Galtor');
  await panel.getByTestId('gf-path-to').fill('Arfen Retail');
  await expect(page.getByTestId('filters-button')).toHaveText('Filters (1)');
  const result = panel.getByTestId('gf-path-result');
  await expect(result).toContainText('Shortest: 2 links');
  // What is not on the path stays in place, dimmed.
  await expect(canvas).toHaveAttribute('data-edges', '2512');
  const shortest = Number(await status.getAttribute('data-links'));
  expect(shortest).toBeGreaterThanOrEqual(2);
  // The camera flies to the two records first.
  await page.waitForTimeout(1800);
  await shot(page, 'records-path-shortest');
  // Every path up to 4 links goes through more records and links.
  await panel.getByTestId('gf-path-mode').getByRole('tab', { name: 'All paths' }).click();
  await expect(result).toContainText('up to 4 links');
  await expect.poll(async () => Number(await status.getAttribute('data-links'))).toBeGreaterThan(shortest);
  await panel.getByTestId('gf-rest').getByRole('tab', { name: 'Hide' }).click();
  await expect(canvas).toHaveAttribute('data-edges', String(await status.getAttribute('data-links')));
  await shot(page, 'records-path-all');
  await panel.getByTestId('gf-path-clear').click();
  await expect(page.getByTestId('filters-button')).toHaveText('Filters');
  await panel.getByTestId('gf-type-clients').uncheck();
  await panel.getByTestId('gf-outcome-bad').uncheck();

  // The same filters apply to the explored graph.
  await page.getByTestId('graph-mode').getByRole('tab', { name: 'Explored' }).click();
  await expect(page.getByTestId('filters-button')).toHaveText('Filters (2)');
  await panel.getByTestId('gf-reset').click();
  await expect(page.getByTestId('filters-button')).toHaveText('Filters');
}
