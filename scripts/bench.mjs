// Performance bench (docs/PERF.md): runs demo/bench.html in Playwright's Chromium
// without the extension, then with dist/ loaded, and prints the numbers as JSON.
//
//   npm run bench                           3 × (without, with), 30 s each, default load
//   npm run bench -- 10 1 "rects=8000&lines=2000&saves=10"   seconds, repeats, load
//
// Prints every run and the median of each number. Runs on one machine vary by up to
// 2× (CPU boost, P/E cores), so compare medians of runs made back to back.
//
// Frame rate is uncapped (--disable-frame-rate-limit, --disable-gpu-vsync), so the
// rAF interval is the page's real per-frame cost, not a 16.7 ms vsync wait.
import { chromium } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = path.join(ROOT, 'dist');
const SECONDS = Number(process.argv[2] ?? 30);
const REPEATS = Number(process.argv[3] ?? 3);
const QUERY = process.argv[4] ?? 'rects=5000&lines=2000&saves=10';
const WARMUP_MS = 3000;
const FLAGS = ['--disable-frame-rate-limit', '--disable-gpu-vsync'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const p95 = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.95)];
const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
const MB = (bytes) => round(bytes / 2 ** 20, 1);

function serve() {
  const server = http.createServer((req, res) => {
    const file = path.join(ROOT, 'demo', path.basename(new URL(req.url, 'http://x').pathname));
    if (!fs.existsSync(file)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(fs.readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/** CDP commands to the extension's service worker, routed through a browser session (non-flattened). */
async function attachWorker(browserSession) {
  const { targetInfos } = await browserSession.send('Target.getTargets');
  const target = targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith('chrome-extension://'));
  const { sessionId } = await browserSession.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
  const pending = new Map();
  let nextId = 0;
  browserSession.on('Target.receivedMessageFromTarget', (e) => {
    if (e.sessionId !== sessionId) return;
    const m = JSON.parse(e.message);
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
  });
  return (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    browserSession.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }).catch(reject);
  });
}

/** Non-idle time in a CPU profile, ms. */
function busyMs(profile) {
  const idle = new Set(profile.nodes.filter((n) => n.callFrame.functionName === '(idle)').map((n) => n.id));
  let us = 0;
  profile.samples.forEach((id, i) => { if (!idle.has(id)) us += profile.timeDeltas[i]; });
  return us / 1000;
}

async function heapMB(send) {
  await send('HeapProfiler.collectGarbage');
  return MB((await send('Runtime.getHeapUsage')).usedSize);
}

/** Main-thread task time of a page so far, ms (CDP Performance.getMetrics TaskDuration). */
async function taskMs(session) {
  const { metrics } = await session.send('Performance.getMetrics');
  return metrics.find((m) => m.name === 'TaskDuration').value * 1000;
}

async function run(baseUrl, withExtension) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvaslint-bench-'));
  const args = withExtension ? [...FLAGS, `--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`] : FLAGS;
  const context = await chromium.launchPersistentContext(userDataDir, { channel: 'chromium', args });
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort()); // panel fonts (ledger S9): stay offline
  try {
    const result = { browser: context.browser()?.version() };
    let worker;
    if (withExtension) {
      if (!context.serviceWorkers().length) await context.waitForEvent('serviceworker');
      worker = await attachWorker(await context.browser().newBrowserCDPSession());
      await worker('Profiler.enable');
    }

    const page = await context.newPage();
    const pageSession = await context.newCDPSession(page);
    await pageSession.send('Performance.enable');
    await page.goto(`${baseUrl}/bench.html?${QUERY}`);
    await sleep(WARMUP_MS);

    // ── Page: frame times, main-thread time, worker CPU ──
    await page.evaluate(() => { window.__bench.stamps = []; window.__bench.draw = []; });
    const task0 = await taskMs(pageSession);
    if (worker) await worker('Profiler.start');
    await sleep(SECONDS * 1000);
    const { stamps, draw } = await page.evaluate(() => window.__bench);
    const task1 = await taskMs(pageSession);
    const intervals = stamps.slice(1).map((t, i) => t - stamps[i]);
    Object.assign(result, {
      frames:          stamps.length,
      frameAvgMs:      round(avg(intervals)),
      frameP95Ms:      round(p95(intervals)),
      drawAvgMs:       round(avg(draw)),
      drawP95Ms:       round(p95(draw)),
      mainThreadMsPerFrame: round((task1 - task0) / stamps.length),
    });
    if (worker) {
      const { profile } = await worker('Profiler.stop');
      result.workerCpuMs = Math.round(busyMs(profile));
      result.workerCpuPct = round(busyMs(profile) / (SECONDS * 10), 1);
      result.workerCpuMsPerFrame = round(busyMs(profile) / stamps.length);
    }
    result.pageHeapMB = await heapMB((m, p) => pageSession.send(m, p));
    if (worker) result.workerHeapMB = await heapMB(worker);

    if (withExtension) result.panel = await benchPanel(context, page);
    return result;
  } finally {
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

/** Panel on the bench tab: live-mode cost, rendered rows, frame switch and command scrub times. */
async function benchPanel(context, page) {
  const extensionId = new URL(context.serviceWorkers()[0].url()).host;
  const helper = await context.newPage();
  await helper.goto(`chrome-extension://${extensionId}/popup/index.html`);
  const tabId = await helper.evaluate(async (url) => (await chrome.tabs.query({})).find((t) => t.url === url).id, page.url());
  await helper.close();

  const panel = await context.newPage();
  await panel.addInitScript((id) => { chrome.devtools = { inspectedWindow: { tabId: id }, panels: {} }; }, tabId);
  const session = await context.newCDPSession(panel);
  await session.send('Performance.enable');
  await panel.goto(`chrome-extension://${extensionId}/panel/index.html`);
  await panel.locator('.command-item').first().waitFor();
  await sleep(2000);

  // Live mode: the newest frame is refetched and replayed on every ~4 Hz count update.
  const LIVE_S = 10;
  const pageFrames0 = await page.evaluate(() => window.__bench.frames);
  const live0 = await taskMs(session);
  await sleep(LIVE_S * 1000);
  const liveMsPerS = round((await taskMs(session) - live0) / LIVE_S, 0);
  const pageFps = round((await page.evaluate(() => window.__bench.frames) - pageFrames0) / LIVE_S, 1);

  await panel.getByRole('button', { name: 'Pause recording' }).click();
  await sleep(1000);
  const SWITCHES = 20, STEPS = 300;
  const t0 = await taskMs(session);
  const switchTimes = await panel.evaluate(async (n) => {
    const frame = () => new Promise(requestAnimationFrame);
    const until = async (cond) => { while (!cond()) await frame(); };
    const set = (el, v) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    // Row 002 is the frame's first fillStyle, whose hue changes every frame.
    const row2 = () => [...document.querySelectorAll('.command-item')]
      .find((r) => r.querySelector('.command-item__index')?.textContent === '002')?.textContent;
    const slider = document.querySelectorAll('input.timeline-slider')[0];
    const times = [];
    for (let i = 1; i <= n; i++) {
      const before = row2();
      const start = performance.now();
      set(slider, Number(slider.max) - i);
      await until(() => row2() !== undefined && row2() !== before);
      await frame();
      times.push(performance.now() - start);
    }
    return times;
  }, SWITCHES);
  const t1 = await taskMs(session);
  // The newest frame can be partial (pause drops batches in flight); the one switched to is complete.
  const commands = Number(await panel.locator('.pane__meta').first().textContent());
  const renderedRows = await panel.locator('.command-item').count();
  const START = Math.floor(commands * 0.7);

  const scrubTimes = await panel.evaluate(async ([start, steps]) => {
    const frame = () => new Promise(requestAnimationFrame);
    const until = async (cond) => { while (!cond()) await frame(); };
    const set = (el, v) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const selected = () => document.querySelector('.command-item--selected .command-item__index')?.textContent;
    const pad = (i) => String(i).padStart(3, '0');
    const slider = document.querySelectorAll('input.timeline-slider')[1];
    set(slider, start);
    await until(() => selected() === pad(start));
    const times = [];
    for (let i = start + 1; i <= start + steps; i++) {
      const t = performance.now();
      set(slider, i);
      await until(() => selected() === pad(i));
      await frame();
      times.push(performance.now() - t);
    }
    return times;
  }, [START, STEPS]);
  const t2 = await taskMs(session);

  // A frame and command are pinned; recording resumes, so ~4 Hz count updates arrive that change nothing on screen.
  const PINNED_S = 5;
  await panel.getByRole('button', { name: 'Start recording' }).click();
  await sleep(1000);
  const p0 = await taskMs(session);
  await sleep(PINNED_S * 1000);
  const pinnedMsPerS = round((await taskMs(session) - p0) / PINNED_S, 0);

  return {
    pageFpsWithPanelLive: pageFps,
    liveMainThreadMsPerS: liveMsPerS,
    commands,
    renderedRows,
    frameSwitchAvgMs: round(avg(switchTimes)),
    frameSwitchP95Ms: round(p95(switchTimes)),
    frameSwitchTaskMs: round((t1 - t0) / SWITCHES),
    scrubFrom: START,
    scrubStepAvgMs: round(avg(scrubTimes)),
    scrubStepP95Ms: round(p95(scrubTimes)),
    scrubStepTaskMs: round((t2 - t1) / STEPS),
    pinnedMainThreadMsPerS: pinnedMsPerS,
  };
}

const server = await serve();
const baseUrl = `http://127.0.0.1:${server.address().port}`;
try {
  const runs = [];
  for (let i = 0; i < REPEATS; i++) runs.push({ without: await run(baseUrl, false), with: await run(baseUrl, true) });
  const median = (vals) => {
    if (typeof vals[0] !== 'number') return vals[0];
    const s = [...vals].sort((a, b) => a - b);
    return s.length % 2 ? s[(s.length - 1) / 2] : round((s[s.length / 2 - 1] + s[s.length / 2]) / 2);
  };
  const merge = (objs) => Object.fromEntries(Object.keys(objs[0]).map((k) =>
    [k, typeof objs[0][k] === 'object' ? merge(objs.map((o) => o[k])) : median(objs.map((o) => o[k]))]));
  console.log(JSON.stringify({ load: QUERY, seconds: SECONDS, median: merge(runs), runs }, null, 2));
} finally {
  server.close();
  server.closeAllConnections();
}
