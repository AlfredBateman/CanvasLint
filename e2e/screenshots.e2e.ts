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

/** A 480×320 canvas, 24 frames; frame 9 leaks a save() (L003), every frame sets fillStyle twice (L002) and fills a gradient (a replay warning). */
function scene(page: Page) {
  return page.evaluate(async (n) => {
    const c = document.querySelector('canvas')!;
    c.width = 480; c.height = 320;
    const ctx = c.getContext('2d')!;
    for (let i = 0; i < n; i++) {
      ctx.clearRect(0, 0, 480, 320);
      ctx.save();
      ctx.fillStyle = '#2b6cb0';
      ctx.fillRect(20, 20, 200, 120);
      ctx.strokeStyle = '#ffd166';
      ctx.lineWidth = 4;
      ctx.strokeRect(20, 20, 200, 120);
      ctx.beginPath();
      ctx.arc(60 + i * 14, 220, 28, 0, Math.PI * 2);
      ctx.fillStyle = '#ef476f';
      ctx.fillStyle = '#ef476f';
      ctx.fill();
      const g = ctx.createLinearGradient(260, 0, 460, 0);
      g.addColorStop(0, '#06d6a0'); g.addColorStop(1, '#118ab2');
      ctx.fillStyle = g;
      ctx.fillRect(260, 20, 200, 80);
      ctx.font = '16px sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(`frame ${i}`, 30, 50);
      if (i === 9) ctx.save();
      ctx.restore();
      await new Promise(requestAnimationFrame);
    }
  }, FRAMES);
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

    const page = await openCanvasPage(context, `${baseUrl}/test.html`);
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
