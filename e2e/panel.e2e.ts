import { test, expect, openCanvasPage } from './harness';
import type { Page } from '@playwright/test';

/** Replay canvas bitmap size and the RGBA of the given bitmap pixels. */
function replayPixels(panel: Page, points: [number, number][]) {
  return panel.locator('.replay-canvas').evaluate((c: HTMLCanvasElement, pts) => {
    const ctx = c.getContext('2d')!;
    return [c.width, c.height, ...pts.map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data])];
  }, points);
}

/** Draws one frame per entry (an animation frame apart) on the page's canvas. */
function drawFrames(page: Page, frames: ('fill' | 'put')[][]) {
  return page.evaluate(async (fs) => {
    const ctx = document.querySelector('canvas')!.getContext('2d')!;
    for (const f of fs) {
      for (const op of f) {
        if (op === 'fill') ctx.fillRect(0, 0, 1, 1);
        else ctx.putImageData(new ImageData(1, 1), 0, 0); // ImageData can't be replayed: one warning
      }
      await new Promise(requestAnimationFrame);
    }
  }, frames);
}

test('S14: two canvases on one page; the picker switches the replay', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await page.evaluate(() => {
    const a = document.querySelector('canvas')!.getContext('2d')!; // 200×100
    a.fillStyle = '#ff0000';
    a.fillRect(0, 0, 200, 100);
    const el = document.body.appendChild(document.createElement('canvas'));
    el.width = 40;
    el.height = 30;
    const b = el.getContext('2d')!;
    b.fillStyle = '#0000ff';
    b.fillRect(0, 0, 40, 30);
  });

  // The replay bitmap is the selected source canvas's bitmap, not the pane's size.
  await expect.poll(() => replayPixels(panel, [[199, 99]])).toEqual([200, 100, [255, 0, 0, 255]]);
  await panel.getByLabel('Canvas', { exact: true }).selectOption({ label: '#1 · 40×30 · 2d' });
  await expect.poll(() => replayPixels(panel, [[39, 29]])).toEqual([40, 30, [0, 0, 255, 255]]);
  await panel.getByLabel('Canvas', { exact: true }).selectOption({ label: '#0 · 200×100 · 2d' });
  await expect.poll(() => replayPixels(panel, [[199, 99]])).toEqual([200, 100, [255, 0, 0, 255]]);
});

test('S14: the replay stays correct after a panel resize and a DPR change', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await page.evaluate(() => {
    const ctx = document.querySelector('canvas')!.getContext('2d')!;
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(100, 50, 100, 50); // bottom-right quadrant only
  });
  const expected = [200, 100, [255, 0, 0, 255], [0, 0, 0, 0]];
  const probe = () => replayPixels(panel, [[199, 99], [99, 49]]);
  await expect.poll(probe).toEqual(expected);

  const cdp = await context.newCDPSession(panel);
  for (const [width, height, deviceScaleFactor] of [[800, 400, 2], [450, 600, 1], [1400, 900, 3]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false });
    await panel.evaluate(() => new Promise(requestAnimationFrame));
    expect(await probe()).toEqual(expected);
    // CSS fits the element in its pane, keeping the aspect ratio.
    const box = await panel.locator('.replay-canvas').evaluate((c) => {
      const r = c.getBoundingClientRect();
      const p = c.parentElement!.getBoundingClientRect();
      return { fits: r.width <= p.width + 0.5 && r.height <= p.height + 0.5, aspect: r.width / r.height };
    });
    expect(box.fits).toBe(true);
    expect(box.aspect).toBeCloseTo(2, 1);
  }
});

test('S2: a clip set in one frame does not leak into the replay of another', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  const probe = () => replayPixels(panel, [[5, 5], [50, 50], [150, 50]]);
  await page.evaluate(() => { // frame A: red, then a top-level clip it leaves behind
    const ctx = document.querySelector('canvas')!.getContext('2d')!;
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, 200, 100);
    ctx.beginPath();
    ctx.rect(0, 0, 10, 10);
    ctx.clip();
  });
  const red = [255, 0, 0, 255];
  await expect.poll(probe).toEqual([200, 100, red, red, red]);
  const firstVisit = await probe();

  await page.evaluate(async () => { // frame B: clipped to the right half, green
    await new Promise(requestAnimationFrame);
    const ctx = document.querySelector('canvas')!.getContext('2d')!;
    ctx.beginPath();
    ctx.rect(100, 0, 100, 100);
    ctx.clip();
    ctx.fillStyle = '#00ff00';
    ctx.fillRect(0, 0, 200, 100);
  });
  await expect(panel.locator('.frame-counter__total')).toHaveText('/ 0002 frm');
  // Replayed from a default context, B has no clip but its own.
  await expect.poll(probe).toEqual([200, 100, [0, 0, 0, 0], [0, 0, 0, 0], [0, 255, 0, 255]]);

  await panel.getByLabel(/^Timeline/).press('Home'); // back to A
  await expect(panel.locator('.frame-counter__step').first()).toHaveText('0001');
  await expect.poll(probe).toEqual(firstVisit);
});

