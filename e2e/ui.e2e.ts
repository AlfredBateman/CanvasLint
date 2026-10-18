import { test, expect, openCanvasPage } from './harness';

test('theme: the panel follows the DevTools theme with two designed palettes', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const id = await tabId(page);
  const look = (p: Awaited<ReturnType<typeof openPanel>>) => p.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    bg: getComputedStyle(document.body).backgroundColor,
    scheme: getComputedStyle(document.documentElement).colorScheme,
  }));
  expect(await look(await openPanel(id, 'dark'))).toEqual({ theme: 'dark', bg: 'rgb(11, 11, 12)', scheme: 'dark' });
  expect(await look(await openPanel(id, 'default'))).toEqual({ theme: 'light', bg: 'rgb(242, 241, 237)', scheme: 'light' });
});

test('splitters: keyboard and mouse resize the columns, inside their minimums', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await panel.setViewportSize({ width: 1200, height: 700 });
  const left = panel.getByRole('separator', { name: 'Resize command list' });
  const right = panel.getByRole('separator', { name: 'Resize inspector' });
  const width = async (name: string) => (await panel.getByRole('region', { name }).boundingBox())!.width;

  await expect(left).toHaveAttribute('aria-valuenow', '260');
  await left.focus();
  for (let i = 0; i < 3; i++) await left.press('ArrowRight');
  await expect(left).toHaveAttribute('aria-valuenow', '308');
  expect(await width('Frame commands')).toBe(308);
  await left.press('Home');
  await expect(left).toHaveAttribute('aria-valuenow', '180'); // the minimum

  // Dragging the right splitter left grows the inspector.
  const box = (await right.boundingBox())!;
  const cx = box.x + box.width / 2;
  await panel.mouse.move(cx, box.y + 100);
  await panel.mouse.down();
  await panel.mouse.move(cx - 60, box.y + 100, { steps: 5 });
  await panel.mouse.up();
  await expect(right).toHaveAttribute('aria-valuenow', '360');
  expect(await width('Inspector')).toBe(360);

  // Largest inspector: the canvas column keeps its minimum.
  await right.focus();
  await right.press('Home');
  expect(await width('Replay canvas')).toBeGreaterThanOrEqual(280);
});

test('replay canvas: Fit scales it to the pane, 100% shows one bitmap pixel per CSS pixel', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await panel.setViewportSize({ width: 1200, height: 700 });
  await page.evaluate(() => document.querySelector('canvas')!.getContext('2d')!.fillRect(0, 0, 10, 10)); // 200×100 bitmap
  const canvas = panel.locator('.replay-canvas');
  const box = async () => (await canvas.boundingBox())!;

  await expect(canvas).toBeVisible();
  await expect.poll(async () => (await box()).width).toBeGreaterThan(200); // a small canvas is enlarged to fit
  const fit = await box();
  expect(fit.width / fit.height).toBeCloseTo(2, 1);
  await expect(panel.locator('.canvas-foot')).toContainText('200×100 px');

  await panel.getByRole('button', { name: '100%' }).click();
  expect(await box()).toMatchObject({ width: 200, height: 100 });
  await expect(panel.getByRole('button', { name: '100%' })).toHaveAttribute('aria-pressed', 'true');
  await panel.getByRole('button', { name: 'Fit' }).click();
  expect((await box()).width).toBe(fit.width);
});

test('reduced motion: nothing animates', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  // A control in its busy state animates a stripe.
  const busyBtn = panel.getByRole('button', { name: 'Import' });
  await busyBtn.evaluate((b) => b.setAttribute('aria-busy', 'true'));
  const stripe = () => busyBtn.evaluate((el) => getComputedStyle(el).animationName);
  await expect.poll(stripe).toBe('stripes');
  await panel.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(stripe).toBe('none');
});

test('empty state: says what is actually going on', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  const stage = panel.locator('.replay-canvas__overlay');
  await expect(stage).toContainText('Waiting for a frame');
  await expect(stage).toContainText('WebGL and WebGPU canvases are not captured');
  await expect(panel.locator('.replay-canvas')).toBeHidden(); // no fake canvas behind the message
  await panel.getByRole('button', { name: 'Pause recording' }).click();
  await expect(stage).toContainText('Recording is paused');
  await expect(panel.getByRole('button', { name: 'Export' })).toBeDisabled();
});
