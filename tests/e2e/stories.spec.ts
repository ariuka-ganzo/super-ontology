import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, ROOT, shot, stubDialogs, tempDir } from './helpers';

/** Heights of the bars drawn in the presenter's chart, in document order. */
async function barHeights(page: Page): Promise<number[]> {
  return page
    .getByTestId('story-player')
    .locator('.slide-chart-box svg path')
    .evaluateAll((paths) =>
      paths
        .filter((p) => {
          const fill = p.getAttribute('fill');
          return !!fill && fill !== 'none' && fill !== 'transparent';
        })
        .map((p) => (p as SVGGraphicsElement).getBBox())
        .filter((b) => b.width > 4)
        .map((b) => b.height)
    );
}

test('stories: edit slides, present them with animated changes, add views and export a PDF', async () => {
  const s = await launch({ firstRun: false, files: [join(ROOT, 'samples', 'sample.ontology')] });
  try {
    const { page, app } = s;
    await expect(page.getByLabel('Project name')).toHaveValue('Sample: Harbor & Pine sales');

    // The sample has a story; the editor lists its slides and shows the first.
    await page.getByTestId('nav-story').filter({ hasText: 'Where the profit is' }).click();
    await expect(page.getByTestId('story-slide')).toHaveCount(7);
    await expect(page.getByTestId('story-stage')).toContainText('Harbor & Pine, 2023 to 2025');

    // A chart slide shows its chart, its caption and its highlight.
    await page.getByTestId('story-slide').nth(2).click();
    await expect(page.getByTestId('story-stage')).toContainText('Furniture sells the most');
    await expect(page.getByTestId('story-stage').getByTestId('echart')).toBeVisible();
    await expect(page.getByTestId('slide-highlight').getByLabel('Furniture')).toBeChecked();
    await page.waitForTimeout(900);
    await shot(page, 'story-editor');

    // Present from this slide; the next slide morphs the same bars from sales to profit ratio, so the
    // Furniture bar shrinks from where it was instead of every bar growing again from zero.
    await page.getByTestId('story-present').click();
    const player = page.getByTestId('story-player');
    await expect(player).toBeVisible();
    await expect(page.getByTestId('player-count')).toHaveText('3 / 7');
    // Presenting fills the screen; the button (or F) leaves full screen and comes back.
    const isFull = (): Promise<boolean> => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen());
    await expect.poll(isFull).toBe(true);
    await expect(page.getByTestId('player-fullscreen')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('player-fullscreen').click();
    await expect.poll(isFull).toBe(false);
    await page.keyboard.press('f');
    await expect.poll(isFull).toBe(true);
    await page.waitForTimeout(1200);
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('player-count')).toHaveText('4 / 7');
    await page.waitForTimeout(250);
    const mid = await barHeights(page);
    await page.waitForTimeout(1500);
    const after = await barHeights(page);
    expect(after.length).toBe(4);
    expect(mid.length).toBe(4);
    expect(Math.max(...mid.map((h, i) => h - after[i]))).toBeGreaterThan(3);
    await expect(player).toContainText('but Outdoor earns the most');
    await shot(page, 'story-present');

    await page.keyboard.press('End');
    await expect(page.getByTestId('player-count')).toHaveText('7 / 7');
    await page.getByTestId('player-dot').nth(5).click();
    await expect(page.getByTestId('player-count')).toHaveText('6 / 7');
    await page.waitForTimeout(900);
    await shot(page, 'story-present-treemap');
    await page.getByTestId('player-close').click();
    await expect(player).toHaveCount(0);
    // Ending the presentation leaves full screen.
    await expect.poll(isFull).toBe(false);

    // Edit: another chart type for slide 3, then a new text slide with a title and caption.
    await page.getByTestId('story-slide').nth(2).click();
    await page.getByTestId('slide-chart-type').selectOption('lollipop');
    await expect(page.getByTestId('story-stage').getByTestId('chart-box')).toHaveAttribute('data-chart-type', 'lollipop');
    await page.getByTestId('story-add-text').click();
    await expect(page.getByTestId('story-slide')).toHaveCount(8);
    await page.getByTestId('slide-title').fill('A pause for questions');
    await page.getByTestId('slide-text').fill('Ask **anything**.');
    await page.getByTestId('slide-title').click();
    await expect(page.getByTestId('story-stage')).toContainText('A pause for questions');
    await expect(page.getByTestId('story-stage').locator('b')).toHaveText('anything');
    await page.getByTestId('slide-up').click();
    await expect(page.getByTestId('story-slide').nth(2)).toContainText('A pause for questions');

    // A worksheet's view joins the story as a new slide.
    await page.locator('.nav-item').filter({ hasText: 'Profit ratio by region' }).first().click();
    await page.getByTestId('add-to-story').click();
    await page.getByRole('menuitem', { name: 'Where the profit is (8 slides)' }).click();
    await expect(page.getByTestId('toast-info').filter({ hasText: 'Added slide 9 to Where the profit is' })).toBeVisible();
    await page.getByTestId('nav-story').click();
    await expect(page.getByTestId('story-slide')).toHaveCount(9);
    await expect(page.getByTestId('story-slide').nth(8)).toContainText('Profit ratio by region');

    // Export every slide to a PDF, one page each.
    const dir = tempDir();
    await stubDialogs(app, { save: join(dir, 'story.pdf') });
    await page.getByTestId('story-pdf').click();
    await expect(page.getByTestId('toast-info').filter({ hasText: 'story.pdf' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('story-print')).toHaveCount(0);
    const pdf = readFileSync(join(dir, 'story.pdf')).toString('latin1');
    expect(pdf.startsWith('%PDF-')).toBe(true);
    expect((pdf.match(/\/Type\s*\/Page\b/g) ?? []).length).toBe(9);

    expect(s.errors).toEqual([]);
  } finally {
    await s.app.close();
  }
});