test('S2: stepping back replays from a context without the current path', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await page.evaluate(() => {
    const ctx = document.querySelector('canvas')!.getContext('2d')!;
    ctx.rect(0, 0, 50, 50);
    ctx.fill();
    ctx.beginPath();
    ctx.rect(100, 50, 50, 50); // never filled
  });
  await expect(panel.locator('.command-item')).toHaveCount(4);
  const black = [0, 0, 0, 255];
  const clear = [0, 0, 0, 0];
  await expect.poll(() => replayPixels(panel, [[10, 10], [120, 70]])).toEqual([200, 100, black, clear]);
  await panel.locator('.command-item').nth(1).click(); // back to fill()
  await expect(panel.locator('.timeline-bar__command')).toHaveText('2 / 4');
  await expect.poll(() => replayPixels(panel, [[10, 10], [120, 70]])).toEqual([200, 100, black, clear]);
});

test('drawImage from another canvas is listed as not replayed', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await page.evaluate(() => {
    const ctx = document.querySelector('canvas')!.getContext('2d')!;
    ctx.fillRect(0, 0, 1, 1); // canvas 0: the one the panel selects
    const layer = new OffscreenCanvas(10, 10);
    layer.getContext('2d')!.fillRect(0, 0, 10, 10);
    ctx.drawImage(layer, 20, 20);
  });
  await expect(panel.locator('.command-item')).toHaveCount(2);
  await panel.locator('.canvas-foot__issues summary').click();
  await expect(panel.locator('.canvas-foot__list li')).toHaveText(['#1drawImage from a canvas is not replayed']);
});

test('S4: a stroked, filled and clipped Path2D replays pixel-identically', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  // CPU raster on both sides: GPU and CPU anti-alias edges differently (see recording.e2e.ts).
  await panel.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext as (this: HTMLCanvasElement, type: string, attrs?: object) => unknown;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, attrs?: object) {
      return getContext.call(this, type, { ...attrs, willReadFrequently: true });
    } as typeof HTMLCanvasElement.prototype.getContext;
  });
  await panel.reload();
  const pagePixels = await page.evaluate(() => {
    const ctx = document.querySelector('canvas')!.getContext('2d', { willReadFrequently: true })!;
    const a = new Path2D();
    a.moveTo(10, 10); a.lineTo(60, 15); a.quadraticCurveTo(80, 40, 50, 60); a.bezierCurveTo(40, 80, 20, 70, 15, 50); a.closePath();
    a.arc(120, 50, 20, 0, Math.PI * 1.5); a.arcTo(150, 10, 190, 40, 15); a.ellipse(160, 70, 25, 12, 0.3, 0, Math.PI * 2);
    a.rect(5, 80, 30, 15); a.roundRect(40, 80, 40, 15, 5);
    const b = new Path2D('M100 5 h 40 v 20 h -40 z');  // string form
    const c = new Path2D(b);                            // copy
    c.lineTo(180, 95);
    const d = new Path2D();                             // empty, then addPath with and without a transform
    d.addPath(a, { a: 0.5, d: 0.5, e: 100, f: 0 });
    d.addPath(c);
    ctx.fillStyle = '#cc0033'; ctx.fill(a, 'evenodd');
    ctx.strokeStyle = '#0033cc'; ctx.lineWidth = 3; ctx.stroke(c);
    ctx.fillStyle = 'rgba(0, 160, 0, 0.5)'; ctx.fill(d);
    ctx.save(); ctx.clip(b); ctx.fillStyle = '#ffaa00'; ctx.fillRect(0, 0, 200, 100); ctx.restore();
    ctx.isPointInPath(a, 20, 20); // read-only: recorded, not replayed
    a.lineTo(199, 99);             // a path changed after it was used
    ctx.stroke(a);
    return [...ctx.getImageData(0, 0, 200, 100).data];
  });
  await expect(panel.locator('.command-item')).toHaveCount(15);
  await expect(panel.locator('.stat', { hasText: 'replay warnings' })).toHaveText('replay warnings 0');
  const replayed = await panel.locator('.replay-canvas').evaluate((c: HTMLCanvasElement) => [...c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data]);
  const differing = pagePixels.filter((v, i) => v !== replayed[i]).length;
  expect(pagePixels.filter((v, i) => i % 4 === 3 && v > 0).length).toBeGreaterThan(2000); // something was drawn
  expect(differing).toBe(0);
});

