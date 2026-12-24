import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, ROOT, shot, stubDialogs, tempDir, type Launched } from './helpers';

let l: Launched;
let dir: string;

test.beforeAll(async () => {
  l = await launch({ firstRun: false });
  dir = tempDir();
  writeFileSync(join(dir, 'stores.csv'), 'store_code,city\nS1,Ulaanbaatar\nS2,Darkhan\nS3,Erdenet\n');
  writeFileSync(
    join(dir, 'staff.csv'),
    [
      'employee_id,name,store_code,salary,hire_date,exit_date',
      'E1,Ann,S1,1200,2024-01-10,',
      'E2,Bat,S2,900,2024-03-01,2024-02-01',
      'E3,Bold,S9,1500,2024-05-01,2024-09-01',
      'E4,,S1,1100,2025-12-20,',
      'E5,Saraa,S3,2000,2023-06-01,2024-06-01'
    ].join('\n') + '\n'
  );
});

test.afterAll(async () => {
  expect(l.errors).toEqual([]);
  await l.app.close();
});

test('quality checks find bad rows, and a blocking check keeps the last good data', async () => {
  const { app, page } = l;
  await stubDialogs(app, { open: [join(dir, 'stores.csv'), join(dir, 'staff.csv')] });
  await page.locator('.topbar').getByRole('button', { name: 'Import data…' }).click();
  await expect(page.getByText('5 rows', { exact: true })).toBeVisible();

  await page.getByTestId('nav-trust').click();
  await expect(page.getByTestId('trust-summary')).toHaveText('No quality checks yet');
  await page.getByTestId('trust-table-staff').click();
  const checks = page.getByTestId('trust-checks');
  const add = page.getByTestId('add-check');

  // A name must be filled in: one row has none.
  await add.getByLabel('Column', { exact: true }).selectOption('name');
  await page.getByTestId('add-check-button').click();
  const rows = checks.getByTestId('check-row');
  await expect(rows.nth(0)).toContainText('name is filled in');
  await expect(rows.nth(0)).toContainText('1 of 5 (20%) have no name');
  await rows.nth(0).getByRole('button', { name: 'Show rows' }).click();
  await expect(rows.nth(0).locator('.trust-sample tbody tr')).toHaveCount(1);
  await expect(rows.nth(0).locator('.trust-sample')).toContainText('E4');

  // Every store code must be a real store: S9 is not.
  await page.getByTestId('check-kind').selectOption('foundIn');
  await add.getByLabel('Column', { exact: true }).selectOption('store_code');
  await add.getByLabel('Other table', { exact: true }).selectOption({ label: 'stores' });
  await add.getByLabel('Column of the other table').selectOption('store_code');
  await page.getByTestId('add-check-button').click();
  await expect(rows.nth(1)).toContainText('store_code is found in stores.store_code');
  await expect(rows.nth(1)).toContainText('1 of 5 (20%) have a store_code that is not found');

  // Hire dates must not be after exit dates.
  await page.getByTestId('check-kind').selectOption('order');
  await add.getByLabel('Column', { exact: true }).selectOption('hire_date');
  await add.getByLabel('Later column').selectOption('exit_date');
  await page.getByTestId('add-check-button').click();
  await expect(rows.nth(2)).toContainText('1 of 5 (20%) have hire_date after exit_date');
  await expect(page.getByTestId('trust-summary')).toHaveText('1 of 1 checked table fails');
  await expect(page.getByTestId('nav-trust').locator('.nav-bad')).toHaveText('1');
  await shot(page, 'trust-checks');

  // Stores: a city is required, and a missing one stops the refresh.
  await page.getByTestId('trust-table-stores').click();
  await expect(checks.locator('h2')).toHaveText('stores');
  await add.getByLabel('Column', { exact: true }).selectOption('city');
  await add.getByText('Stop refresh if it fails').click();
  await page.getByTestId('add-check-button').click();
  await expect(rows.nth(0)).toContainText('all 3 rows pass');
  await expect(rows.nth(0).getByTestId('check-block')).toBeChecked();

  writeFileSync(join(dir, 'stores.csv'), 'store_code,city\nS1,Ulaanbaatar\nS2,\nS3,Erdenet\nS4,Khovd\n');
  await page.getByTestId('nav-data').click();
  await page.getByLabel('Table', { exact: true }).selectOption({ label: 'stores' });
  await page.getByTestId('source-bar').getByRole('button', { name: 'Reload' }).click();
  await expect(page.getByTestId('toast-warning').filter({ hasText: 'keeps the data from its last good load' })).toBeVisible();
  // Still the three stores from before.
  await expect(page.getByText('3 rows', { exact: true })).toBeVisible();

  await page.getByTestId('nav-trust').click();
  await page.getByTestId('trust-table-stores').click();
  await expect(page.getByTestId('trust-blocked')).toContainText('city is filled in: 1 of 4 (25%) have no city');
  await shot(page, 'trust-blocked');

  // Fixing the file lets the next reload through.
  writeFileSync(join(dir, 'stores.csv'), 'store_code,city\nS1,Ulaanbaatar\nS2,Darkhan\nS3,Erdenet\nS4,Khovd\nS9,Choibalsan\n');
  await page.getByTestId('nav-data').click();
  await page.getByTestId('source-bar').getByRole('button', { name: 'Reload' }).click();
  await expect(page.getByText('5 rows', { exact: true })).toBeVisible();
  await page.getByTestId('nav-trust').click();
  await expect(page.getByTestId('trust-blocked')).toHaveCount(0);
  // S9 is now a store, so the staff table's link check passes after the stores reload.
  await page.getByTestId('trust-table-staff').click();
  await expect(rows.nth(1)).toContainText('all 5 rows pass');
});

