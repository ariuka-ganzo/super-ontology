import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, ROOT, shot, type Launched } from './helpers';

// A generated marketplace of 526,240 rows in seven tables, with no links between them.
let l: Launched;
let dir: string;

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ontology-market-e2e-'));
  execFileSync(process.execPath, [join(ROOT, 'scripts', 'generate-marketplace.mjs'), dir]);
  l = await launch({ firstRun: false, files: [join(dir, 'marketplace.ontology')] });
  await expect(l.page.getByLabel('Project name')).toHaveValue('Marketplace (generated)', { timeout: 60_000 });
});

test.afterAll(async () => {
  expect(l.errors).toEqual([]);
  await l.app.close();
  rmSync(dir, { recursive: true, force: true });
});

test('finds the links in half a million rows and explores the graph by itself', async () => {
  const { page } = l;
  test.setTimeout(180_000);
  await page.getByTestId('nav-explore').click();
  await page.getByRole('tab', { name: 'Records' }).click();

  // With no links, the records view says so and offers auto-explore.
  await expect(page.getByTestId('auto-hint')).toBeVisible();
  await page.getByTestId('auto-explore-button').click();

  // Every link, including those only the data shows (shop, item, works_at), and none of the traps.
  const dialog = page.getByTestId('auto-explore');
  await expect(page.getByTestId('auto-summary')).toContainText('Read 526,240 rows in 7 tables', { timeout: 60_000 });
  await expect(page.getByTestId('auto-summary')).toContainText('Found 7 links');
  await expect(dialog.getByTestId('auto-link')).toHaveCount(7);
  await expect(dialog.getByTestId('auto-link').filter({ hasText: 'Orders.shop → Stores.store_code' })).toContainText('found from the data alone');
  await expect(dialog.getByTestId('auto-link').filter({ hasText: 'qty' })).toHaveCount(0);
  await expect(page.getByTestId('schema-map').locator('line.on')).toHaveCount(6);
  await shot(page, 'auto-explore-links');

  // The graph grows from the busiest records outward, wave by wave, up to the budget.
  await page.getByTestId('auto-budget').selectOption('1000');
  await page.getByTestId('auto-apply').click();
  await expect(page.getByTestId('auto-status')).toContainText('Auto-exploring');
  await expect(page.getByTestId('auto-status')).toHaveAttribute('data-done', 'budget', { timeout: 120_000 });
  await expect(page.getByTestId('auto-status')).toContainText('Explored 1,000 records');
  const canvas = page.getByTestId('record-canvas');
  await expect(canvas).toHaveAttribute('data-nodes', '1000');
  expect(Number(await canvas.getAttribute('data-edges'))).toBeGreaterThan(999);
  // Order lines link orders and products, so they become one link through them, with their details.
  await expect(page.getByTestId('links-button')).toHaveText('Links (6)');
  await expect(page.getByTestId('auto-hint')).toHaveCount(0);
  await shot(page, 'auto-explore-graph');

  // A graph this large is drawn as a whole, and its records can still be pointed at and clicked.
  await expect(canvas).toHaveAttribute('data-dims', '3d');
  await expect(canvas).toHaveAttribute('data-settled', 'true', { timeout: 60_000 });
  await page.waitForTimeout(1000);
  const box = await canvas.boundingBox();
  if (!box) throw new Error('no canvas');
  const card = page.getByTestId('node-card');
  let at: { x: number; y: number } | null = null;
  for (let i = 0; i < 600 && !at; i++) {
    const r = 9 * Math.sqrt(i);
    const p = { x: box.x + box.width / 2 + r * Math.cos(i * 2.4), y: box.y + box.height / 2 + r * Math.sin(i * 2.4) };
    await page.mouse.move(p.x, p.y);
    await page.waitForTimeout(30);
    if (await card.isVisible()) at = p;
  }
  if (!at) throw new Error('no record found under the pointer');
  const name = await card.locator('.node-card-title').innerText();
  await page.mouse.click(at.x, at.y);
  await expect(page.locator('.records').getByText(name, { exact: true }).last()).toBeVisible();
  await expect(page.getByTestId('type-chips').locator('.type-chip.active')).toHaveCount(0);
  await page.waitForTimeout(1500);
  await shot(page, 'auto-explore-selected');

  // The links were added to the model, where they can be checked.
  await page.getByTestId('nav-model').click();
  await expect(page.getByText('cust_ref').first()).toBeVisible();
});
