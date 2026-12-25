import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { launch, ROOT, shot } from './helpers';

test('totals: a Total bar after the categories, and a total row under a table', async () => {
  const s = await launch({ firstRun: false, files: [join(ROOT, 'samples', 'sample.ontology')] });
  try {
    const { page } = s;
    await page.locator('nav').getByText('Sales by category').click();
    const chart = page.getByTestId('chart-box');
    await expect(chart.getByTestId('echart')).toBeVisible();
    await expect(chart.locator('svg text', { hasText: /^Total$/ })).toHaveCount(0);

    // Bars: one more bar, labelled Total.
    await page.getByTestId('show-total').check();
    await expect(chart.locator('svg text', { hasText: /^Total$/ })).toHaveCount(1);
    await page.waitForTimeout(900);
    await shot(page, 'total-bar');

    // A table gets a total row, and the switch stays on.
    await page.getByTestId('chart-table').click();
    await expect(page.getByTestId('show-total')).toBeChecked();
    const row = page.getByTestId('total-row');
    await expect(row).toBeVisible();
    await expect(row.locator('td').first()).toHaveText('Total');
    // The total equals the sum of the category rows.
    const parse = (t: string): number => Number(t.replace(/[^0-9.-]/g, ''));
    const cells = await chart.locator('tbody tr td:last-child').allTextContents();
    const sum = cells.map(parse).reduce((a, b) => a + b, 0);
    const total = parse(await row.locator('td').last().innerText());
    expect(Math.abs(total - sum) / sum).toBeLessThan(0.01);
    await shot(page, 'total-table');

    // Off again: no total row.
    await page.getByTestId('show-total').uncheck();
    await expect(row).toHaveCount(0);
  } finally {
    await s.app.close();
  }
});
