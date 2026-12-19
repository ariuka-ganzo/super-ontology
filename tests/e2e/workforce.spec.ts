import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { launch, ROOT, shot, type Launched } from './helpers';

let l: Launched;

test.beforeAll(async () => {
  l = await launch({ firstRun: false, files: [join(ROOT, 'samples', 'workforce', 'workforce.ontology')] });
  await expect(l.page.getByLabel('Project name')).toHaveValue('Workforce sample');
});

test.afterAll(async () => {
  expect(l.errors).toEqual([]);
  await l.app.close();
});

test('HR measures on employees, stores, people and posts', async () => {
  const { page } = l;
  await page.getByTestId('nav-explore').click();
  const chips = page.getByTestId('type-chips');
  const panel = page.getByTestId('records-panel');

  // Weekly hours are a series inside the records they belong to, and the exits table is folded into employees.
  await expect(chips.getByRole('button', { name: 'Employees' })).toBeVisible();
  await expect(chips.getByRole('button', { name: /Weekly hours|weekly_hours/i })).toHaveCount(0);
  await expect(chips.getByRole('button', { name: /Exited employees/i })).toHaveCount(0);

  // Employees: headcount, turnover, early attrition, with the store that loses most people first.
  await chips.getByRole('button', { name: 'Employees' }).click();
  const workforce = panel.locator('[data-section="people"]');
  await expect(workforce.locator('[data-metric="active"] b')).toHaveText('523');
  await expect(workforce.locator('[data-metric="turnover"] b')).toHaveText(/^\d+%$/);
  await expect(workforce.getByTestId('measure-bars').filter({ hasText: 'Left within 90 days, by source' })).toContainText('Referral');
  await expect(panel.locator('[data-section="hours"]').getByTestId('measure-series')).toBeVisible();
  await shot(page, 'workforce-employees');

  // Opening the worst store says how it compares with the others, and shows its hours against contracted hours.
  const stores = workforce.getByTestId('measure-bars').filter({ hasText: 'Highest turnover by store' });
  const name = (await stores.locator('.rec-leader .rec-bar-label').first().textContent()) ?? '';
  await stores.locator('.rec-leader').first().click();
  await expect(page.getByTestId('record-title')).toHaveText(name);
  const store = panel.locator('[data-section="people:employees"]');
  await expect(store.locator('[data-metric="turnover"]')).toContainText('#1 highest of 24');
  await expect(store.locator('[data-metric="turnover"]')).toHaveClass(/bad/);
  await expect(store.getByTestId('measure-series')).toContainText('contracted');
  await expect(panel.locator('[data-section="posts:job_posts"] [data-metric="timeToFill"]')).toContainText('slowest');
  await shot(page, 'workforce-store');

  // Job posts: time to fill and open posts.
  await chips.getByRole('button', { name: 'Job posts' }).click();
  await expect(panel.locator('[data-section="posts"] [data-metric="timeToFill"] b')).toHaveText(/^\d+ days$/);

  // The exits table can be shown again from the links menu.
  await page.getByTestId('links-button').click();
  await page
    .getByTestId('links-menu')
    .getByRole('menuitem', { name: /Exited employees/ })
    .click();
  await page.keyboard.press('Escape');
  await expect(chips.getByRole('button', { name: /Exited employees/ })).toBeVisible();
});
