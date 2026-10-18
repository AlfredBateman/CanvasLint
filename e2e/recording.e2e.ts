import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openCanvasPage } from './harness';
import type { Page } from '@playwright/test';

const SVG = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='20' height='20'><rect width='20' height='20' fill='%23ff0000'/></svg>";

/** One frame with state, paths, text and an image on the page's canvas. */
async function drawScene(page: Page) {
  await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const ctx = document.querySelector('canvas')!.getContext('2d')!;
    ctx.fillStyle = '#336699';
    ctx.fillRect(0, 0, 200, 100);
    ctx.save();
    ctx.translate(40, 50);
    ctx.rotate(0.4);
    ctx.fillStyle = 'rgba(0, 200, 0, 0.7)';
    ctx.beginPath();
    ctx.arc(0, 0, 25, 0, Math.PI * 1.5);
    ctx.fill();
    ctx.setLineDash([4, 2]);
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.restore();
    ctx.font = '14px sans-serif';
    ctx.fillStyle = '#ffff00';
    ctx.fillText('export', 90, 90);
    ctx.drawImage(img, 100, 20, 50, 50);
    await new Promise(requestAnimationFrame);
  }, SVG);
}

const replayDataUrl = (panel: Page) => panel.locator('.replay-canvas').evaluate((c: HTMLCanvasElement) => c.toDataURL());
const replayPixel = (panel: Page, x: number, y: number) =>
  panel.locator('.replay-canvas').evaluate((c: HTMLCanvasElement, [px, py]) => [...c.getContext('2d')!.getImageData(px, py, 1, 1).data], [x, y]);

test('export then import: the offline replay is pixel-identical, live capture continues', async ({ context, baseUrl, openPanel, tabId, workerState }, info) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  // Chrome moves a canvas between GPU and CPU raster after repeated readbacks, and the two anti-alias edges
  // differently (±7/255). The readbacks below would flip it mid-test, so pin the panel's canvases to CPU.
  await panel.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext as (this: HTMLCanvasElement, type: string, attrs?: object) => unknown;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, attrs?: object) {
      return getContext.call(this, type, { ...attrs, willReadFrequently: true });
    } as typeof HTMLCanvasElement.prototype.getContext;
  });
  await panel.reload();
  await drawScene(page);
  await expect(panel.locator('.frame-counter__total')).toHaveText('/ 0001 frm');
  await expect.poll(() => replayPixel(panel, 120, 40)).toEqual([255, 0, 0, 255]); // the image has loaded and replayed
  await expect(panel.locator('.stat', { hasText: 'replay warnings' })).toHaveText('replay warnings 0');
  const live = await replayDataUrl(panel);

  const [download] = await Promise.all([panel.waitForEvent('download'), panel.getByRole('button', { name: 'Export' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^canvaslint-canvas0-\d{8}T\d{6}Z\.json\.gz$/);
  const file = info.outputPath('recording.json.gz');
  await download.saveAs(file);
  const bytes = fs.readFileSync(file);
  expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b]);

  await panel.getByLabel('Import recording').setInputFiles(file);
  await expect(panel.getByRole('status').filter({ hasText: 'OFFLINE' })).toContainText('Live capture continues separately');
  await expect(panel.getByLabel('Canvas', { exact: true }).locator('option:checked')).toHaveText(/^offline · recording\.json\.gz · 200×100/);
  await expect.poll(() => replayPixel(panel, 120, 40)).toEqual([255, 0, 0, 255]);
  expect(await replayDataUrl(panel)).toBe(live);
  await expect(panel.locator('.stat', { hasText: 'replay warnings' })).toHaveText('replay warnings 0');

  // Live capture goes on while the offline recording is shown; going back shows it.
  await page.evaluate(async () => {
    document.querySelector('canvas')!.getContext('2d')!.fillRect(0, 0, 1, 1);
    await new Promise(requestAnimationFrame);
  });
  await expect.poll(async () => (await workerState(page)).frames.length).toBe(2);
  await expect(panel.locator('.frame-counter__total')).toHaveText('/ 0001 frm'); // still the file's single frame
  await panel.getByRole('button', { name: 'Back to live' }).click();
  await expect(panel.getByRole('status').filter({ hasText: 'OFFLINE' })).toHaveCount(0);
  await expect(panel.locator('.frame-counter__total')).toHaveText('/ 0002 frm');
});

test('an imported image replays in a panel that has not loaded it before', async ({ context, baseUrl, openPanel, tabId }, info) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const first = await openPanel(await tabId(page));
  await drawScene(page);
  await expect.poll(() => replayPixel(first, 120, 40)).toEqual([255, 0, 0, 255]);
  const [download] = await Promise.all([first.waitForEvent('download'), first.getByRole('button', { name: 'Export' }).click()]);
  const file = info.outputPath('recording.json.gz');
  await download.saveAs(file);

  const fresh = await openPanel(await tabId(page)); // its own, empty image cache
  // Start every image load 300 ms late, so it always finishes after the first replay has skipped the draw.
  await fresh.addInitScript(() => {
    const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!;
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      get() { return src.get!.call(this); },
      set(v: string) { setTimeout(() => src.set!.call(this, v), 300); },
    });
  });
  await fresh.reload();
  await fresh.getByLabel('Import recording').setInputFiles(file);
  await expect(fresh.getByRole('status').filter({ hasText: 'OFFLINE' })).toBeVisible();
  await expect.poll(() => replayPixel(fresh, 120, 40)).toEqual([255, 0, 0, 255]);
});

test('import refuses files it cannot trust, with a readable message', async ({ context, baseUrl, openPanel, tabId }, info) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  const input = panel.getByLabel('Import recording');
  const alert = panel.getByRole('alert');
  const write = (name: string, content: unknown) => {
    const f = info.outputPath(name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(content));
    return f;
  };
  const meta = { canvasId: 0, kind: 'HTMLCanvasElement', width: 10, height: 10, clientWidth: 10, clientHeight: 10, devicePixelRatio: 1, contextAttributes: null };

  await input.setInputFiles(write('v2.json', { schemaVersion: 2 }));
  await expect(alert).toContainText('schemaVersion 2; this CanvasLint opens version 1');

  await input.setInputFiles(write('bad.json', { schemaVersion: 1, canvas: meta, assets: {}, frames: [{ id: 0, timestamp: 0, commands: [{ method: 'moveTo', args: ['x', 1] }] }] }));
  await expect(alert).toContainText('frame 0, command 0: moveTo: argument 0 has the wrong type');
  await expect(panel.getByRole('status').filter({ hasText: 'OFFLINE' })).toHaveCount(0);

  // A remote image URL is not fetched: the file opens, the banner says so, and nothing requests the URL.
  const requested: string[] = [];
  await panel.route('http://127.0.0.1:9/**', (r) => { requested.push(r.request().url()); return r.abort(); });
  await input.setInputFiles(write('remote.json', {
    schemaVersion: 1, canvas: meta, assets: { r: 'http://127.0.0.1:9/pixel.png' },
    frames: [{ id: 0, timestamp: 0, commands: [{ method: 'drawImage:3', args: [{ __type: 'SerializedRef', refId: 'r', originalType: 'HTMLImageElement' }, 0, 0] }] }],
  }));
  await expect(panel.getByRole('status').filter({ hasText: 'OFFLINE' })).toContainText('1 image URL(s) in the file are not loaded');
  await panel.waitForTimeout(500);
  expect(requested).toEqual([]);
});
