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
  frameCount: number;
  bufferHasWrapped: boolean;
  recordingStatus: string;
  interrupted: boolean;
  /** Invalid commands and rejected batches/canvas descriptions the worker dropped for this tab (S5). */
  dropped: number;
  canvases: Record<string, unknown>[];
  /** Every frame, canvas by canvas, oldest first (LIST_CANVASES, LIST_FRAMES, one GET_FRAME each). */
  frames: { id: number; canvasId: number; commands: { method: string }[] }[];
  /** All frames' commands in that order, tagged with their canvas. */
  commands: { method: string; canvasId: number }[];
  commandCount: number;
}

interface Fixtures {
  /** Option: keep Chromium's back/forward cache on (Playwright turns it off by default). */
  bfcache: boolean;
  baseUrl: string;
  extensionId: string;
  /** Resolves a page's chrome tab id (matched by its current URL, which must be unique). */
  tabId: (page: Page) => Promise<number>;
  /** Reads the worker's capture state and commands for a page's tab, subscribing like a panel (DEVTOOLS_INIT). */
  workerState: (page: Page) => Promise<WorkerState>;
  /** Loads the real panel page with chrome.devtools stubbed to inspect `inspectedTabId`. */
  openPanel: (inspectedTabId: number, themeName?: 'dark' | 'default') => Promise<Page>;
  /** Stops the extension's service worker, as Chrome does when it idles out (ServiceWorker.stopAllWorkers). */
  stopWorker: () => Promise<void>;
}

interface InternalFixtures {
  /** An extension page (created on first use), so chrome.* APIs can be called from the test. */
  extPage: () => Promise<Page>;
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

export const test = base.extend<Fixtures & InternalFixtures>({
  bfcache: [false, { option: true }],

  baseUrl: async ({}, use) => {
    const s = await serve();
    await use(s.url);
    await s.close();
  },

  context: async ({ bfcache }, use) => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvaslint-e2e-'));
    // channel 'chromium' = Playwright's bundled Chromium in new headless mode (extensions work).
    const context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
      ...(bfcache && { ignoreDefaultArgs: ['--disable-back-forward-cache'] }),
    });
    await use(context);
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  },

  extensionId: async ({ context }, use) => {
    const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await use(new URL(sw.url()).host);
  },

  extPage: async ({ context, extensionId }, use) => {
    let helper: Page | undefined;
    await use(async () => {
      if (!helper) {
        helper = await context.newPage();
        await helper.goto(`chrome-extension://${extensionId}/popup/index.html`);
      }
      return helper;
    });
  },

  tabId: async ({ extPage }, use) => {
    await use(async (page) => {
      const ids = await (await extPage()).evaluate(
        async (url) => (await chrome.tabs.query({})).filter((t) => t.url === url).map((t) => t.id!),
        page.url(),
      );
      if (ids.length !== 1) throw new Error(`expected one tab at ${page.url()}, found ${ids.length}`);
      return ids[0];
    });
  },

  workerState: async ({ extPage, tabId }, use) => {
    await use(async (page) => {
      const id = await tabId(page);
      return (await extPage()).evaluate(async (tab) => {
        const port = chrome.runtime.connect({ name: 'devtools' });
        const replies = new Map<number, (payload: any) => void>();
        let nextId = 0;
        let onSnapshot!: (payload: any) => void;
        const snapshot = new Promise<any>((r) => { onSnapshot = r; });
        port.onMessage.addListener((m) => {
          if (m.type === 'WORKER_SNAPSHOT') onSnapshot(m.payload);
          if (m.type === 'REPLY') replies.get(m.id)?.(m.payload);
        });
        const request = (type: string, payload: object) => new Promise<any>((resolve) => {
          const reqId = nextId++;
          replies.set(reqId, resolve);
          port.postMessage({ type, id: reqId, payload });
        });
        port.postMessage({ type: 'DEVTOOLS_INIT', payload: { tabId: tab } });
        const state = await snapshot;
        const canvases = await request('LIST_CANVASES', {});
        const frames = [];
        for (const { canvasId } of canvases) {
          const range = await request('LIST_FRAMES', { canvasId });
          for (let frameId = range?.firstId ?? 0; range && frameId <= range.lastId; frameId++) {
            frames.push((await request('GET_FRAME', { canvasId, frameId })).frame);
          }
        }
        port.disconnect();
        const commands = frames.flatMap((f) => f.commands.map((c: { method: string }) => ({ method: c.method, canvasId: f.canvasId })));
        return { ...state, canvases, frames, commands, commandCount: commands.length } as WorkerState;
      }, id);
    });
  },

  stopWorker: async ({ context, extPage }, use) => {
    await use(async () => {
      const cdp = await context.newCDPSession(await extPage());
      await cdp.send('ServiceWorker.enable');
      await cdp.send('ServiceWorker.stopAllWorkers');
      await cdp.detach();
    });
  },

  openPanel: async ({ context, extensionId }, use) => {
    await use(async (inspectedTabId, themeName = 'dark') => {
      const page = await context.newPage();
      await page.addInitScript(([tabId, theme]) => {
        (chrome as any).devtools = { inspectedWindow: { tabId }, panels: { themeName: theme, setThemeChangeHandler() {} } };
      }, [inspectedTabId, themeName] as const);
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
