/**
 * e2e harness: bundled Chromium (new headless) with dist/ loaded as an
 * unpacked extension, plus a local HTTP server for demo/ and e2e/pages/.
 */
import { test as base, chromium, expect, type BrowserContext, type Page } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export { expect };

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = path.join(ROOT, 'dist');
const PAGE_DIRS = [path.join(ROOT, 'e2e', 'pages'), path.join(ROOT, 'demo')];

export interface WorkerState {
  renderBlocks: unknown[];
  commandCount: number;
  bufferHasWrapped: boolean;
  recordingStatus: string;
}

interface Fixtures {
  baseUrl: string;
  extensionId: string;
  /** Reads the worker's capture state via its own REQUEST_SNAPSHOT protocol. */
  workerState: () => Promise<WorkerState>;
  /** Loads the real panel page with chrome.devtools stubbed. */
  openPanel: (inspectedTabId?: number) => Promise<Page>;
}

function serve(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const name = path.basename(new URL(req.url ?? '/', 'http://x').pathname); // basename: no traversal
    const file = PAGE_DIRS.map((d) => path.join(d, name)).find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
    if (!file) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(fs.readFileSync(file));
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }) });
    }),
  );
}

export const test = base.extend<Fixtures>({
  baseUrl: async ({}, use) => {
    const s = await serve();
    await use(s.url);
    await s.close();
  },

  context: async ({}, use) => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvaslint-e2e-'));
    // channel 'chromium' = Playwright's bundled Chromium in new headless mode (extensions work).
    const context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
    });
    // The panel and popup load Google Fonts (ledger S9); keep tests offline-safe.
    await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await use(context);
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  },

  extensionId: async ({ context }, use) => {
    const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await use(new URL(sw.url()).host);
  },

  workerState: async ({ context, extensionId }, use) => {
    let helper: Page | undefined;
    await use(async () => {
      if (!helper) {
        helper = await context.newPage();
        await helper.goto(`chrome-extension://${extensionId}/popup/index.html`);
      }
      return helper.evaluate(
        () =>
          new Promise<WorkerState>((resolve) => {
            const port = chrome.runtime.connect({ name: 'devtools' });
            port.onMessage.addListener((m) => {
              if (m.type !== 'WORKER_SNAPSHOT') return;
              port.disconnect();
              resolve(m.payload);
            });
            port.postMessage({ type: 'REQUEST_SNAPSHOT' });
          }),
      );
    });
  },

  openPanel: async ({ context, extensionId }, use) => {
    await use(async (inspectedTabId = 1) => {
      const page = await context.newPage();
      await page.addInitScript((tabId) => {
        (chrome as any).devtools = { inspectedWindow: { tabId }, panels: {} };
      }, inspectedTabId);
      await page.goto(`chrome-extension://${extensionId}/panel/index.html`);
      return page;
    });
  },
});

/** Opens a test page and waits for the inject script to have patched the canvas prototype. */
export async function openCanvasPage(context: BrowserContext, url: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(url);
  await waitForInject(page);
  return page;
}

export function waitForInject(page: Page): Promise<unknown> {
  return page.waitForFunction(() => !CanvasRenderingContext2D.prototype.fillRect.toString().includes('[native code]'));
}

/** Issues `n` intercepted commands (n fillRect calls, no state setters). */
export function draw(page: Page, n: number): Promise<void> {
  return page.evaluate((count) => {
    const ctx = document.querySelector('canvas')!.getContext('2d')!;
    for (let i = 0; i < count; i++) ctx.fillRect(i, 0, 1, 1);
  }, n);
}
