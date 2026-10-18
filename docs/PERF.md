# Performance

Numbers come from `npm run bench` (`scripts/bench.mjs`) in this repo unless a probe is named. Nothing here is estimated.

## Setup

- **Machine:** Intel Core i5-1240P (4P + 8E cores), 15.7 GB RAM, Windows 11 Pro 10.0.26200, on AC power, Windows "Balanced" power plan.
- **Browser:** Playwright 1.64.1's bundled Chromium 156.0.8078.4, new headless, `--disable-frame-rate-limit --disable-gpu-vsync` (frame rate uncapped, so the frame interval is the real per-frame cost, not a 16.7 ms vsync wait). Node 22.22.2.
- **Load:** `demo/bench.html?rects=5000&lines=2000&saves=10`: per animation frame, `clearRect`, 10 × (`save`, `fillStyle = "hsl(…)"`, 500 × `fillRect`, `restore`), then `beginPath`, `moveTo`, 2,000 × `lineTo`, `stroke`. That is **7,034 commands per frame** on one 800×600 canvas. Almost every argument is a number. Loads heavy in strings or objects (`fillText`, gradients, images) were not measured.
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

Run-to-run spread on this machine was up to 2× in the first runs (CPU boost, P/E core scheduling). The baseline and final runs below were within 5 % of each other on every page metric. Compare medians of runs made back to back.

## Baseline vs after

Baseline: source at `fa4983c`, measured by `8432f30`. After: `7b837b2`. Same machine, browser, load and script; 3 × 30 s each.

| Bench page | Without extension | With, baseline | With, after |
|---|---:|---:|---:|
| Frames drawn in 30 s | 8,052 | 2,301 | 7,385 |
| Frame time avg | 3.73 ms | 13.16 ms | **4.07 ms** |
| Frame time p95 | 7.2 ms | 24.0 ms | **8.6 ms** |
| Draw callback avg | 0.69 ms | 5.51 ms | **1.55 ms** |
| Page main thread / frame | 3.71 ms | 13.12 ms | **4.05 ms** |
| Worker CPU in 30 s | — | 27.1 s (90 % of a core) | **11.4 s (38 %)** |
| Worker CPU per page frame | — | 11.8 ms | **1.55 ms** |
| Page heap after 30 s | 1.0 MB | 2.3 MB | 2.0 MB |
| Worker heap after 30 s | — | 20.5 MB | 32.6 MB |

"Without extension" is the after run's median (the baseline run's was 3.75 / 7.4 / 0.70 ms, 1.0 MB).

| Panel (bench tab) | Baseline | After |
|---|---:|---:|
| Rows in the DOM for a 7,034-command frame | 7,034 | **36** |
| Panel main thread, live mode | 845 ms/s | **33 ms/s** |
| Frame switch avg / p95 | 189 / 219 ms | **21.1 / 22.4 ms** |
| Command scrub step avg / p95 | 49.7 / 57.7 ms | **3.7 / 4.5 ms** |
| Panel main thread, pinned frame while recording | 153 ms/s | **6 ms/s** |
| Bench page fps with the panel open in live mode | 27.3 | 111.4 |

