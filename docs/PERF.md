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

## The live-mode and scrub-step gaps, measured (after the final audit)

The final audit found live mode at 47 ms/s (+42 %) and the scrub step at 5.58 ms (+51 %) against the "After" table, with no reason recorded. Measured here; the old numbers above are unchanged.

**Not the machine.** `7b837b2` (the commit the "After" table measured) checked out in a temporary worktree outside the repo, `npm ci`, its own `npm run bench` (same script and page as HEAD), 3 × 30 s medians: live **34 ms/s**, pinned 6 ms/s, frame switch 21.3 ms, scrub step **3.87 ms**, rows 36 — the table's 33 / 6 / 21.1 / 3.7 / 36. HEAD (`c5fd770`), 3 × 30 s just before it: live 46 ms/s, pinned 7, frame switch 23.9 ms, scrub step 5.53 ms. (The page without the extension measured 3.71 and 4.23 ms in those two runs, so the page rows of that pair don't compare; the panel rows match the table at `7b837b2`.)

**Which commit.** Every commit since `7b837b2` that changed `src/panel` or `src/lint`, built in that worktree and run back to back with one probe in the same session: the bench's load, then the panel's main-thread time split with CDP `Performance.getMetrics`, 3 × 10 s live and 3 × 300 scrub steps, medians:

| Commit | Live task ms/s | Live script ms/s | Scrub step ms | Scrub task ms | Scrub style ms |
|---|---:|---:|---:|---:|---:|
| `7b837b2` ("After") | 33.5 | 11.7 | 3.83 | 3.06 | 0.14 |
| `f33efec` lint in the panel | **39.4** | 13.2 | 4.23 | 3.38 | 0.15 |
| `709a5dd` State Inspector | 40.2 | 14.3 | 4.46 | 3.56 | 0.16 |
| `1c0d906` image-load replay | 38.1 | 13.7 | 4.21 | 3.38 | 0.14 |
| `dc9e760` export/import | 40.1 | 13.6 | 4.21 | 3.40 | 0.14 |
| `d7c1521` fonts | 40.9 | 14.5 | 4.39 | 3.55 | 0.15 |
| `aea7444` UI redesign | 43.0 | 15.4 | **5.64** | 4.65 | **0.50** |
| `8d7bb73` keyboard and a11y | 41.6 | 14.4 | 5.15 | 4.32 | 0.46 |
| `069e008` 1.1.0 | 40.3 | 14.5 | 5.27 | 4.42 | 0.46 |
| `c5fd770` this round's fixes | 39.2 | 14.2 | 5.03 | 4.17 | 0.45 |

**Live mode: the lint pass.** The step is `f33efec` (+6 ms/s). The panel lints the newest frame once per second (`LIVE_LINT_MS`), and each lint also fetches the previous frame for L007 with a `GET_FRAME`; while following live the previous-frame cache does not hit, because the newest frame is about 25 ids further on at every update (read from the code at ~100 fps and 4 Hz updates, not measured). Not cheap to remove: Findings is the default tab, so gating lint on the tab changes nothing in the default state, and running it on idle moves the same work rather than removing it. Not changed.

**Scrub step: the redesign, spread thin.** The step is `aea7444` (+1.25 ms). A `devtools.timeline` trace of 150 steps, panel main thread, ms per step, `7b837b2` → HEAD: whole task 3.66 → 4.94, `FunctionCall` (React) 1.08 → 1.44, `FireAnimationFrame` 0.76 → 1.08, `Paint` 1.03 → 1.34, `Layout` 0.42 → 0.56, `UpdateLayoutTree` 0.14 → 0.38, `Commit` 0.17 → 0.32. HEAD runs 3 style recalcs per step instead of 2 (13.9 elements instead of 7.9), none of them forced by script; both versions repaint the whole document twice per step. No single cause: the larger DOM and stylesheet cost a little in every phase. Tried: `contain: content` on the panes, timeline, header and footer cut `Paint` from 1.35 to 0.85 ms per step but left the whole task the same (4.90 → 4.87 ms); `contain: strict` broke the layout. Not changed.

Both gaps stay open, now with these reasons, in docs/LEDGER.md.

## 1.1.0 final

`npm run bench`, 3 × 30 s medians, next to the "After" table at the top (`7b837b2`). The machine was not the same from run to run on this day: in some runs the page without the extension took 3.7 ms per frame, as in the "After" table, in others 5.7–7.8 ms. Runs in the slow state don't compare with the table, only with runs in the same state (each commit message has its A/B).

| | `c5fd770` | `085eef3` (S5) | `08900f7` (1.1.0, idle machine) | "After" (`7b837b2`) |
|---|---:|---:|---:|---:|
| Machine (page without extension) | 4.23 ms | 3.76 ms | **3.76 ms** | 3.73 ms |
| Page frame time with extension | 4.58 ms | 4.11 ms | 4.10 ms | 4.07 ms |
| Frame time p95 with extension | 9.7 ms | 8.7 ms | 8.7 ms | 8.6 ms |
| Worker CPU per page frame | 1.62 ms | 1.52 ms | 1.69 ms | 1.55 ms |
| Worker heap after 30 s | 32.4 MB | 32.7 MB | 32.5 MB | 32.6 MB |
| Command-list rows in the DOM | 35 | 35 | 35 | 36 |
| Panel main thread, live | 46 ms/s | 43 ms/s | 42 ms/s | 33 ms/s |
| Panel main thread, pinned | 7 ms/s | 7 ms/s | 7 ms/s | 6 ms/s |
| Frame switch avg | 23.9 ms | 23.4 ms | 23.63 ms | 21.1 ms |
| Scrub step avg | 5.53 ms | 5.31 ms | 5.17 ms | 3.7 ms |
| Bench page fps, panel live | 100.2 | 100.8 | 113 | 111.4 |

**`08900f7` was measured on an idle machine.** Conditions: before the run, total CPU load 1 % and no process above 10 % of a core (a browser that had used 87 % of a core was closed first); on AC power (Windows reported it online after the run), `npm run bench` as in `CLAUDE.md`, 3 × 30 s medians, nothing else started until it finished (about 6 min). The page without the extension measured 3.76 ms, as in the "After" table, so this column compares with it. The same HEAD had been measured on a busy machine earlier (page without extension 7.15 ms, with 8.40 ms, live 98 ms/s, scrub step 11.09 ms); that run was replaced by this one. The commits after `085eef3` were each compared with their parent in the same machine state (commit messages): none moved a number outside the run-to-run spread, and `0fc3ee1` lowered worker CPU.

Against the "After" table, on this idle run: page frame time +0.8 % over the table (4.10 vs 4.07 ms), +9 % over the page without the extension (4.10 vs 3.76 ms); p95 8.7 vs 8.6 ms; worker CPU per page frame **+9 %** (1.69 vs 1.55 ms, inside the 10 % band; the three runs gave 1.69, 1.70 and 1.51); frame switch **+12 %** (23.63 vs 21.1 ms, over the band; 23.0–23.9 ms in every run since the UI redesign); and the two panel gaps already explained above: live mode **+27 %** (42 vs 33 ms/s) and scrub step **+40 %** (5.17 vs 3.7 ms). None of these is new; they are the rows recorded in "The live-mode and scrub-step gaps, measured" and not fixed.
