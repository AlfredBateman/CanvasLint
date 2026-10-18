import { test, expect, openCanvasPage, waitForInject, draw } from './harness';
import type { Page } from '@playwright/test';

const N = 10;

/** Counts CanvasLint batches the page posts from now on (what the inject script actually sends). */
function countBatches(page: Page): Promise<void> {
  return page.evaluate(() => {
    const w = window as unknown as { __batches: number };
    w.__batches = 0;
    addEventListener('message', (e) => { if (e.data?.__canvasLint) w.__batches++; });
  });
}

/** Draws `n` commands and returns how many batches the page posted for them (after two frames). */
function drawAndCountBatches(page: Page, n: number): Promise<number> {
  return page.evaluate(async (count) => {
    const w = window as unknown as { __batches: number };
    w.__batches = 0;
    const ctx = document.querySelector('canvas')!.getContext('2d')!;
    for (let i = 0; i < count; i++) ctx.fillRect(i, 0, 1, 1);
    for (let f = 0; f < 2; f++) await new Promise(requestAnimationFrame);
    await new Promise((r) => setTimeout(r)); // let the batch's message event dispatch
    return w.__batches;
  }, n);
}

test('commands drawn after page idle are captured', async ({ context, baseUrl, workerState }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  await draw(page, N);
  await expect.poll(async () => (await workerState(page)).commandCount).toBe(N);
});

