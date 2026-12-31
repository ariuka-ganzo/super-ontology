import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { launch, ROOT, shot, type Launched } from './helpers';

let l: Launched;

test.beforeAll(async () => {
  l = await launch({ firstRun: false, files: [join(ROOT, 'samples', 'sample.ontology')] });
  await expect(l.page.getByLabel('Project name')).toHaveValue('Sample: Harbor & Pine sales');
});

test.afterAll(async () => {
  expect(l.errors).toEqual([]);
  await l.app.close();
});

/** Opens a link the way a viewer's browser does: a window with no preload bridge, in its own session. */
async function openViewer(url: string): Promise<{ viewer: Page; errors: string[] }> {
  const next = l.app.waitForEvent('window');
  await l.app.evaluate(({ BrowserWindow }, u) => {
    const w = new BrowserWindow({ width: 1360, height: 860, webPreferences: { partition: 'share-viewer', sandbox: true, contextIsolation: true } });
    void w.loadURL(u);
  }, url);
  const viewer = await next;
  const errors: string[] = [];
  viewer.on('pageerror', (e) => errors.push(e.message));
  return { viewer, errors };
}

async function startSharing(opts: { explore: boolean }): Promise<string> {
  const { page } = l;
  await page.getByTestId('share-button').click();
  const dialog = page.getByTestId('share-dialog');
  await expect(dialog).toBeVisible();
  if (opts.explore) await dialog.getByTestId('share-explore').check();
  await dialog.getByTestId('share-mode-local').check();
  await dialog.getByTestId('share-start').click();
  const url = page.getByTestId('share-url-local');
  await expect(url).toHaveValue(/^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{24}\/$/);
  return url.inputValue();
}

test('shares a dashboard with browsers, read-only and live', async () => {
  const { page } = l;
  await page.getByRole('button', { name: 'Sales overview' }).click();
  const url = await startSharing({ explore: false });
  await shot(page, 'share-dialog');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('share-button')).toHaveText(/Sharing/);

  const { viewer, errors } = await openViewer(url);
  await expect(viewer.getByTestId('shared-view')).toBeVisible();
  await expect(viewer.locator('.dash-title')).toHaveText('Sales overview');
  await expect(viewer.locator('[data-title="Sales by month"]').getByRole('img')).toBeVisible();
  await expect(viewer.locator('[data-title="Headline numbers"]')).toContainText('$18,206,502');
  // Viewers can still filter: the slicer narrows the page in their browser only.
  await viewer.getByTestId('slicer-list').getByRole('checkbox', { name: 'East' }).check();
  await expect(viewer.getByTestId('slicer-list')).toContainText('1 selected');
  await expect(viewer.locator('[data-title="Headline numbers"]')).not.toContainText('$18,206,502');
  // Nothing to edit: no adding, removing or renaming.
  await expect(viewer.getByRole('button', { name: '+ Add tile' })).toHaveCount(0);
  await expect(viewer.getByRole('button', { name: 'Remove tile' })).toHaveCount(0);
  await expect(viewer.getByLabel('Dashboard name')).toHaveCount(0);
  // Explore was not shared.
  await expect(viewer.getByTestId('share-tab-explore')).toHaveCount(0);
  await shot(viewer, 'share-viewer');

  // The owner's edits reach the viewer within a few seconds.
  const name = page.getByLabel('Dashboard name');
  await name.fill('Sales overview (live)');
  await name.blur();
  await expect(viewer.locator('.dash-title')).toHaveText('Sales overview (live)', { timeout: 15_000 });

  // Stopping ends the link.
  await page.getByTestId('share-button').click();
  await page.getByTestId('share-stop').click();
  await expect(page.getByTestId('share-start')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer.getByTestId('share-offline')).toBeVisible({ timeout: 15_000 });
  expect(errors).toEqual([]);
  await viewer.close();
});

test('asks viewers for the access code first', async () => {
  const { page } = l;
  // Node in place of cloudflared: it ends at once, so the test needs no internet. The code guards the local link too.
  await l.app.evaluate((_, node) => void (process.env['CLOUDFLARED_PATH'] = node), process.execPath);
  await page.getByTestId('share-button').click();
  const dialog = page.getByTestId('share-dialog');
  const code = dialog.getByTestId('share-code-on');
  await dialog.getByTestId('share-mode-local').check();
  await expect(code).toHaveCount(0);
  await dialog.getByTestId('share-mode-internet').check();
  await expect(code).not.toBeChecked();
  // Explore shows every record, so an internet link with it starts with a code.
  await dialog.getByTestId('share-explore').check();
  await expect(code).toBeChecked();
  await shot(page, 'share-internet');
  await dialog.getByTestId('share-start').click();
  await expect(page.getByTestId('share-running')).toContainText('The internet link stopped');
  // Trying again starts a new share of the same things: a new link and a new code.
  const before = await page.getByTestId('share-url-local').inputValue();
  await page.getByTestId('share-again').click();
  await expect(page.getByTestId('share-url-local')).not.toHaveValue(before);
  await expect(page.getByTestId('share-running')).toContainText('The internet link stopped');
  const typed = await page.getByTestId('share-code').inputValue();
  expect(typed).toMatch(/^\d{4} \d{4}$/);
  const url = await page.getByTestId('share-url-local').inputValue();
  await shot(page, 'share-code');

  const { viewer, errors } = await openViewer(url);
  await expect(viewer.getByTestId('share-locked')).toBeVisible();
  await viewer.getByTestId('share-code-input').fill(typed === '1234 5678' ? '8765 4321' : '1234 5678');
  await viewer.getByTestId('share-code-open').click();
  await expect(viewer.getByRole('alert')).toContainText('not the code');
  await shot(viewer, 'share-locked');
  await viewer.getByTestId('share-code-input').fill(typed);
  await viewer.getByTestId('share-code-open').click();
  await expect(viewer.getByTestId('shared-view')).toBeVisible();
  await viewer.getByTestId('share-tab-explore').click();
  await expect(viewer.getByTestId('records-panel')).toBeVisible();
  expect(errors).toEqual([]);
  await viewer.close();
  await page.getByTestId('share-stop').click();
  await expect(page.getByTestId('share-start')).toBeVisible();
  await page.keyboard.press('Escape');
});

test('shares Explore when asked', async () => {
  const url = await startSharing({ explore: true });
  await l.page.keyboard.press('Escape');
  const { viewer, errors } = await openViewer(url);
  await viewer.getByTestId('share-tab-explore').click();
  await expect(viewer.getByTestId('type-chips')).toBeVisible();
  await expect(viewer.getByTestId('records-panel')).toBeVisible();
  expect(errors).toEqual([]);
  await viewer.close();
  await l.page.getByTestId('share-button').click();
  await l.page.getByTestId('share-stop').click();
});