**Worker heap went up, and that is the cap being used.** The history is capped at 32 MiB of *estimated* bytes. The old per-command objects were estimated at several times their real size, so eviction started around 20 MB of real heap. The compact batches are estimated at 8 bytes per number, close to what V8 holds. Probe (`dist/` of each version, 30 s of the bench load, then the worker's frame count and heap after GC): baseline kept **35 frames in 21.2 MB (621 KB per frame)**; after keeps **135 frames in 33.1 MB (251 KB per frame)**. That is 3.9× more history for 1.6× the heap. The cap is still per tab.

## The overhead that remains

With the extension recording, against the same page without it:

- **Frame time:** +0.34 ms per frame on average (4.07 vs 3.73 ms, **+9 %**). At p95 it is +1.4 ms (8.6 vs 7.2 ms, **+19 %**).
- **Draw callback:** the page's own draw code takes **2.2×** as long (1.55 vs 0.69 ms). The extra 0.86 ms over 7,034 calls is about 120 ns per intercepted call. The frame-time overhead is smaller than this because the uncapped frame interval here is not bound by the draw code alone.
- **Worker:** **38 % of one core** while this page draws at ~245 fps (1.55 ms of worker CPU per page frame). A vsync-capped 60 fps page was not measured.
- **Memory:** worker heap grows to the 32 MiB cap per drawing tab (32.6 MB measured) and stays there; page heap +1.0 MB.
- **Panel open in live mode:** the bench page drops to 111 fps, from about 245 fps with the panel closed (1000 / 4.07 ms). The panel page itself uses only 33 ms/s of main thread. The rest was not isolated: the panel is a second page in the same headless browser, so this includes contention, not only panel work.

This is one load: 7,034 commands per frame, nearly all numeric. Pages with many strings or objects per call pay more per call (each non-number argument is serialized on its own).

## What each change did

Intermediate runs: 2 × 20 s each, same load, compared with the run before it. They were noisier than the 3 × 30 s runs above, so only clear differences were kept.

| Change (commit) | Measured effect |
|---|---|
| Compact batches: header + numbers in one array, other args in a second; one timestamp per frame; canvas looked up once per batch; worker stores a single-canvas batch without copying and decodes only the requested frame (`9a57342`) | Frame time 13.16 → 4.26 ms, draw 5.51 → 1.71 ms, worker 11.8 → 1.65 ms per frame |
| Eager flush at 4,096 commands instead of 500 (`9a57342`) | Frame time 4.26 → 4.06 ms, draw 1.71 → 1.56 ms, worker 1.65 → 1.49 ms per frame |
| Virtualized command list, memoized rows (`efde5f9`) | Rows 7,034 → 36; live 879 → 37 ms/s; frame switch 190 → 21 ms; scrub step 48 → 6.7 ms; pinned 169 → 6 ms/s |
| Replay continues from the previous cursor when scrubbing forward in the same frame (`f13f4b0`) | Scrub step 6.65 → 3.99 ms (p95 14.4 → 4.9 ms); panel main thread per step 6.3 → 3.2 ms |
| Count updates re-render only the timeline: `useFrames` in its own component, numeric selectors, unchanged canvas list kept (`7b837b2`) | Render-count probe, 5 s pinned while recording: `PanelApp` 32 → 0, `PanelHeader` 48 → 0, `CommandList` 32 → 0, `ReplayCanvas` 48 → 0, `TimelineSlider` 32 → 16 (its range does change). Time: within noise after virtualization (pinned 7 → 6.5 ms/s) |

| Lint in the panel (`useFindings`), live lint throttled to once per second | Live panel main thread, same load, 3 × 15 s, back to back on a machine ~1.6× slower than the "After" runs above: lint off 50 / 51 ms/s, lint on 57 / 58 ms/s (**+7 ms/s**). Unthrottled it was 67 / 70 ms/s: each live update fetched the previous frame as well. Pinned (7–9 ms/s), frame switch (27 ms) and scrub step (5.3 ms) did not change. `lintFrame` alone: 3.6 ms median on a 7,000-command frame in Node |

**Why the "After" table was not re-used for this change:** the 3 × 30 s run before it had the page without the extension at 6.36 ms per frame (3.73 ms in the "After" run) and live panel 77–79 ms/s with lint on, so absolute numbers on this machine at that moment do not compare with the table. The lint cost is the A/B pair above.

**Measured and not kept:**

| Tried | Result |
|---|---|
| `arguments` instead of rest parameters in the wrappers | No change (draw 1.56 vs 1.58 ms) |
| Fixed-parameter wrapper for calls with ≤ 4 arguments (no args array) | Draw 1.56 → 1.39 ms, but frame time 4.06 vs 4.05 ms and main thread per frame unchanged; not worth ~40 lines |
| `Float64Array` transferred to the content script | Draw 1.56 → 1.23 ms, frame time 4.06 vs 4.07 ms, page heap 1.9 → 2.7 MB: the cost moved to the content script, on the same thread |
| Typed arrays on the content → worker port | Not possible: the port serializes JSON (probe: a `Float64Array` arrives as `{"0": …}`) |
| Sending compact chunks to the panel and decoding there | Frame switch 21.1 vs 20.8 ms: noise |
| `React.memo` on the three panes | No render count changed once the selectors were fixed |
| Pixel checkpoints for replay | Not built: context state (transform, styles, clip, current path) cannot be restored from pixels |

## Panel redesign (UI pass)

The panel's layout, tokens, timeline and replay pane changed (docs/UI-AUDIT.md); the replay engine, worker and inject script did not. Bench run on the previous commit and on the redesign, same machine and session, 3 × 30 s medians each (npm run bench):

| Panel (bench tab) | Previous commit | Redesign, first version | Redesign, final | Table above |
|---|---:|---:|---:|---:|
| Page frame time with extension | 3.99 ms | 4.08 ms | 4.01 ms | 4.07 ms |
| Panel main thread, live mode | 38 ms/s | 66 ms/s | 42 ms/s | 33 ms/s |
| Panel main thread, pinned frame while recording | 7 ms/s | 26 ms/s | 7 ms/s | 6 ms/s |
| Frame switch avg / p95 | 21.1 / 22.5 ms | 22.8 / 24.2 ms | 22.9 / 24.1 ms | 21.1 / 22.4 ms |
| Command scrub step avg / p95 | 4.07 / 4.8 ms | 6.27 / 7.1 ms | **5.12 / 6.0 ms** | 3.7 / 4.5 ms |

Found by bisecting with 15 s × 1 runs (one change at a time, noise about ±0.2 ms): a CSS-animated blinking recording dot cost about 20 ms/s live and 17 ms/s pinned (removed; the dot is static); a 120 ms background transition on command rows cost about 1 ms per scrub step (removed). No effect measured from: smooth instead of pixelated downscaling, the stage's dot-grid background, container-type: size on the stage, the replay-warnings list, an auto-sized readout column, font ligatures, the commands track's shading (about 0.2 ms).

**Not fixed:** the scrub step is still about 26 % slower than the previous commit (5.12 vs 4.07 ms; per step main-thread task 4.1 vs 3.3 ms) and the live mode about 11 % (42 vs 38 ms/s); frame switch is +8 % (inside the 10 % band). The remaining cause was not isolated: the React work per step is the same components, so it is style, layout or paint in the new layout. Not profiled. The two dropped effects (blinking dot, row transitions) are a deliberate cost of the fix.

## Regression check

Manual, not in CI: see "Bench" in `CLAUDE.md`. Compare `npm run bench` medians against the "After" columns above.

## Keyboard and accessibility pass

`CommandList.tsx` changed (rows are `div role="option"` in a `listbox`, not buttons), plus a window `keydown` listener and a footer. Bench run after it, 3 × 30 s medians (npm run bench), compared with the "Redesign, final" column above, which was measured in another session:

| | This change | Redesign, final | Table at the top |
|---|---:|---:|---:|
| Page frame time with extension | 4.09 ms | 4.01 ms | 4.07 ms |
| Rows in the DOM | 35 | – | 36 |
| Panel main thread, live mode | 44 ms/s | 42 ms/s | 33 ms/s |
| Panel main thread, pinned frame while recording | 7 ms/s | 7 ms/s | 6 ms/s |
| Frame switch avg / p95 | 22.7 / 24.2 ms | 22.9 / 24.1 ms | 21.1 / 22.4 ms |
| Command scrub step avg / p95 | 5.25 / 6.0 ms | 5.12 / 6.0 ms | 3.7 / 4.5 ms |

Within 5 % of the redesign numbers on every row. This is not an A/B against the previous commit in one session, so a change of that size would not show. The known gaps to the first table (scrub step, live mode) are the ones recorded above and are unchanged, not fixed.
