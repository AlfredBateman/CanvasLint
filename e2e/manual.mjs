// Manual run on real pages (from the final audit, docs/FINAL-AUDIT.md): loads dist/ as an unpacked
// extension, opens the real panel per tab, walks every canvas, and reports panel/page errors and replay
// warnings. Not part of `npm test` (it needs the network): `npm run build && node e2e/manual.mjs`.
// Writes report.json and screenshots to test-results/manual/.
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIST = path.resolve('dist');
const OUT = path.resolve('test-results', 'manual');
fs.mkdirSync(OUT, { recursive: true });

const PAGES = [
  ['multi-canvas', 'https://excalidraw.com/', async (p) => {
    // draw a rectangle so the interactive and static canvases both work
    await p.keyboard.press('r');
    await p.mouse.move(400, 300); await p.mouse.down(); await p.mouse.move(600, 450, { steps: 10 }); await p.mouse.up();
  }],
  ['animation', 'https://particles.js.org/', async (p) => { await p.mouse.move(500, 400, { steps: 20 }); }],
  ['load-draw', 'https://www.chartjs.org/docs/latest/samples/bar/vertical.html', async () => {}],
];

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvaslint-manual-'));
const context = await chromium.launchPersistentContext(userDataDir, {
  channel: 'chromium',
  viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
});
const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
const extId = new URL(sw.url()).host;
const report = {};
const workerConsole = [];
sw.on('console', (m) => workerConsole.push(`${m.type()}: ${m.text().slice(0, 300)}`)); // fires only if this Playwright supports SW console events
const ext = await context.newPage();
await ext.goto(`chrome-extension://${extId}/popup/index.html`);

const isOurs = (t) => /canvaslint|chrome-extension:/i.test(t);

for (const [name, url, act] of PAGES) {
  const r = (report[name] = { url, pageErrors: [], pageConsoleErrors: [], panelErrors: [], panelConsole: [] });
  const page = await context.newPage();
  page.on('pageerror', (e) => r.pageErrors.push(String(e.stack ?? e).slice(0, 400)));
  page.on('console', (m) => { if (m.type() === 'error' || isOurs(m.text())) r.pageConsoleErrors.push(`${m.type()}: ${m.text().slice(0, 300)}`); });
  try { await page.goto(url, { waitUntil: 'load', timeout: 45000 }); } catch (e) { r.gotoError = String(e).slice(0, 200); }
  await page.waitForTimeout(3000);
  await act(page).catch((e) => { r.actError = String(e).slice(0, 200); });
  await page.waitForTimeout(1500);
  r.injected = await page.evaluate(() => !CanvasRenderingContext2D.prototype.fillRect.toString().includes('[native code]')).catch(() => 'n/a');
  r.pageCanvases = await page.evaluate(() => [...document.querySelectorAll('canvas')].map((c) => `${c.width}x${c.height}`)).catch(() => []);

  const tabId = await ext.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u.split('#')[0].replace(/\/$/, '')))?.id, page.url());
  r.tabId = tabId;
  const panel = await context.newPage();
  panel.on('pageerror', (e) => r.panelErrors.push(String(e.stack ?? e).slice(0, 400)));
  panel.on('console', (m) => { if (['error', 'warning'].includes(m.type())) r.panelConsole.push(`${m.type()}: ${m.text().slice(0, 300)}`); });
  await panel.addInitScript((id) => { chrome.devtools = { inspectedWindow: { tabId: id }, panels: { themeName: 'dark', setThemeChangeHandler() {} } }; }, tabId);
  await panel.goto(`chrome-extension://${extId}/panel/index.html`);
  await panel.waitForTimeout(2500);
  await panel.screenshot({ path: path.join(OUT, `${name}-live.png`) });

  const opts = await panel.getByLabel('Canvas', { exact: true }).locator('option').allTextContents().catch(() => []);
  r.pickerOptions = opts;
  r.frameCounter = await panel.locator('.frame-counter').innerText().catch(() => null);
  r.commandRows = await panel.locator('.command-item').count();

  // Walk every canvas in the picker: oldest frame, newest, step commands, Findings and State tabs.
  r.perCanvas = [];
  for (const label of opts) {
    const sel = panel.getByLabel('Canvas', { exact: true });
    const cur = await sel.evaluate((el) => el.selectedOptions[0]?.textContent);
    if (cur !== label) await sel.selectOption({ label }).catch(() => {}); // a native select fires no change for the current option
    await panel.waitForTimeout(600);
    const tl = panel.getByLabel(/^Timeline/);
    await tl.press('Home').catch(() => {});
    await panel.waitForTimeout(400);
    await tl.press('End').catch(() => {});
    await panel.waitForTimeout(400);
    const cmd = panel.getByLabel('Command in frame');
    await cmd.press('Home').catch(() => {});
    for (let i = 0; i < 5; i++) await cmd.press('ArrowRight').catch(() => {});
    await cmd.press('End').catch(() => {});
    await panel.waitForTimeout(300);
    await panel.getByRole('tab', { name: /Findings/ }).click().catch(() => {});
    const findings = await panel.locator('.findings').innerText().catch(() => '');
    await panel.getByRole('tab', { name: /State/ }).click().catch(() => {});
    await panel.waitForTimeout(200);
    const warnings = await panel.locator('.canvas-foot').innerText().catch(() => '');
    const warnList = await panel.locator('.canvas-foot__list li').allTextContents().catch(() => []);
    const painted = await panel.locator('.replay-canvas').evaluate((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; }).catch(() => -1);
    r.perCanvas.push({ label, counter: await panel.locator('.frame-counter').innerText().catch(() => null),
      rows: await panel.locator('.command-item').count(), foot: warnings.replace(/\s+/g, ' ').slice(0, 300),
      findings: findings.replace(/\s+/g, ' ').slice(0, 120), warnList: [...new Set(warnList.map((w) => w.replace(/#\d+/, '').replace(/refId: [0-9a-f]+/, 'refId')))], paintedPixels: painted });
    await panel.screenshot({ path: path.join(OUT, `${name}-${opts.indexOf(label)}.png`) });
  }
  const notice = await panel.locator('.notice').allInnerTexts().catch(() => []);
  r.notices = notice;
  await panel.close();
  await page.close();
}
report.workerConsole = workerConsole;
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await context.close();
fs.rmSync(userDataDir, { recursive: true, force: true });
