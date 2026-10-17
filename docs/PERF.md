# Performance

All numbers come from `npm run bench` (`scripts/bench.mjs`) in this repo. Nothing here is estimated.

## Setup

- **Machine:** Intel Core i5-1240P (4P + 8E cores), 15.7 GB RAM, Windows 11 Pro 10.0.26200, on AC power, Windows "Balanced" power plan.
- **Browser:** Playwright 1.64.1's bundled Chromium 156.0.8078.4, new headless, `--disable-frame-rate-limit --disable-gpu-vsync` (frame rate uncapped, so the frame interval is the real per-frame cost, not a 16.7 ms vsync wait). Node 22.22.2.
- **Load:** `demo/bench.html?rects=5000&lines=2000&saves=10`: per animation frame, `clearRect`, 10 × (`save`, `fillStyle = "hsl(…)"`, 500 × `fillRect`, `restore`), then `beginPath`, `moveTo`, 2,000 × `lineTo`, `stroke`. That is **7,034 commands per frame** on one 800×600 canvas.
- **Runs:** 3 × (without extension, with extension), alternating, 30 s each after a 3 s warm-up. Tables show the median of the 3 runs.

## What is measured

| Metric | How |
|---|---|
| Frame time avg / p95 | Interval between consecutive `requestAnimationFrame` timestamps on the bench page |
| Draw callback avg | `performance.now()` around the page's own draw code; with the extension this includes every intercepted call |
| Page main thread / frame | CDP `Performance.getMetrics` `TaskDuration` delta ÷ frames (includes the inject flush, `postMessage` and the content-script relay, which run on the page's main thread) |
| Worker CPU | CDP CPU profile of the service worker for the 30 s window; non-`(idle)` sample time. Also shown per page frame |
| Heap after 30 s | `Runtime.getHeapUsage().usedSize` after `HeapProfiler.collectGarbage`, on the page and on the worker |
| Panel, live | Panel page `TaskDuration` per second over 10 s in live mode while the page draws |
| Panel, rows | `.command-item` elements in the DOM for the loaded 7,034-command frame |
| Panel, frame switch | Move the frame slider back one frame, until the new frame's rows are shown, plus one animation frame; 20 switches |
| Panel, scrub step | Command slider +1 from command 4,923 (70 %) until that row is selected, plus one animation frame; 300 steps |
| Panel, pinned | Panel `TaskDuration` per second over 5 s with a frame and command pinned while recording continues (count updates arrive, nothing visible changes) |

Run-to-run spread on this machine was up to 2× in earlier runs (CPU boost, P/E core scheduling); the runs below were within 5 % of each other on every page metric. Compare medians of runs made back to back.

## Baseline (before optimization, commit `fa4983c` source)

| | Without extension | With extension |
|---|---:|---:|
| Frames drawn in 30 s | 8,000 | 2,301 |
| Frame time avg | 3.75 ms | 13.16 ms |
| Frame time p95 | 7.4 ms | 24.0 ms |
| Draw callback avg | 0.70 ms | 5.51 ms |
| Page main thread / frame | 3.74 ms | 13.12 ms |
| Worker CPU | — | 27.1 s in 30 s (90 % of a core), 11.8 ms per page frame |
| Page heap after 30 s | 1.0 MB | 2.3 MB |
| Worker heap after 30 s | — | 20.5 MB |

Overhead with the extension: frame time ×3.5 (+9.4 ms per frame), and the worker is close to one full core.

| Panel (bench tab, with extension) | Baseline |
|---|---:|
| Bench page fps with the panel open in live mode | 27.3 |
| Panel main thread, live mode | 845 ms/s |
| Rows in the DOM for a 7,034-command frame | 7,034 |
| Frame switch avg / p95 | 189 / 219 ms |
| Command scrub step avg / p95 | 49.7 / 57.7 ms |
| Panel main thread, pinned frame while recording | 153 ms/s |
