/**
 * Panel screenshots, one per state, into docs/screenshots/. Not a test: skipped unless
 * SHOTS is set, run with `npm run shots -- <before|after>` (scripts/shots.mjs).
 *   <prefix>-<state>-dark.png, and for "after" <prefix>-<state>-light.png too
 */
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openCanvasPage } from './harness';
import type { Page } from '@playwright/test';

const PREFIX = process.env.SHOTS ?? '';
const OUT = path.join(import.meta.dirname, '..', 'docs', 'screenshots');
test.skip(!PREFIX, 'set by npm run shots');
test.setTimeout(120_000);

const FRAMES = 24;

/**
 * demo/demo.html, unchanged, drawn FRAMES times (its load frame plus one click of its button per frame).
 * Frame 9 also gets two sloppy lines from here, on the page's own context: a repeated fillStyle (L002) and a leaked save() (L003).
 */
async function scene(page: Page) {
  for (let i = 0; i < FRAMES - 1; i++) {
    await page.evaluate((sloppy) => {
      document.getElementById('triggerBtn')!.click();
      if (sloppy) {
        const ctx = (document.getElementById('gameCanvas') as HTMLCanvasElement).getContext('2d')!;
        ctx.fillStyle = '#4CAF50';
        ctx.fillStyle = '#4CAF50';
        ctx.save();
      }
      return new Promise(requestAnimationFrame);
    }, i === 8);
  }
}

test(`panel states: ${PREFIX}`, async ({ context, baseUrl, openPanel, tabId }, info) => {
  fs.mkdirSync(OUT, { recursive: true });
  const themes = PREFIX === 'before' ? ['dark' as const] : ['dark' as const, 'default' as const];

  for (const theme of themes) {
    const suffix = theme === 'dark' ? 'dark' : 'light';
    const shot = (panel: Page, state: string) => panel.screenshot({ path: path.join(OUT, `${PREFIX}-${state}-${suffix}.png`) });
    const open = async (page: Page) => {
      const panel = await openPanel(await tabId(page), theme);
      await panel.setViewportSize({ width: 1280, height: 720 });
      return panel;
    };

    // empty: a page that has not drawn
    const idle = await openCanvasPage(context, `${baseUrl}/test.html`);
    const empty = await open(idle);
    await empty.waitForTimeout(600);
    await shot(empty, 'empty');
    await empty.close();
    await idle.close();

    const page = await openCanvasPage(context, `${baseUrl}/demo.html`);
    const panel = await open(page);
    await scene(page);
    await expect(panel.locator('.frame-counter__total, .frame-counter__total')).toContainText(String(FRAMES));
    await panel.waitForTimeout(600);
    await shot(panel, 'live');

    // scrubbed: the leaking frame (the 10th), a command picked
    const slider = panel.getByLabel(/^Timeline/);
    await slider.press('Home');
    for (let i = 0; i < 9; i++) await slider.press('Shift+ArrowRight');
    await panel.locator('.command-item').nth(6).click();
    await panel.waitForTimeout(400);
    await shot(panel, 'scrubbed');

    await panel.getByRole('tab', { name: /Findings/ }).click();
    await panel.waitForTimeout(300);
    await shot(panel, 'findings');

    await panel.getByRole('tab', { name: 'State' }).click();
    await panel.waitForTimeout(300);
    await shot(panel, 'inspector');

    // imported: export the canvas, open the file
    await slider.press('End');
    const [download] = await Promise.all([panel.waitForEvent('download'), panel.getByRole('button', { name: 'Export' }).click()]);
    const file = info.outputPath(`recording-${suffix}.json.gz`);
    await download.saveAs(file);
    await panel.getByLabel('Import recording').setInputFiles(file);
    await expect(panel.getByRole('status').filter({ hasText: 'OFFLINE' })).toBeVisible();
    await panel.waitForTimeout(600);
    await shot(panel, 'imported');

    // error: a file that is not a recording
    const bad = info.outputPath(`bad-${suffix}.json`);
    fs.writeFileSync(bad, JSON.stringify({ schemaVersion: 2 }));
    await panel.getByLabel('Import recording').setInputFiles(bad);
    await expect(panel.getByRole('alert')).toBeVisible();
    await panel.waitForTimeout(300);
    await shot(panel, 'error');

    await panel.close();
    await page.close();
  }
});
