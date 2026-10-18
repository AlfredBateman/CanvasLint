# v1.1 Ledger

Status of every item in `docs/AUDIT.md` and `docs/BLOAT.md`, checked against the code on branch `v1.1` (base `7f8252d`), not against the documents. `[x]` = already fixed (commit hash), `[ ]` = open.

## AUDIT.md – Blockers

- [x] B1 README describes a different product – 8860e33
- [x] B2 Render Block parser missing – feb0a48 (dropped, not built: the parser design, `render-blocks.ts`, Block List and State Inspector are deleted; per-canvas frames replace them)
- [x] B3 Panel never learns of new commands after connect – 10e9379 (throttled ~250 ms `WORKER_COUNT` to the tab's panels; e2e test flipped from `test.fail` to passing)
- [x] B4 `setLineDash` replay crash / no per-command try/catch – fb2c0c6
- [x] B5 One global buffer for all tabs; any tab's `PAGE_NAVIGATED` wipes it – 10e9379 (buffers keyed by `sender.tab.id`, panels subscribe to one tab; e2e test flipped, also checks the other tab's panel count)
- [x] B6 No LICENSE – 42208a4

## AUDIT.md – Should fix

- [x] S1 Pause/Resume/Reset never reach the page – 10e9379 (`CONTROL` over the tab's relay port; reset → reset; e2e: page posts 0 batches while paused, capture continues after reset)
- [x] S2 `resetContext` restores previous state after reset – 20f449d
- [x] S3 Anything drawn before injection is not captured – 80d7bce (`"world": "MAIN"` + `document_start` manifest content script; e2e: synchronous draw during parsing captured, 0 before)
- [ ] S4 `fill/stroke/clip(path)` with `Path2D` replays wrong geometry, no warning
- [ ] S5 postMessage trust boundary (public sentinel, no schema validation, unrestricted `ref.data` fetch in panel)
- [x] S6 Ring buffer copies all slots on every push (`items.slice()` in `pushToBuffer`) – feb0a48 (ring buffer deleted; `History.push` O(1) amortised; unit test: 0.56–0.66 µs/push at 1k frames vs 0.84–0.96 µs at 100k, fails above 3×; a per-push copy measured 321×)
- [x] S7 Memory ceiling not guaranteed (`drawImage` stores full `src` per call, no byte cap) – feb0a48 (per tab: 10,000 frames and ~32 MiB estimated, whole oldest frames evicted; refs interned per refId; estimate within 3–8 % of measured V8 heap in Node. The cap is per tab, not global; the "<150 MB" claim is not made anywhere)
- [x] S8 Unused `storage`/`scripting`/`activeTab` permissions – 6726cfe (`<all_urls>` host permission is still there by design)
- [ ] S9 Google Fonts loaded by `panel/index.html` and `popup/index.html`
- [ ] S10 Video sources and failed images re-fetched on every replay (`resolveRef` treats video as image; `onerror` deletes cache entry)
- [x] S11 `npm run dev` broken on Windows – 33069a7 (`scripts/dev.mjs`; verified: all three outputs appear, rebuild keeps the others)
- [x] S12 Dev-dependency vulnerabilities – 33069a7 (`npm audit`: 0 vulnerabilities, was 23; plain upgrade, no `--force`)
- [x] S13 Stale scratch files in repo root – c502276
- [x] S14 Replay fidelity gaps – d6240dc (canvasId filter and resize re-run since feb0a48; now the replay bitmap is the source canvas's bitmap size from `CANVAS_META`, CSS-fitted, and no DPR scale is applied, so `resetTransform()` has nothing to wipe. e2e: two canvases + header picker switch replay size and pixels; pixels and bitmap unchanged across three viewport/DPR overrides. Both fail against the previous `src/`. Carried-over state and unknown new methods moved to Extra open items)
- [x] S15 Replay warnings / stale cache – d6240dc (warnings replaced per replay since feb0a48, now tested: count follows Home/End scrubbing ×3 and the command stepper. Stale data: no panel cache is left; the one stale case was live mode's newest frame growing after an eager flush, now refetched on every update. e2e shows 600 commands, 500 against the previous `src/`)

## AUDIT.md – Optional

- [x] O1 Mislabeled 421 KB JPEG icons replaced with real PNGs – 5e50630 (C2PA metadata gone with the files; sizes now 257–1077 bytes)
- [x] O2 Extension fingerprinting – 80d7bce (`web_accessible_resources` removed; strict-CSP e2e passes before and after, so it is a regression guard only)
- [x] O3 Template leftovers – bcd4660 (popup text), d6240dc (`errorCount` and the `err` stat removed; `isAnalysing`/`onRunAnalysis` renamed `recording`/`onToggleRecording`, the Rec/Pause button stays: it is S1's control)
- [x] O4 Dead protocol code – 10e9379 (also removed `WORKER_BLOCKS_DELTA`, `REQUEST_SNAPSHOT`, `isPanelToWorkerMessage`, `PortMessage`)
- [x] O5 `"engines"` – 33069a7 (`^20.19.0 || >=22.12.0`, not `>=18`: Vite 8 and ESLint 10 require it; README updated; `npm ci` verified)
- [x] O6 Interception coverage – 8860e33 (documented), 80d7bce (enumerates both 2D prototypes, read-only denylist, `getContext('2d')` attributes, `CANVAS_META`; list in `docs/DECISIONS.md`)
- [x] O7 Timeline slider stutter – d6240dc (cause: the controlled range input snapped back to the store value between input events while the 50 ms debounce was pending. Now the dragged value shows at once and commits once per animation frame; the slider is only disabled with no frames. e2e: 3 input events in one task leave the thumb at the last value (`"2"` against the previous `src/`). A real mouse drag was not measured)
- [x] O8 Orphaned content scripts retry `connect` forever – 10e9379 (no retry loop; orphaned script removes its listener; e2e via CDP after `chrome.runtime.reload()`. Relay port now opens on the first batch, verified by a worker `onConnect` spy)
- [x] O9 Source maps ship in `dist/` – 33069a7 (maps only with `--mode development`; release `dist/` has 0 `.map` files)

## BLOAT.md

- [x] Delete dead reducer/state model in `src/types/app-state.ts` – 698d25b (file now exports only `RecordingStatus`, `ConnectionStatus`, `ReplayWarning`)
- [x] Remove unused `storage`/`scripting` permissions – 6726cfe (same as S8)
- [x] Remove empty `src/assets/` and `src/devtools/` – 33811b3
- [x] Add `REQUEST_COMMAND_SLICE` to `PanelToWorkerMessage` union and drop the two `as any` casts in `src/background/index.ts` – 10e9379
- [x] Replace 250 ms `portRef` polling in `useReplayEngine.ts` with an `onMessage` hook from `useWorkerPort` – feb0a48 (`useReplayEngine.ts` deleted; replies resolve through `request()` in `useWorkerPort`)
- [x] Extract shared reconnect back-off – 33811b3 (`src/types/backoff.ts`)
- [x] Delete duplicate demo fixture – 1eb9a10 (`demo/demo.html` kept)
- [ ] Collapse dead `if/else` in `replayEngine.ts` `case 'stroke'`
- [x] Drop hard-coded `errorCount={0}` prop from `PanelHeader` – d6240dc
- [ ] Replace static `PopupApp.tsx` React mount with plain HTML
- [x] Delete unused `selectBufferHasWrapped` and `selectInspectedTabId` in `usePanelStore.ts` – feb0a48 (store rewritten; only `selectActions` is left)
- [x] Size audit: icon bloat (85% of repo) – 5e50630; scratch-file ignore rules – c502276
- [x] Dependency audit: no unused dependency (`@types/chrome` flagged by depcheck is a false positive); nothing to do
- Cross-references (tracked above): O1 → done, O4 → done, S12 → open, S13 → done, B2 dead helpers (`createInitialParserState`, `pathBlockLabel`, `immediatePaintLabel`, `PATH_OPENER_METHODS`/`PATH_TERMINATOR_METHODS`/`DIRECT_PAINT_METHODS`) → deleted in feb0a48

## Extra open items

- [x] Service-worker idle kill loses the command buffer (all state lives in worker globals; Chrome terminates the idle worker) – feb0a48 (decided, not avoided: history stays in worker memory, open panels ping every 20 s, and a restarted worker reports the tab as interrupted via `chrome.storage.session`; record and downside in `docs/DECISIONS.md`. e2e: the worker is stopped with CDP `ServiceWorker.stopAllWorkers`, once before DevTools opens and once with the panel open. Under Playwright the worker never idles out (45 s probe), so the 30 s timer is documented, not measured)
- [ ] After a worker restart a paused tab cannot be resumed: pause state and the relay port are lost, and the paused page sends no batch that would re-dial (found by reading the code, not tested)
- [ ] The history cap is per tab: N drawing tabs can hold N × 32 MiB
- [ ] A frame replays from a cleared, default context: state and pixels from earlier frames are not carried over (was under S14)
- [ ] New methods/setters (`roundRect`, …) replay as `unknown-command` (was under S14). `set:direction` and `set:filter` replay since 709a5dd
- [ ] State Inspector shows what replay produced: a gradient/pattern `fillStyle` replays as `transparent`, so the inspector shows transparent too (docs/DECISIONS.md "State Inspector")
- [ ] Replay size is the source canvas's size at its first recorded command; a later resize of the source canvas is not seen (`ponytail:` in `ReplayCanvas.tsx`)
- [ ] With the panel open in live mode the bench page drops from ~245 to 111 fps while the panel itself uses 33 ms/s of main thread; the cause is not isolated (second page in the same headless browser) (docs/PERF.md)
- [x] Incremental replay: an image still loading when its `drawImage` ran stays skipped until the next full replay – 1c0d906 (the engine announces a finished load, `ReplayCanvas` starts a fresh replayer, at most one per animation frame; e2e with `img.src` delayed 300 ms: fails 2/2 against the previous `src/`, passes 3/3 repeats)
- [ ] Recording import: one imported recording at a time, one canvas per file; gradient/pattern/`Path2D`/`ImageData` refs replay as warnings; remote image URLs in a file are dropped, so only inline images replay from a file; a recording whose JSON exceeds Chrome's 64 MiB port-message limit may never arrive from the worker (not tested) (docs/RECORDING_FORMAT.md)
- [ ] Lint covers only the selected frame; no whole-history scan, so timeline marks show viewed frames only (docs/DECISIONS.md "Lint engine")
- [ ] Bench covers one numeric-heavy load only; `fillText`/gradient/image-heavy pages are not measured
- [x] No automated tests – 06acaf9 (vitest + Playwright e2e; no unit tests yet). 10e9379: 6 e2e tests, none pinned. feb0a48: 9 unit tests (`src/background/history.test.ts`), 11 e2e
- [x] Dev script broken on Windows – 33069a7 (same as S11)

## Log

- v1.1 setup: branch `v1.1`, `CLAUDE.md`, this ledger, local `commit-msg` hook. No source changes.
- e2e safety net (06acaf9): `npm test`; B3 and B5 failures verified for the right reason (panel count stays 0; worker count 1 instead of 11 after another tab navigates). Capture-after-idle passes. No product code changed.
- Per-tab capture (10e9379): B3, B5, S1, O4, O8 and the slice-request BLOAT item. Design changes vs. the prompt (in the commit body): panels tracked as `Map<Port, tabId>` so a second subscriber can't evict the panel; pause is per tab, survives navigation, and is re-sent when a tab's relay port connects; `REQUEST_SNAPSHOT` removed; no frame count (no consumer). type-check, lint, build, `npm test` 6/6, `--repeat-each=3` 18/18. All 5 new or flipped tests fail against the previous `src/`. Open: buffers still die with the worker (Extra open items); S15 stale slice cache matters more now that counts update live.
- Toolchain upgrade (33069a7): `"type": "module"`, Vite 8.3, plugin-react 6, TypeScript 6.0.3, ESLint 10 flat config (`eslint.config.js`), typescript-eslint 8.71, vitest 4.1, @types/chrome 0.3. type-check, lint, build, `npm test` (same 1 pass + B3/B5 pinned) and `npm ci` verified. Vite CJS Node API warning gone.

- Injection & coverage (80d7bce): S3, O2, O6. Every method/setter of `CanvasRenderingContext2D` + `OffscreenCanvasRenderingContext2D` wrapped (29 recorded methods, 3 by hand, 13 read-only, 27 setters in Chromium 156). `CANVAS_META` sent at a canvas's first recorded command, not at `getContext` (keeps the relay-port test valid; size read after DPR resize). type-check, lint, build, `npm test` 8/8, `--repeat-each=3` 24/24. Open: new methods/setters (`roundRect`, `set:filter`, …) replay as `unknown-command` (S14); `CANVAS_META` not consumed by the panel yet (S14); batching untouched (P9).

- Frame history (feb0a48): B2 (dropped), S6, S7, the idle-kill item and two BLOAT items. Frame = one canvas between two rAF flushes; the inject script numbers its flushes so the 500-command eager flush stays in its frame (e2e: 600 + 1 commands in one task → frames of 600 and 1 on two canvases). The worker answers `LIST_CANVASES`/`LIST_FRAMES`/`GET_FRAME`; `LIST_FRAMES` returns an id range because ids are consecutive per canvas. Refs are interned here: no "P5" exists in the repo or this ledger, so this follows the S7 fix text. Storage decision: worker memory + 20 s panel ping + `storage.session` marker (also holds `CanvasMeta`, which inject sends once per canvas: without it the restarted worker listed no canvases, caught by the restart e2e). Manifest: Chrome 114, `storage` permission. Panel: frame timeline, command list (click = replay up to that step), canvas picker; State Inspector removed (it only showed parser snapshots). type-check, lint, build, `npm test` 9 unit + 11 e2e, `--repeat-each=3` 33/33. The O(1) test fails against a copying queue (321×). The new e2e tests use the new protocol, so they were not run against the previous `src/`.

- Panel frame model (bcd4660, d6240dc): S14, S15, O3, O7, BLOAT `errorCount`. Already done in feb0a48, so nothing to change: `useReplayEngine` polling, unused store selectors, Block List (the Command List exists), per-canvas replay. Not built: a (canvasId, frameId) frame cache; the panel holds one frame and refetches, and the only stale case was the growing newest frame. Header picker shows id, bitmap size, `2d`/`offscreen 2d` (only 2D is intercepted). Command slider added under the frame slider; picking a command in live mode pins its frame. The replay canvas shrinks to fit and is never enlarged. type-check, lint, build, `npm test` 9 unit + 16 e2e, new tests `--repeat-each=3` 15/15; all 5 new tests fail against the previous `src/`.

- Performance (8432f30, 9a57342, efde5f9, f13f4b0, 7b837b2, 98d82e9): `demo/bench.html` + `npm run bench` (Playwright Chromium 156, uncapped frame rate, CDP for main-thread time, worker CPU profile and heaps); baseline written to `docs/PERF.md` before any change. Load 7,034 commands/frame, 3 × 30 s medians, with extension: frame time 13.16 → 4.07 ms (3.73 without: +9 %, p95 +19 %), worker CPU 11.8 → 1.55 ms per page frame, command list rows 7,034 → 36, frame switch 189 → 21 ms, scrub step 49.7 → 3.7 ms, panel live 845 → 33 ms/s. Worker heap 20.5 → 32.6 MB: the history now fills its 32 MiB cap (probe: 35 → 135 frames retained, 621 → 251 KB per frame). Measured and dropped: `arguments` vs rest, a fixed-parameter wrapper, a transferred `Float64Array`, panel-side decoding, `React.memo` on the panes (numbers in PERF.md). The content → worker port serializes JSON (probe), so no typed arrays past the content script. `npm run bench` is a manual step in the working rules. type-check, lint, build, `npm test` 14 unit + 17 e2e before each commit; the new 10,000-row e2e test fails against the previous list (10,000 rows); edited eager-flush tests `--repeat-each=3`.

- Lint engine (369045e, f33efec): `src/lint/` with L001–L007 (exactly those), each a pure `check(frame, canvasMeta, prevFrame?)` with its threshold constant at the top of its file, an MDN link and one unit test with a positive and a negative fixture (8 unit tests incl. the engine list). Panel: `useFindings` lints the loaded frame (never worker or page), Findings tab beside Commands, header count, findings grouped error/warning/info, click selects the first command (canvas-level findings, L001, have none and are not clickable), timeline marks, empty state "No issues found in this frame" plus rules run / not run. Severities are my choice: L003 error; L001, L004, L005 warning; L002, L006, L007 info. All thresholds are starting points, not measured. Honest limits (docs/DECISIONS.md "Lint engine"): only selected frames are linted, so timeline marks cover frames selected or followed live, not the history; rules see one frame, so state from earlier frames is unknown; `CANVAS_META` is from the first draw, so L001 ignores later resizes; L007 compares calls, not pixels. Perf: live panel +7 ms/s against lint off (57/58 vs 50/51, same session, 3 × 15 s); unthrottled it was +17 (67/70), so live linting is throttled to 1 s. The 3 × 30 s `npm run bench` run was on a slower machine state (no-extension frame 6.36 ms vs 3.73 ms in PERF.md), so it does not compare with the "After" table. type-check, lint, build, `npm test` 22 unit + 19 e2e (2 new). The new e2e tests were not run against the previous `src/` (new UI).

- State Inspector (709a5dd): the "State" tab replaces the one deleted in feb0a48, now read from the replay context, not parsed. `replayEngine` reads `fillStyle … getTransform()` after the selected command and after the one before it (it stops one short, reads, runs the last, reads), counts the save() depth, and the tab shows changed rows first (`was → now`, color swatches, the six matrix numbers plus translate/scale/rotate) with unchanged rows in a `<details>`. A forward step of one reuses the last read, so nothing replays from zero (unit test: one `resetTransform` across forward steps, a second only after going backward). Unreadable properties show `n/a` (unit test with a throwing getter). `set:direction`/`set:filter` added to replay, otherwise those two rows would always show defaults. The inspector mounts only while its tab is shown: mounted-but-hidden it re-rendered on every step. Unit: diff of two snapshots, readState, decompose, replayer state/depth (28 unit total); e2e: real context values at several commands (20 e2e total). Bench (replay engine changed), 3 × 30 s medians: page frame 4.06 ms (table 4.07), worker CPU 1.53 ms/frame, live panel 38 ms/s, frame switch 21.2 ms, scrub step 4.08 ms. Against the table's 3.7 ms that is +10 %, but the previous commit on this machine now measures 3.93 ms (3 × 15 s), so the change costs about +4 % (0.15 ms per step) and the rest is machine/lint drift. Not measured: the cost of the inspector while its tab is open.

- Recording export/import (1c0d906, dc9e760): Export in the panel header writes the selected canvas as gzip'd JSON (`CompressionStream`, no dependency; `schemaVersion` 1, canvas meta, assets once per ref, frames, commands; file name `canvaslint-canvas<id>-<timestamp>.json.gz`) via a new worker request `GET_RECORDING`. Import opens a file as canvas id `-1` in the picker ("offline · name"), with an OFFLINE banner and "Back to live"; it goes through the same `request`, replay, lint and inspector, live capture is untouched. No "P6 validator" or "asset URL rules" existed in the repo or this ledger, so both are new in `src/types/recording.ts`: per-method argument signatures for every command, refs, canvas size caps, consecutive frame ids, unknown `schemaVersion` named in the error, 64 MiB cap enforced while decompressing, asset URLs kept only as inline `data:image/*` (others dropped and counted in the banner, never fetched). Format in `docs/RECORDING_FORMAT.md`, decisions in `docs/DECISIONS.md`. Found and fixed on the way: an image still loading was skipped by replay for good, which a freshly opened file hits every time. The round-trip test compares `toDataURL()` of the replay canvas before and after import byte for byte; it pins the panel's canvases to CPU raster because without that Chrome's GPU→CPU switch after repeated readbacks changed 316 edge pixels by 1–7 levels (measured). type-check, lint, build, `npm test` 40 unit (12 new) + 23 e2e (3 new). The new e2e tests were not run against the previous `src/` as a whole (new UI); the round-trip test and the cold-cache test were: both fail without the image-load fix. Bench (replay engine and worker changed), 2 of 3 runs visible, the output was cut: page frame 4.03 / 4.11 ms (table 4.07), worker 1.59 / 1.37 ms per frame (1.55), live panel 38 / 41 ms/s (33; the previous commit measured 38), frame switch 21.0 / 21.3 ms (21.1), scrub step 4.18 / 4.07 ms (3.7; previous commit 4.08): no change against the previous commit. Not measured: export time and memory on a full 32 MiB history; import time.

## Toolchain follow-ups

- [ ] TypeScript 7 (`latest` on npm) not adopted: typescript-eslint 8.71 peers `typescript >=4.8.4 <6.1.0` and npm refuses the tree. Revisit when typescript-eslint supports 7.
- [ ] react-hooks v7 compiler rules (`refs`, `immutability`) not enabled; they flag `useWorkerPort.ts:45` (ref read in render) and `:103` (`openPort` used before declaration). Only `rules-of-hooks` + `exhaustive-deps` are on, as before.
- [ ] vitest 5 / `@types/node` 26 / React 19 not adopted (vitest 5 needs Node >=22.12; React 18 kept on request).
