import { test, expect, openCanvasPage } from './harness';
import type { Page } from '@playwright/test';

/** Runs one function per frame (an animation frame apart) on the page's canvas. */
function drawFrames(page: Page, frames: ('leak' | 'clean')[]) {
  return page.evaluate(async (fs) => {
    const ctx = document.querySelector('canvas')!.getContext('2d')!;
    for (const f of fs) {
      if (f === 'leak') ctx.save(); // never restored
      ctx.fillRect(0, 0, 1, 1);
      await new Promise(requestAnimationFrame);
    }
  }, frames);
}

test('findings: tab, header count, click selects the command, timeline marker, honest empty state', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await drawFrames(page, ['leak', 'clean']);
  await expect(panel.locator('.timeline-bar__total')).toHaveText('/ 0002 frm');

  const count = panel.locator('.stat', { hasText: 'findings' });
  const findings = panel.getByRole('tabpanel').filter({ has: panel.locator('.findings') });
  await panel.getByRole('tab', { name: /Findings/ }).click();

  // Live: the newest frame is clean. Say so, and say which rules ran.
  await expect(count).toHaveText('findings 0');
  await expect(findings).toContainText('No issues found in this frame');
  await expect(findings).toContainText('Rules run: L001 bitmap-dpr-mismatch, L002 redundant-state-set, L003 unbalanced-save-restore');
  await expect(findings).toContainText('L007 static-redraw (heuristic)');
  await expect(panel.locator('.timeline-mark')).toHaveCount(0);

  // Frame 1 leaks a save().
  await panel.getByLabel(/^Timeline/).press('Home');
  await expect(count).toHaveText('findings 1');
  await expect(findings.getByRole('region', { name: 'Errors' })).toContainText('L003 unbalanced-save-restore');
  await expect(findings).toContainText('Not run: L007 (there is no previous frame)');
  await expect(findings.getByRole('link', { name: 'docs' })).toHaveAttribute('href', /developer\.mozilla\.org/);
  await expect(panel.locator('.timeline-mark')).toHaveCount(1);

  // Clicking the finding selects its first command (the save, index 0) and replays up to it.
  await expect(panel.locator('.timeline-bar__command')).toHaveText('2 / 2');
  await findings.locator('.finding__body').click();
  await expect(panel.locator('.timeline-bar__command')).toHaveText('1 / 2');
  await panel.getByRole('tab', { name: /Commands/ }).click();
  await expect(panel.locator('.command-item--selected .command-item__index')).toHaveText('000');
});

test('findings: L001 from the real canvas metadata on a 2x display', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await context.newPage();
  await (await context.newCDPSession(page)).send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 2, mobile: false });
  await page.goto(`${baseUrl}/test.html`);
  await page.waitForFunction(() => !CanvasRenderingContext2D.prototype.fillRect.toString().includes('[native code]'));
  const panel = await openPanel(await tabId(page));
  await drawFrames(page, ['clean']);

  await panel.getByRole('tab', { name: /Findings/ }).click();
  const warnings = panel.getByRole('region', { name: 'Warnings' });
  await expect(warnings).toContainText('L001 bitmap-dpr-mismatch');
  await expect(warnings).toContainText('Bitmap is 200×100 but the canvas is shown at 200×100 CSS px at ×2');
  await expect(panel.locator('.stat', { hasText: 'findings' })).toHaveText('findings 1');
  await expect(warnings.locator('.finding__body')).toBeDisabled(); // canvas-level: no command to select
});
