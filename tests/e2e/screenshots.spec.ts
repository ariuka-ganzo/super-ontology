import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { launch, ROOT } from './helpers';

// Captures the README screenshots from the real app. Run with ONTOLOGY_SCREENSHOTS=1.
test.skip(!process.env['ONTOLOGY_SCREENSHOTS'], 'set ONTOLOGY_SCREENSHOTS=1 to capture README screenshots');

const out = (name: string): string => join(ROOT, 'docs', 'screenshots', `${name}.png`);

test('README screenshots', async () => {
  const { page, app } = await launch();
  const settle = (): Promise<void> => page.waitForTimeout(1500);
  await expect(page.getByTestId('dashboard-canvas')).toBeVisible();
  await settle();
  await page.screenshot({ path: out('dashboard') });

  await page.locator('nav').getByText('Sales by category').click();
  await settle();
  await page.screenshot({ path: out('worksheet') });

  await page.getByTestId('nav-data').click();
  await page.getByTestId('data-grid').getByText('sales', { exact: true }).click();
  // Show a neutral path rather than the folder of whoever takes the screenshots.
  await page
    .getByTestId('source-bar')
    .locator('span.grow')
    .evaluate((el) => {
      const name = (el.textContent ?? '').split(/[\\/]/).pop() ?? '';
      el.textContent = `C:\\Users\\you\\Documents\\Super Ontology\\${name}`;
    });
  await settle();
  await page.screenshot({ path: out('data') });

  // Explore: the suggested graph with the first insight highlighted, then a value's own story.
  await page.getByTestId('nav-explore').click();
  await page.getByRole('tab', { name: 'Patterns' }).click();
  await expect(page.getByTestId('graph-canvas')).toHaveAttribute('data-settled', 'true', { timeout: 20_000 });
  await settle();
  await page.screenshot({ path: out('explore') });
  await page.getByLabel('Find a value').fill('Halden');
  await page.getByTestId('search-results').getByRole('button').first().click();
  await settle();
  await page.screenshot({ path: out('explore-value') });

  // Search around Halden Falls for its customers, then ask what if it grew by half.
  await page.getByTestId('expand-node').click();
  await page.getByRole('menuitem', { name: /customer_name$/ }).click();
  await expect(page.getByTestId('expansion')).toHaveCount(1);
  await page.getByTestId('node-whatif').getByRole('button', { name: '+50%' }).click();
  await expect(page.getByTestId('node-scenario')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: '← Back' }).click();
  await expect(page.getByTestId('whatif-total')).toBeVisible();
  await settle();
  await page.screenshot({ path: out('explore-whatif') });
  await page.getByTestId('whatif-bar').getByRole('button', { name: 'Clear' }).click();

  await page.getByTestId('nav-model').click();
  await page.getByRole('button', { name: 'Edit' }).nth(1).click();
  await settle();
  await page.screenshot({ path: out('formula') });
  await page.keyboard.press('Escape');

  await page.getByLabel('Toggle theme').click();
  await page.getByText('Sales overview').click();
  await page.locator('[data-title="Sales by segment"] svg path').first().waitFor();
  await page.locator('[data-title="Sales by category"] svg path[fill="#5b93f5"]').first().click();
  await page.locator('.view-body').evaluate((el) => el.scrollTo(0, 0));
  await settle();
  await page.screenshot({ path: out('dashboard-dark-crossfilter') });
  await app.close();
});

test('README screenshot of the records view', async () => {
  const { page, app } = await launch({ firstRun: false, files: [join(ROOT, 'samples', 'recruiting', 'recruiting.ontology')] });
  await expect(page.getByLabel('Project name')).toHaveValue('Recruiting sample');
  await page.getByTestId('nav-explore').click();
  const leaders = page.getByTestId('leaders').filter({ hasText: 'Most candidates' });
  await leaders.locator('.rec-leader').first().click();
  await expect(page.getByTestId('record-canvas')).toHaveAttribute('data-settled', 'true');
  await expect(page.getByTestId('rank').first()).toBeVisible();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: out('explore-records') });
  await app.close();
});