test('B3: a page draw is visible to the panel without reopening it', async ({ context, baseUrl, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await expect(panel.locator('.frame-counter__step')).toBeVisible(); // panel mounted, nothing captured
  await draw(page, N);
  // Live mode loads the newest frame: the N commands drawn in one task.
  await expect(panel.locator('.command-item')).toHaveCount(N, { timeout: 5_000 });
  await expect(panel.locator('.frame-counter__total')).toHaveText('/ 0001 frm');
});

test("B5: a tab navigating does not wipe another tab's capture", async ({ context, baseUrl, workerState, openPanel, tabId }) => {
  const a = await openCanvasPage(context, `${baseUrl}/test.html?a`);
  const b = await openCanvasPage(context, `${baseUrl}/test.html?b`);
  const panelA = await openPanel(await tabId(a));
  await draw(a, N);
  await expect.poll(async () => (await workerState(a)).commandCount).toBe(N);

  await draw(b, 3);
  await expect.poll(async () => (await workerState(b)).commandCount).toBe(3);
  await b.goto(`${baseUrl}/test.html?next`);
  await waitForInject(b);
  await draw(b, 1);
  // B's buffer was cleared by its own navigation, then got the new page's command.
  await expect.poll(async () => (await workerState(b)).commandCount).toBe(1);
  expect((await workerState(a)).commandCount).toBe(N);
  // A's panel never saw B's commands.
  await expect(panelA.locator('.command-item')).toHaveCount(N);
});

test('S1: pause stops the page posting; reset clears without stopping capture', async ({ context, baseUrl, workerState, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await countBatches(page);
  await draw(page, N); // opens the relay port
  await expect.poll(async () => (await workerState(page)).commandCount).toBe(N);

  await panel.getByRole('button', { name: 'Pause recording' }).click();
  await expect(panel.getByRole('button', { name: 'Start recording' })).toBeVisible();
  // The page itself stops posting batches (not just the worker dropping them).
  await expect.poll(() => drawAndCountBatches(page, 1)).toBe(0);
  expect((await workerState(page)).recordingStatus).toBe('paused');

  await panel.getByRole('button', { name: /Hard reset/ }).click();
  await expect(panel.getByRole('button', { name: 'Pause recording' })).toBeVisible();
  await expect.poll(() => drawAndCountBatches(page, 1)).toBe(1);
  // Reset cleared the buffer and capture is still on: exactly the post-reset draws are there.
  const afterReset = (await workerState(page)).commandCount;
  await draw(page, N);
  await expect.poll(async () => (await workerState(page)).commandCount).toBe(afterReset + N);
  expect(afterReset).toBeLessThan(N);
});

test('the relay port opens on the first batch, not on page load', async ({ context, baseUrl, extensionId }) => {
  const sw = context.serviceWorkers().find((w) => w.url().includes(extensionId))!;
  await sw.evaluate(() => {
    const g = globalThis as unknown as { __relays: number };
    g.__relays = 0;
    chrome.runtime.onConnect.addListener((p) => { if (p.name === 'content-relay') g.__relays++; });
  });
  const relays = () => sw.evaluate(() => (globalThis as unknown as { __relays: number }).__relays);

  const page = await openCanvasPage(context, `${baseUrl}/test.html`); // canvas present, inject loaded
  await page.evaluate(() => document.querySelector('canvas')!.getContext('2d'));
  await page.waitForTimeout(500);
  expect(await relays()).toBe(0);
  await draw(page, 1);
  await expect.poll(relays).toBe(1);
});

test('O8: an orphaned content script unhooks itself after an extension reload', async ({ context, baseUrl, extPage }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  await draw(page, 1);
  const cdp = await context.newCDPSession(page);
  const contexts: { id: number; name: string; auxData?: { type?: string } }[] = [];
  cdp.on('Runtime.executionContextCreated', (e) => contexts.push(e.context));
  await cdp.send('Runtime.enable');
  const isolated = () => contexts.find((c) => c.auxData?.type === 'isolated' && c.name === 'CanvasLint')!.id;
  const inContentScript = async (expression: string) =>
    (await cdp.send('Runtime.evaluate', { expression, includeCommandLineAPI: true, contextId: isolated(), returnByValue: true }))
      .result.value as unknown;
  const messageListeners = () => inContentScript('getEventListeners(window).message?.length ?? 0');
  expect(await messageListeners()).toBe(1);

  await (await extPage()).evaluate(() => chrome.runtime.reload()).catch(() => { /* page closes with the extension */ });
  await expect.poll(() => inContentScript('chrome.runtime?.id === undefined')).toBe(true);
  await draw(page, 1); // first batch after the reload finds the extension context gone
  await expect.poll(messageListeners).toBe(0);
});

test('S3/O6: a synchronous draw at page load is captured, with canvas metadata', async ({ context, baseUrl, workerState }) => {
  const page = await context.newPage();
  await page.goto(`${baseUrl}/sync.html`);
  expect(await page.evaluate(() => (window as any).__readOnlyOk)).toBe(true);
  expect(await page.evaluate(() => (window as any).__bitmaprendererOk)).toBe(true);

  await expect.poll(async () => (await workerState(page)).commandCount).toBe(7);
  const { commands, canvases } = await workerState(page);
  expect(commands.map((c) => [c.method, c.canvasId])).toEqual([
    ['fillRect', 0],
    ['roundRect', 0],
    ['set:filter', 0],
    ['set:letterSpacing', 0],
    ['measureText', 0],
    ['getImageData', 0],
    ['fillRect', 1],
  ]);
  expect(canvases).toEqual([
    {
      canvasId: 0, kind: 'HTMLCanvasElement', width: 200, height: 100, clientWidth: 100, clientHeight: 50,
      devicePixelRatio: 1,
      contextAttributes: { alpha: true, willReadFrequently: true, desynchronized: false, colorSpace: 'srgb' },
    },
    {
      canvasId: 1, kind: 'OffscreenCanvas', width: 30, height: 20, clientWidth: null, clientHeight: null,
      devicePixelRatio: 1,
      contextAttributes: { alpha: true, willReadFrequently: false, desynchronized: false, colorSpace: 'srgb' },
    },
  ]);
});

test("S3/O2: capture works on a page with a strict CSP (script-src 'none', Trusted Types)", async ({ context, baseUrl, workerState }) => {
  await context.route('**/test.html?csp', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': "script-src 'none'; require-trusted-types-for 'script'" } });
  });
  const page = await openCanvasPage(context, `${baseUrl}/test.html?csp`);
  // The policy is live: the page's own world refuses a plain-string script URL.
  expect(await page.evaluate(() => { try { document.createElement('script').src = 'x.js'; return true; } catch { return false; } })).toBe(false);
  await draw(page, N);
  await expect.poll(async () => (await workerState(page)).commandCount).toBe(N);
});

test('frames: one per canvas per animation frame; an eager flush stays in its frame', async ({ context, baseUrl, workerState }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  await page.evaluate(async () => {
    const a = document.querySelector('canvas')!.getContext('2d')!;
    const b = new OffscreenCanvas(10, 10).getContext('2d')!;
    for (let i = 0; i < 4200; i++) a.fillRect(i, 0, 1, 1); // crosses the 4096-command eager flush
    b.fillRect(0, 0, 1, 1);
    await new Promise(requestAnimationFrame);
    for (let i = 0; i < 3; i++) a.fillRect(i, 0, 1, 1);
  });
  await expect.poll(async () => (await workerState(page)).commandCount).toBe(4204);
  const { frames } = await workerState(page);
  expect(frames.map((f) => [f.canvasId, f.id, f.commands.length])).toEqual([[0, 0, 4200], [0, 1, 3], [1, 0, 1]]);
});

test('worker restart: lost history is reported as interrupted until reset', async ({ context, baseUrl, workerState, openPanel, tabId, stopWorker }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  await draw(page, N);
  await expect.poll(async () => (await workerState(page)).commandCount).toBe(N);
  expect((await workerState(page)).interrupted).toBe(false);

  await stopWorker(); // what Chrome does after 30 s without events
  const panel = await openPanel(await tabId(page)); // DevTools opened afterwards
  await expect(panel.locator('.notice--warning')).toContainText('Capture was interrupted');
  const lost = await workerState(page);
  expect([lost.interrupted, lost.commandCount]).toEqual([true, 0]);

  // Capture carries on into the new worker; the notice stays.
  await draw(page, 3);
  await expect(panel.locator('.command-item')).toHaveCount(3);
  await expect(panel.locator('.notice--warning')).toBeVisible();

  await panel.getByRole('button', { name: /Hard reset/ }).click();
  await expect(panel.locator('.notice--warning')).toBeHidden();
  expect((await workerState(page)).interrupted).toBe(false);
});

test('worker restart while the panel is open: it reconnects and shows the notice', async ({ context, baseUrl, openPanel, tabId, stopWorker }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await draw(page, N);
  await expect(panel.locator('.command-item')).toHaveCount(N);
  await stopWorker();
  await expect(panel.locator('.notice--warning')).toContainText('Capture was interrupted');
  await expect(panel.locator('.command-item')).toHaveCount(0);
});

test('worker restart, then navigation: the new page replaces the old one\'s canvases', async ({ context, baseUrl, workerState, openPanel, tabId, stopWorker }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`); // 200×100
  await draw(page, 3);
  await expect.poll(async () => (await workerState(page)).commandCount).toBe(3);
  await stopWorker(); // the relay port dies with it, so the old page can't report the navigation
  await page.goto(`${baseUrl}/big.html`); // 400×300
  await waitForInject(page);
  await draw(page, 2);

  await expect.poll(async () => (await workerState(page)).commandCount).toBe(2);
  const s = await workerState(page);
  expect(s.canvases.map((c) => [c.canvasId, c.width, c.height])).toEqual([[0, 400, 300]]);
  expect(s.interrupted).toBe(false); // the new page is capturing: nothing of it was lost
  const panel = await openPanel(await tabId(page));
  await expect(panel.locator('.command-item')).toHaveCount(2);
  expect(await panel.locator('.replay-canvas').evaluate((c: HTMLCanvasElement) => [c.width, c.height])).toEqual([400, 300]);
  await expect(panel.locator('.notice--warning')).toBeHidden();
});

test('worker restart while paused: the panel shows the page\'s state and Rec resumes it', async ({ context, baseUrl, workerState, openPanel, tabId, stopWorker }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await draw(page, 3);
  await expect(panel.locator('.command-item')).toHaveCount(3);
  await panel.getByRole('button', { name: 'Pause recording' }).click();
  await expect(panel.getByRole('button', { name: 'Start recording' })).toBeVisible();

  await stopWorker();
  await expect(panel.locator('.notice--warning')).toContainText('Capture was interrupted');
  await expect(panel.getByRole('button', { name: 'Start recording' })).toBeVisible(); // still paused: the page says so
  await panel.getByRole('button', { name: 'Start recording' }).click();
  await expect(panel.getByRole('button', { name: 'Pause recording' })).toBeVisible();
  await draw(page, 4);
  await expect.poll(async () => (await workerState(page)).commandCount).toBe(4);
});

test('a tab paused before a navigation stays paused on the new page', async ({ context, baseUrl, workerState, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await draw(page, 3);
  await expect(panel.locator('.command-item')).toHaveCount(3);
  await panel.getByRole('button', { name: 'Pause recording' }).click();
  await expect(panel.getByRole('button', { name: 'Start recording' })).toBeVisible();

  await page.goto(`${baseUrl}/big.html`);
  await waitForInject(page);
  await countBatches(page);
  await expect.poll(() => drawAndCountBatches(page, 1)).toBe(0); // the new page was told to pause
  expect((await workerState(page)).recordingStatus).toBe('paused');
  await expect(panel.getByRole('button', { name: 'Start recording' })).toBeVisible();
});

test('a page outside a secure context can pass objects to the context (refs need no crypto.randomUUID)', async ({ context, workerState }) => {
  await context.route('http://canvaslint.test/**', (route) => route.fulfill({ contentType: 'text/html', body: '<canvas width="200" height="100"></canvas>' }));
  const page = await openCanvasPage(context, 'http://canvaslint.test/');
  expect(await page.evaluate(() => isSecureContext)).toBe(false);
  const error = await page.evaluate(() => {
    try {
      const ctx = document.querySelector('canvas')!.getContext('2d')!;
      ctx.fillStyle = ctx.createLinearGradient(0, 0, 10, 10);
      ctx.fill(new Path2D());
      return null;
    } catch (e) { return String(e); }
  });
  expect(error).toBeNull();
  await expect.poll(async () => (await workerState(page)).commandCount).toBe(3);
});

test('S5: forged page messages are dropped and counted; worker and panel keep working', async ({ context, baseUrl, workerState, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  await draw(page, 1);
  await expect(panel.locator('.command-item')).toHaveCount(1);

  await page.evaluate(() => {
    const H = (method: number, argc: number, mask: number) => method + 4096 * (argc + 32 * mask); // src/types/batch.ts
    const forge = (frame: number, methods: string[], nums: unknown[], other: unknown[]) =>
      postMessage({ __canvasLint: true, type: 'CANVAS_COMMAND_BATCH', payload: { frame, time: 0, methods, nums, other } }, '*');
    forge(900, ['totallyFake'], [-1, H(0, 0, 0)], []);                                    // unknown method
    forge(901, ['setLineDash'], [-1, H(0, 1, 0)], [new Array(100_000).fill(1)]);          // huge argument
    forge(902, ['fillRect'], new Array(200_000).fill(-1), []);                            // huge batch
    forge(903, ['set:font'], [-1, H(0, 1, 0)], [{ evil: { nested: 1 } }]);                // non-string font
    forge(904, ['set:fillStyle', 'fillRect'], [-1, H(0, 1, 0)], ['#f00']);                // another method list: must not relabel frame 0
    postMessage({ __canvasLint: true, type: 'CANVAS_META', payload: { canvasId: 7, kind: 'HTMLCanvasElement', width: 1e9, height: 1e9,
      clientWidth: null, clientHeight: null, devicePixelRatio: 1, contextAttributes: null } }, '*');
    forge(905, ['drawImage'], [-1, H(0, 3, 0b110), 0, 0],                                 // file:// image: kept, not loaded
      [{ __type: 'SerializedRef', refId: 'evil', originalType: 'HTMLImageElement', data: 'file:///C:/Windows/win.ini' }]);
  });

  // The newest frame is the file:// drawImage: replayed as a warning, nothing loaded.
  await expect(panel.locator('.command-item')).toHaveCount(1);
  await panel.locator('.canvas-foot__issues summary').click();
  await expect(panel.locator('.canvas-foot__list li')).toHaveText([/Image not loaded: only http\(s\) and data:image URLs are \(file:/]);

  const s = await workerState(page);
  expect(s.dropped).toBe(5); // totallyFake, the huge dash list, the huge batch, the object font, the canvas description
  expect(s.canvases.map((c) => c.canvasId)).toEqual([0]);
  expect(s.frames.map((f) => f.commands.map((c) => c.method))).toEqual([['fillRect'], ['set:fillStyle'], ['drawImage:3']]);

  // A flood: past 1,000 batches a second the rest are dropped.
  await page.evaluate(() => {
    for (let i = 0; i < 5000; i++) postMessage({ __canvasLint: true, type: 'CANVAS_COMMAND_BATCH', payload: { frame: 2000, time: 0, methods: ['fillRect'], nums: [-1, 4096 * 4 + 4096 * 32 * 15, 0, 0, 1, 1], other: [] } }, '*');
  });
  await expect.poll(async () => (await workerState(page)).dropped).toBeGreaterThan(5);

  // Still alive: a real draw shows up in the panel (in the next second: this one's rate is used up).
  await page.waitForTimeout(1100);
  await draw(page, 2);
  await expect(panel.locator('.command-item')).toHaveCount(2);
});

test("a panel's requests read only the tab it subscribed to", async ({ context, baseUrl, workerState, extPage, tabId }) => {
  const a = await openCanvasPage(context, `${baseUrl}/test.html?a`);
  const b = await openCanvasPage(context, `${baseUrl}/big.html?b`);
  await draw(a, 1);
  await b.evaluate(() => document.querySelector('canvas')!.getContext('2d')!.fillRect(0, 0, 1, 1));
  await expect.poll(async () => (await workerState(b)).commandCount).toBe(1);
  const [idA, idB] = [await tabId(a), await tabId(b)];
  // Subscribed to A, asking with B's id in the payload (as requests used to carry one).
  const sizes = await (await extPage()).evaluate(([tabA, tabB]) => new Promise<unknown>((resolve) => {
    const port = chrome.runtime.connect({ name: 'devtools' });
    port.onMessage.addListener((m) => {
      if (m.type === 'WORKER_SNAPSHOT') port.postMessage({ type: 'LIST_CANVASES', id: 1, payload: { tabId: tabB } });
      if (m.type === 'REPLY') { port.disconnect(); resolve(m.payload.map((c: { width: number; height: number }) => [c.width, c.height])); }
    });
    port.postMessage({ type: 'DEVTOOLS_INIT', payload: { tabId: tabA } });
  }), [idA, idB]);
  expect(sizes).toEqual([[200, 100]]); // A's canvas, not B's 400×300
});

test.describe('with the back/forward cache on', () => {
  test.use({ bfcache: true });

  // Known bug, ledger "Extra open items: back/forward cache restore": the restored page keeps a relay port that
  // delivers nothing (no throw, no onDisconnect), and CANVAS_META is never sent again.
  test.fail('bfcache restore (ledger): a page restored by Back keeps capturing and lists its canvas', async ({ context, baseUrl, workerState }) => {
    const page = await openCanvasPage(context, `${baseUrl}/test.html`);
    await draw(page, 3);
    await expect.poll(async () => (await workerState(page)).commandCount).toBe(3);
    await page.evaluate(() => addEventListener('pageshow', (e) => { (window as unknown as { __restored: boolean }).__restored = e.persisted; }));
    await page.goto(`${baseUrl}/big.html`);
    await waitForInject(page);
    await draw(page, 1);
    await page.goBack({ waitUntil: 'commit' }); // a page restored from the cache fires no load event
    await expect.poll(() => page.evaluate(() => (window as unknown as { __restored?: boolean }).__restored)).toBe(true); // from the cache, not reloaded
    await draw(page, 2);
    await expect.poll(async () => (await workerState(page)).commandCount).toBe(2);
    expect((await workerState(page)).canvases.map((c) => [c.canvasId, c.width, c.height])).toEqual([[0, 200, 100]]);
  });
});
