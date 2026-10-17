import { test, expect, openCanvasPage, waitForInject, draw } from './harness';

const N = 10;

test('commands drawn after page idle are captured', async ({ context, baseUrl, workerState }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  await draw(page, N);
  await expect.poll(async () => (await workerState()).commandCount).toBe(N);
});

test.fail('B3: a page draw is visible to the panel without reopening it', async ({ context, baseUrl, openPanel }) => {
  const panel = await openPanel();
  await expect(panel.locator('.timeline-bar__step')).toBeVisible(); // panel mounted, count 0
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  await draw(page, N);
  await expect(panel.locator('.timeline-bar__total')).toHaveText('/ 0010 cmd', { timeout: 5_000 });
});

test.fail("B5: a tab navigating does not wipe another tab's capture", async ({ context, baseUrl, workerState }) => {
  const a = await openCanvasPage(context, `${baseUrl}/test.html`);
  const b = await openCanvasPage(context, `${baseUrl}/test.html`);
  await draw(a, N);
  await expect.poll(async () => (await workerState()).commandCount).toBe(N);

  await b.goto(`${baseUrl}/test.html?next`);
  await waitForInject(b);
  await draw(b, 1); // sentinel: once it lands, B's PAGE_NAVIGATED has certainly been processed
  await expect.poll(async () => (await workerState()).commandCount).toBeGreaterThan(0);
  expect((await workerState()).commandCount).toBe(N + 1);
});
