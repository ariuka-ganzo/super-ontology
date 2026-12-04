import { expect, test } from '@playwright/test';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, stubDialogs, tempDir, type Launched } from './helpers';

let l: Launched;
test.beforeEach(async () => {
  l = await launch({ firstRun: false });
});
test.afterEach(async () => {
  expect(l.errors).toEqual([]);
  await l.app.close();
});

test('imports a folder as one table and refreshes it when a file is added', async () => {
  const { page, app } = l;
  const dir = join(tempDir(), 'monthly');
  mkdirSync(dir);
  writeFileSync(join(dir, '2026-01.csv'), 'region,amount\nNorth,10\nSouth,20\nEast,5\n');
  writeFileSync(join(dir, '2026-02.csv'), 'region,amount\nWest,7\nNorth,3\n');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await stubDialogs(app, { open: [dir] });
  await page.getByRole('button', { name: 'Import a folder…' }).click();
  await expect(page.getByText('5 rows', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Table name')).toHaveValue('monthly');
  const grid = page.getByTestId('data-grid');
  await expect(grid.locator('thead')).toContainText('source_file');
  await expect(grid.locator('tbody tr').last()).toContainText('2026-02.csv');
  await expect(page.getByTestId('live-status')).toHaveText('Updated just now');

  await page.getByTestId('refresh-setting').selectOption('change');
  writeFileSync(join(dir, '2026-03.csv'), 'region,amount\nSouth,8\nEast,1\n');
  // Checked every few seconds; the folder must stay unchanged for one check before it is read.
  await expect(page.getByText('7 rows', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(grid.locator('tbody tr').last()).toContainText('2026-03.csv');
  // A routine refresh is quiet.
  await expect(page.getByTestId('toast-info')).toHaveCount(0);
});

test('a missing file keeps the last data, and the table is read again once the file is back', async () => {
  const { page, app } = l;
  const dir = tempDir();
  const csv = join(dir, 'orders.csv');
  writeFileSync(csv, 'region,amount\nNorth,10\nSouth,20\n');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await stubDialogs(app, { open: [csv] });
  await page.locator('.topbar').getByRole('button', { name: 'Import data…' }).click();
  await expect(page.getByText('2 rows', { exact: true })).toBeVisible();
  await page.getByTestId('refresh-setting').selectOption('change');

  // Moving the file away: the table keeps its data and says what it is waiting for.
  renameSync(csv, `${csv}.bak`);
  await expect(page.getByTestId('live-status')).toHaveText('Waiting for the file', { timeout: 15_000 });
  await expect(page.getByTestId('data-grid').locator('tbody tr')).toHaveCount(2);

  // Back, with new rows: it is read again by itself.
  writeFileSync(csv, 'region,amount\nNorth,10\nSouth,20\nEast,30\nWest,40\n');
  await expect(page.getByText('4 rows', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('live-status')).toContainText('Updated');
  await expect(page.getByTestId('toast-warning')).toHaveCount(0);
});
