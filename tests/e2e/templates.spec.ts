import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { launch, ROOT, shot } from './helpers';

async function pick(page: Page, worksheet: string, template: string): Promise<void> {
  await page.locator('.nav-item').filter({ hasText: worksheet }).first().click();
  await page.getByTestId('chart-gallery').click();
  await expect(page.getByTestId('template-gallery')).toBeVisible();
  await page.getByTestId(`template-${template}`).click();
  await expect(page.getByTestId('template-gallery')).toHaveCount(0);
  await expect(page.getByTestId(`chart-${template}`)).toHaveClass(/active/);
  await expect(page.getByTestId('echart').first()).toBeVisible();
  // Let the entry animation finish before the screenshot.
  await page.waitForTimeout(900);
}

test('chart templates from the gallery draw on the sample project', async () => {
  const s = await launch({ firstRun: false, files: [join(ROOT, 'samples', 'sample.ontology')] });
  try {
    const { page } = s;
    await expect(page.getByLabel('Project name')).toHaveValue('Sample: Harbor & Pine sales');

    // The gallery groups templates, says what fits, and filters to what fits.
    await page.locator('.nav-item').filter({ hasText: 'Subcategory by region' }).first().click();
    await page.getByTestId('chart-gallery').click();
    await expect(page.getByTestId('template-treemap')).toContainText('Fits your fields');
    await expect(page.getByTestId('template-gauge')).toContainText('Needs');
    await shot(page, 'templates-gallery');
    await page.getByLabel('Fits my fields').check();
    await expect(page.getByTestId('template-gauge')).toHaveCount(0);
    await page.getByTestId('gallery-group-Hierarchy and flow').click();
    await expect(page.getByTestId('template-sankey')).toBeVisible();
    await page.keyboard.press('Escape');

    for (const [worksheet, template] of [
      ['Subcategory by region', 'treemap'],
      ['Subcategory by region', 'sankey'],
      ['Subcategory by region', 'sunburst'],
      ['Subcategory by region', 'percentBar'],
      ['Sales by segment', 'funnel'],
      ['Sales by segment', 'radialBar'],
      ['Profit ratio by region', 'lollipop'],
      ['Profit ratio by region', 'waterfall']
    ] as const) {
      await pick(page, worksheet, template);
      if (template === 'sankey') {
        // Both ends of the flow are labelled: regions on the left, subcategories on the right.
        await expect(page.locator('[data-testid=echart] text').filter({ hasText: /^North$/ })).toHaveCount(1);
        await expect(page.locator('[data-testid=echart] text').filter({ hasText: /^Grills$/ })).toHaveCount(1);
      }
      await shot(page, `template-${template}`);
    }
    expect(s.errors).toEqual([]);
  } finally {
    await s.app.close();
  }
});