test('S15: the warning count follows the replay while scrubbing frames and commands', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await drawFrames(page, [['fill', 'put'], ['fill']]);
  await expect(panel.locator('.frame-counter__total')).toHaveText('/ 0002 frm');

  const warn = panel.locator('.stat', { hasText: 'replay warnings' });
  const frames = panel.getByLabel(/^Timeline/);
  await expect(warn).toHaveText('replay warnings 0'); // live: frame 2 is clean
  for (let i = 0; i < 3; i++) {
    await frames.press('Home');
    await expect(warn).toHaveText('replay warnings 1');
    await expect(panel.locator('.canvas-foot__issues summary')).toHaveText('1 replay warning'); // and the list says which
    await frames.press('End');
    await expect(warn).toHaveText('replay warnings 0');
  }

  // Command stepper inside frame 1, synced with the command list.
  await frames.press('Home');
  const commands = panel.getByLabel('Command in frame');
  await commands.press('Home');
  await expect(warn).toHaveText('replay warnings 0'); // only fillRect replayed
  await expect(panel.locator('.command-item--selected .command-item__index')).toHaveText('000');
  await panel.locator('.command-item').nth(1).click();
  await expect(commands).toHaveValue('1');
  await expect(panel.locator('.timeline-bar__command')).toHaveText('2 / 2');
  await expect(warn).toHaveText('replay warnings 1');
});

test('O7: the frame slider keeps the dragged value until the next animation frame commits it', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await drawFrames(page, [['fill'], ['fill'], ['fill']]);
  await expect(panel.locator('.frame-counter__total')).toHaveText('/ 0003 frm');

  // Three input events in one task, as a fast drag produces: the thumb must not snap back in between.
  const afterBurst = await panel.getByLabel(/^Timeline/).evaluate((input: HTMLInputElement) => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    for (const v of ['0', '1', '0']) {
      setValue.call(input, v);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return input.value;
  });
  expect(afterBurst).toBe('0');
  await expect(panel.locator('.frame-counter__step').first()).toHaveText('0001');
  await expect(panel.getByLabel(/^Timeline/)).toBeEnabled();
});

test('S15: the newest frame is refetched when it grows after an eager flush', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  // A long frame: its end-of-frame flush comes a second after the 4096-command eager flush.
  await page.evaluate(() => {
    const raf = window.requestAnimationFrame;
    window.requestAnimationFrame = (cb) => { window.requestAnimationFrame = raf; return setTimeout(cb, 1000); };
    const ctx = document.querySelector('canvas')!.getContext('2d')!;
    for (let i = 0; i < 4200; i++) ctx.fillRect(i, 0, 1, 1);
  });
  const count = panel.getByRole('region', { name: 'Frame commands' }).locator('.pane__meta');
  await expect(count).toHaveText('4096');
  await expect(count).toHaveText('4200');
  await expect(panel.locator('.frame-counter__total')).toHaveText('/ 0001 frm');
});

test('a 10,000-command frame renders only the visible rows of the command list', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await page.evaluate(() => {
    const ctx = document.querySelector('canvas')!.getContext('2d')!;
    for (let i = 0; i < 10_000; i++) ctx.fillRect(i, 0, 1, 1);
  });
  await expect(panel.getByRole('region', { name: 'Frame commands' }).locator('.pane__meta')).toHaveText('10000');
  const rows = panel.locator('.command-item');
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeLessThan(100);

  // Scrolled to the end, the last command is rendered (and still only a window of rows).
  await panel.locator('.command-list').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect(panel.locator('.command-item__index').last()).toHaveText('9999');
  expect(await rows.count()).toBeLessThan(100);
});

test('B4: setLineDash replays without aborting the rest of the frame', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await page.evaluate(() => {
    const ctx = document.querySelector('canvas')!.getContext('2d')!;
    ctx.setLineDash([4, 2]); ctx.beginPath(); ctx.moveTo(0, 5); ctx.lineTo(200, 5); ctx.stroke();
    ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 50, 10, 10);
  });
  await expect(panel.locator('.command-item')).toHaveCount(7);
  await expect.poll(async () => (await replayPixels(panel, [[5, 55]]))[2]).toEqual([255, 0, 0, 255]);
  await expect(panel.locator('.canvas-foot__issues')).toHaveCount(0);
});