test('lineage and load history show where data comes from and every load', async () => {
  const { page } = l;
  await page.getByTestId('trust-tab-lineage').click();
  await expect(page.getByTestId('lineage-table')).toHaveCount(2);
  await expect(page.getByTestId('lineage-source')).toHaveCount(2);
  await page.getByTestId('lineage-table').first().click();
  await expect(page.getByTestId('lineage-detail')).toContainText('stores');
  await shot(page, 'trust-lineage');

  await page.getByTestId('trust-tab-history').click();
  const history = page.getByTestId('history');
  await expect(history).toContainText('Imported');
  await expect(history).toContainText('New data not used');
  await expect(history).toContainText('Data changed');
  await expect(history.locator('tbody tr').first()).toContainText('Reloaded');
  await shot(page, 'trust-history');
});

test('personal fields are suggested and can be marked', async () => {
  const { page } = l;
  await page.getByTestId('trust-tab-sensitive').click();
  const tab = page.getByTestId('trust-sensitive');
  await expect(tab).toContainText('staff.name');
  await expect(tab).toContainText('staff.salary');
  await page.getByTestId('mark-suggested').click();
  await expect(page.getByTestId('sensitive-staff-name')).toBeChecked();
  await expect(page.getByTestId('sensitive-staff-salary')).toBeChecked();
  await expect(page.getByTestId('sensitive-stores-city')).not.toBeChecked();
  await expect(tab).toContainText('2 fields are marked');
  await shot(page, 'trust-sensitive');
  // The share dialog offers to show them.
  await page.getByTestId('share-button').click();
  await expect(page.getByTestId('share-sensitive')).not.toBeChecked();
  await expect(page.getByText('Show sensitive fields (2)')).toBeVisible();
  await page.keyboard.press('Escape');
});

test('lineage of a full project, from files to dashboards', async () => {
  const s = await launch({ firstRun: false, files: [join(ROOT, 'samples', 'sample.ontology')] });
  try {
    const { page } = s;
    await expect(page.getByLabel('Project name')).toHaveValue('Sample: Harbor & Pine sales');
    await page.getByTestId('nav-trust').click();
    await page.getByTestId('trust-tab-lineage').click();
    await expect(page.getByTestId('lineage-table')).toHaveCount(3);
    await expect(page.getByTestId('lineage-worksheet')).not.toHaveCount(0);
    await expect(page.getByTestId('lineage-dashboard')).not.toHaveCount(0);
    await page.getByTestId('lineage-table').filter({ hasText: 'Customers' }).click();
    await expect(page.getByTestId('lineage-detail')).toContainText('this affects');
    await expect(page.getByTestId('lineage-detail')).toContainText('dashboard');
    await expect(page.locator('.lineage-node.dim')).not.toHaveCount(0);
    await shot(page, 'trust-lineage-sample');
    expect(s.errors).toEqual([]);
  } finally {
    await s.app.close();
  }
});
