import { test, expect, openCanvasPage } from './harness';

test('S9: the panel and the popup request nothing from another origin', async ({ context, baseUrl, extensionId, openPanel, tabId }) => {
  const page = await openCanvasPage(context, `${baseUrl}/test.html`);
  const panel = await openPanel(await tabId(page));
  const popup = await context.newPage();
  const urls: string[] = [];
  for (const p of [panel, popup]) p.on('request', (r) => urls.push(r.url()));
  await panel.reload();
  await popup.goto(`chrome-extension://${extensionId}/popup/index.html`);
  await panel.waitForTimeout(500);
  expect(urls.length).toBeGreaterThan(0);
  expect(urls.filter((u) => !u.startsWith(`chrome-extension://${extensionId}/`))).toEqual([]);
});
