# Final audit, 1.1.0

Date: 2026-10-18. Branch `v1.1` at `069e008` (36 commits over `main`). The ledger was treated as a claim: each `[x]` was checked against the code and, where a probe could reproduce the original bug, in a running build. Nothing was merged, tagged or pushed.

**How.** Fresh `git clone --branch v1.1` into a scratch directory, `npm ci` (Node 22.22.2, npm 12.0.2), then every command below in that clone. Probes are an extra Playwright spec run against the clone's build; they are not in the repo (each one is described next to its finding, so it can be rewritten in a few lines). Real-page checks drive the real panel with `chrome.devtools` stubbed, like `e2e/harness.ts`.

## Verdict

1.1.0 mostly holds: the suite is green from a clean clone, `npm audit` is clean, the trailer and author checks pass, and 44 of the 45 `[x]` items hold. **One item marked fixed is only partly fixed (S2).** Two findings are new to the ledger: a bug, and a replay limit that blanks a real app's canvas. One open item, which the ledger recorded as "found by reading the code, not tested", now reproduces. The README states one thing that is false. The bench matches the numbers the ledger last recorded. The live-mode and scrub-step gaps against PERF.md's first table are still there, and their cause is still unrecorded. On three real pages the panel showed no error.

## What does not hold, ranked

1. **S2 is only partly fixed: replay still depends on what was replayed before.** `resetContext` (`src/panel/replayEngine.ts:152`) pops saves, then resets the transform, the pixels and 20 properties. It never resets the **clip region** or the **current path**, so either one survives a full replay.
   - *Clip probe:* frame A fills red, then clips at top level to 10×10; frame B fills green. Opened live, frame B is green at (100,50). Press Home (A), then End (B): frame B is now **red** at (100,50). The leftover clip also clips the reset's own `clearRect`, so A's pixels stay.
   - *Path probe:* one frame does `rect(0,0,50,50); fill(); beginPath(); rect(100,50,50,50)`. Clicking command 1 (the `fill`) shows (120,70) **filled**, but the page never filled that rect.
   - The S2 fix from the original audit (restore first, then set the defaults) is in place, and its exact case (a stray `save()`) is gone. But the claim that a replay starts from "the same as a freshly-created canvas" (comment at line 9) is false.
   - **Fix:** replace the body with `ctx.reset()` (Chrome 99+; the manifest requires 114). Tried in the scratch clone: both probes pass, it deletes 34 lines, and B4 still passes. Three tests in `replayEngine.test.ts` use a fake context that counts `resetTransform` calls to detect a reset, so they need another marker. Not applied: it changes the replay engine, which needs a bench run, and it is not a trivial fix.
2. **New: after a worker restart, a navigation keeps the old page's canvases.** The content script sends `PAGE_NAVIGATED` only while its relay port is open (`src/content/index.ts:99`). After the worker is stopped the port is closed, so the worker never hears about the navigation. The restarted worker restores the old page's `CanvasMeta` from `storage.session` and appends the new page's.
   - *Probe:* draw on `test.html` (200×100), stop the worker (CDP `ServiceWorker.stopAllWorkers`, as in the existing restart test), navigate the tab to a 400×300 page and draw 2 commands.
   - Result: `LIST_CANVASES` returns `[[0,200,100],[0,400,300]]`, two entries with id 0. The panel replays the new page's frame in a **200×100** bitmap, so it is cut off. Walking the canvas list counts the 2 commands **twice** (4). The fresh page shows "Capture was interrupted".
   - This happens on its own when a page stops drawing for 30 s, Chrome idles the worker out, and the user then follows a link.
   - Possible fix: send `PAGE_NAVIGATED` through `send()`, which re-dials the port, whenever this page ever posted something; or replace the metadata by `canvasId` instead of appending. Not applied.
3. **Undocumented replay limit, seen on a real page.** `drawImage` from a canvas source (an `HTMLCanvasElement`, also `OffscreenCanvas` or `ImageBitmap` by the same code path) replays as "Cannot restore HTMLCanvasElement" and draws nothing.
   - On excalidraw.com, the canvas that shows the scene (#2) draws only such images, so its replay is **fully empty** (0 painted pixels), with 1 warning.
   - Apps that cache sprites or layers in another canvas hit this. The README and DECISIONS list gradients, patterns, `Path2D` and `ImageData`, but not canvas sources. Document it, or replay the source canvas's own recorded frame when it was captured too.
4. **Open item now reproduced: a tab paused before a worker restart can't be resumed.** *Probe:* pause in the panel, stop the worker. The panel then says `recording`, because the worker has lost `pausedTabs`. Pressing Pause, then Rec, then drawing 4 commands captures **0** of them.
   - The page's inject script is still paused and the relay port is gone, so the `CONTROL` message has nowhere to go. Only a reload recovers.
   - The ledger and README list this as "read from the code, not tested". It is tested now: still open.
5. **README states something false.** Under Design, it says "Both sides reconnect with the same exponential back-off (`src/types/backoff.ts`)". Only the panel uses it. The content script has no reconnect loop and re-dials on its next batch, as the header of `backoff.ts` says.
6. **The bench rule is not fully met.** `CLAUDE.md` asks that a median more than 10 % worse than PERF.md's "After" table be fixed or recorded in PERF.md *with the reason*.
   - Live mode (33 → 42–46 ms/s) and the scrub step (3.7 → 5.1–5.7 ms) are recorded, but as "cause not isolated".
   - The 1.1.0 commit's own numbers (frame switch 23.4 ms, +11 %; page frame 4.38 ms) are only in the ledger, not in PERF.md.
   - This audit's run (below) gives the same picture: live 47 ms/s (+42 %), scrub step 5.58 ms (+51 %) and pinned 7 ms/s (+17 %, at 1 ms/s resolution) against that table. All three are within 3 % of the 1.1.0 commit's own run, so they are stable, not noise; the bench was not re-run a second time.

## Still open (confirmed)

Re-checked, not just copied from the ledger:

- **S4** `fill(path)` with a `Path2D` ignores the path, with no warning. *Probe:* `fill(new Path2D(rect 20×20))` replays as transparent at (10,10), with 0 warnings.
- **S5** A page script can forge a batch. *Probe:* `postMessage({__canvasLint: true, type: 'CANVAS_COMMAND_BATCH', …})` from the page puts a `totallyFake` command into the tab's history. The impact is the page's own tab only, since buffers are per tab (B5).
- **S10** Video and failed images are still re-fetched on every replay: `onerror` still deletes the cache entry (`replayEngine.ts:84`). Read from the code, not probed.
- Every other `[ ]` item in the ledger is unchanged in the code. The history cap is per tab, carried-over state is not replayed, `roundRect`, `letterSpacing` and friends replay as `unknown-command`, gradients replay as `transparent`, the replay size is the size at the first draw, only the viewed frame is linted, and the import limits apply.

## What holds

Each `[x]` item, and what checked it:

| Item | Evidence |
|---|---|
| B1 README, B6 LICENSE | Read: README describes the Canvas 2D debugger, no LMS text; MIT `LICENSE` |
| B2 parser dropped | `render-blocks.ts`, its helpers and the Block List are gone |
| B3, B5, S1 | e2e `capture.e2e.ts` (green from a clean clone) |
| B4 `setLineDash` | Probe: `setLineDash([4,2])` + stroke + a red `fillRect` → red pixel replayed, 0 warnings. Number arrays pass through `serializeOther`; `advance` wraps each command in try/catch |
| S2 | **Partly**: see "What does not hold" 1 |
| S3, O2, O6 | e2e: synchronous draw during parsing, strict CSP + Trusted Types; manifest has `world: MAIN`, `document_start`, no `web_accessible_resources` |
| S6, S7 | Unit tests in `history.test.ts` (O(1) push between 1k and 100k frames; byte and frame caps; ref interning) |
| S8 | Manifest: `permissions: ["storage"]` (used for the restart marker) + `<all_urls>`. The BLOAT row still reads "remove unused `storage`"; `storage` came back on purpose in feb0a48 |
| S9 | e2e `privacy.e2e.ts`; no `googleapis`/`gstatic` anywhere |
| S11 | `npm run dev` from the clean clone (npm runs scripts through cmd.exe here): all three watch builds wrote `dist/background`, `dist/content`, `dist/inject` |
| S12 | `npm audit`: 0 vulnerabilities (also `--omit=dev`) |
| S13 | The four scratch files are absent and ignored |
| S14, S15, O7 | e2e `panel.e2e.ts` |
| O1 | Four real RGBA PNGs, 16/32/48/128 px, 257–1077 bytes |
| O3, O4 | No `isAnalysing`, `onRunAnalysis`, "Ready for Analysis", `errorCount`, `RELAY_COMMAND`, `BUFFER_WRAPPED`, `WORKER_WARNING`, `isWorkerToPanelMessage` in `src/`; worker has no `as any` |
| O5 | `engines` set; `npm ci` on Node 22.22.2 clean |
| O8 | e2e (orphaned script unhooks after `chrome.runtime.reload()`) |
| O9 | Release build: 0 `.map` files in `dist/` |
| BLOAT items | Files and symbols named in the ledger are gone; `stroke` is a single `ctx.stroke()` |
| Worker idle-kill decision, image-load replay, tab arrow keys, tests exist | e2e `capture.e2e.ts` (two restart tests), `recording.e2e.ts`, `a11y.e2e.ts` |

## Suite from a clean clone

| Step | Result |
|---|---|
| `npm ci` | 195 packages, 0 vulnerabilities |
| `npm run type-check` | pass |
| `npm run lint` | pass |
| `npm run build` | pass, 0 source maps |
| `npm test` | 40 unit (5 files) pass; e2e 35 passed, 1 skipped (the screenshot generator, by design) |
| `npm run bench` | Exit 0. Medians of 3 × 30 s below |

Bench (Chromium 156, `demo/bench.html` default load, AC power, the editor and other apps open: about 26 % CPU before starting; medians of 3 × 30 s):

| Metric | This run | PERF.md "After" | Change |
|---|---:|---:|---:|
| Page frame time without extension | 3.90 ms | 3.73 ms | +4.6 % (machine) |
| Page frame time with extension | 4.31 ms | 4.07 ms | +5.9 % |
| Frame time p95 with extension | 9.0 ms | 8.6 ms | +4.7 % |
| Worker CPU per page frame | 1.58 ms | 1.55 ms | +1.9 % |
| Worker heap after 30 s | 32.4 MB | 32.6 MB | −0.6 % |
| Command-list rows in the DOM | 35 | 36 | – |
| Panel main thread, live | 47 ms/s | 33 ms/s | **+42 %** |
| Panel main thread, pinned | 7 ms/s | 6 ms/s | +17 % (1 ms/s steps) |
| Frame switch avg | 23.0 ms | 21.1 ms | +9 % |
| Scrub step avg | 5.58 ms | 3.7 ms | **+51 %** |
| Bench page fps, panel live | 105.4 | 111.4 | −5 % |

The rows over 10 % are the gaps already listed in PERF.md and the ledger since the UI pass (the 1.1.0 commit measured 46 ms/s, 23.4 ms, 5.65 ms). The capture path (page, worker) is within 6 %, and about 5 points of that are the machine.

## npm audit

`npm audit` and `npm audit --omit=dev`: **0 vulnerabilities**. `npm outdated` (information, not a finding): React 19, TypeScript 7, vitest 5 and `@types/node` 26 are not adopted, for the reasons in the ledger's Toolchain follow-ups.

## Commit hygiene

- `git log --format=%B main..v1.1 | grep -iE "co-authored|claude|anthropic|generated with"`: **empty** (exit 1). The commit message of this audit was checked the same way.
- Author and committer of all 36 commits on `main..v1.1` (and all 55 in the repo): `CanvasLint <alfredbateman666@gmail.com>`, which equals the repo-local `user.name`/`user.email`. (The global git config has another name; the local one overrides it, as intended.)
- The local `commit-msg` hook is present and rejects those words.

## Real pages (Playwright, extension loaded, real panel)

The built `dist/` was loaded into Playwright's bundled Chromium 156 (new headless, 1280×800). On each page the script waited, interacted a little, opened the real panel for that tab, and walked every canvas in the picker: oldest frame, live edge, the first command, 5 steps forward, the last command, then the Findings and State tabs. It collected `pageerror` and console errors from the page and the panel. Service-worker console events were also listened for; none arrived, and this Playwright may not deliver them.

| Page | Why | Captured | Panel errors | Page console errors |
|---|---|---|---|---|
| excalidraw.com, a rectangle drawn | Several canvases | 13 canvases (3 at 1280×800 plus 10 small ones Excalidraw creates and draws once); 4–11 frames on the big ones | **none** | none (only CanvasLint's own `console.debug` line) |
| particles.js.org | Animation-heavy | 1 `OffscreenCanvas` 558×566, 130 frames live, 178 after the walk; replay paints the particles | **none** | "Hydration completed but contains mismatches", a 404: **the site's own**, the same two appear without the extension |
| chartjs.org bar sample | Draws at page load | 1 canvas 800×400, the load animation as 60 frames, 722 commands in the last one; replay shows the bars | **none** | none (only the `console.debug` line) |

- **Replay warnings seen:** on Excalidraw, `Unknown command method: roundRect` (open item) and `Cannot restore HTMLCanvasElement` (new, "What does not hold" 3). Chart.js and particles replayed without warnings, and Findings showed no issues on all three pages.
- **Script artifact, not a product bug:** the first run re-selected the already selected canvas with Playwright's `selectOption`. That fires `change` even for the current option; a native `<select>` does not. `selectCanvas` then cleared the frame state, and `useFrames` (deps on `canvasId`) never refetched, so the panel said "No frames recorded" until the page drew again. A user can't trigger this with the mouse or keyboard, so it is only noted: a `if (canvasId === s.canvasId) return` guard would make it robust.
- **Also an artifact:** a Chrome warning in the panel console, "Multiple readback operations using getImageData …", came from the audit script's own pixel count on the replay canvas. The run without the pixel count had none.
- **Not covered:** bfcache. A probe tried Back after a navigation, but headless Chromium did not restore the page from bfcache (`pageshow.persisted` was false), so a page restored from bfcache is untested. By reading the code it would lose its canvas list: the worker forgets the canvases on `PAGE_NAVIGATED`, and the restored inject script never re-sends `CANVAS_META`.

## Over-engineering (ponytail-audit, not applied)

Ranked by the size of the cut:

1. `native:` 30-line `resetContext` (20 property writes, a 64× `restore` loop) → `ctx.reset()`. It also fixes "What does not hold" 1. [`src/panel/replayEngine.ts`] (−34)
2. `yagni:` `src/types/backoff.ts` has an interface plus a factory for one caller (the panel). The "shared" back-off has no second user. Inline a delay variable in `useWorkerPort.ts`. [`src/types/backoff.ts`] (about −35)
3. `delete:` two parallel warning-kind types: `ReplayWarningKind` in `replayEngine.ts` and `ReplayWarning.kind` in `app-state.ts`. `ReplayCanvas` maps between them (`unknown-command` → `unresolved-ref`). `state-stack-drift` and `buffer-full` are never produced, but two `filter(w => w.kind !== 'buffer-full')` calls remain. Store `ReplayIssue` as is. [`src/types/app-state.ts`, `ReplayCanvas.tsx:38,109`, `PanelApp.tsx:115`] (about −15)
4. `delete:` `RecordingStatus` `'error'`: the worker only ever sends `recording` or `paused`. That makes the "Recording failed" empty state and the `error` pill dead code. [`app-state.ts`, `ReplayCanvas.tsx:31`, `PanelHeader.tsx:37`] (−4)
5. `yagni:` every request (`LIST_CANVASES`, `LIST_FRAMES`, `GET_FRAME`, `GET_RECORDING`) carries a `tabId`, although the port is already subscribed to one tab. `answer()` could use `panels.get(port)`. This also stops one panel from reading another tab's history. [`messages.ts`, `background/index.ts:123`] (about −8)
6. `delete:` unused payloads. `PAGE_NAVIGATED` sends `{ tabId: 0, newUrl }` and `HARD_RESET` sends `{ tabId }`, but the worker reads neither. [`messages.ts`, `content/index.ts:103`, `PanelApp.tsx:139`] (−4)
7. `shrink:` five sub-unions in `canvas-commands.ts` (`PathCommand`, `PaintCommand`, `SetterCommand`, `StateCommand`, `TransformCommand_`) exist only to build `CanvasCommand`. Make it one union. (about −20)
8. `delete:` `console.debug('[CanvasLint:Inject] …')` runs on every page of every site. [`src/inject/index.ts`] (−1)

net: about −120 lines, −0 deps possible. (The dependencies are already minimal: React, ReactDOM and Zustand at runtime.)

Stale comments found on the way. They are not over-engineering, but they are wrong:

- `canvas-commands.ts` `SerializedRef`: says the engine looks live objects up in a WeakMap during replay. No such lookup exists.
- `replayEngine.ts` header: says a cache miss draws "a placeholder rectangle". The draw is skipped. It also says `Path2D` refs "skip the draw call and emit a ReplayWarning", which is S4.
- `content/index.ts` header: "≤60/s", but eager flushes and displays above 60 Hz send more.

## Fixed in this commit (trivial only)

- `docs/LEDGER.md`: the BLOAT `stroke` row cited a commit subject instead of its hash; now `069e008`. S2 is annotated as partly fixed, the new findings are added as open items, the restart-pause item now says it was reproduced, and there is a log entry for this audit.
- `CLAUDE.md`: "vitest (unit, none yet)" → "vitest (unit)". There are 40 unit tests.

## What is left, in order

1. Replace `resetContext` with `ctx.reset()`, update the three unit tests, run the bench (fixes 1; −34 lines).
2. Make `PAGE_NAVIGATED` survive a worker restart, or key canvas metadata by `canvasId` (fixes 2). Add the probe above as an e2e test.
3. Persist `pausedTabs` with the restart marker, or have the content script re-dial and re-sync on `CONTROL` (fixes 4). Add the probe as an e2e test.
4. Correct the README's back-off sentence, move the "paused tab after restart" limitation from "not tested" to tested, and add the canvas-source `drawImage` limit to Known limitations.
5. S4: at least emit an `unresolved-ref` warning for a `Path2D` argument in `fill`/`stroke`/`clip`. S5: validate the method names and argument types in the worker, and limit `ref.data` to `http(s):` and `data:image/`. S10: cache image load failures.
6. Profile the panel's live-mode and scrub-step gaps, or record a reason in PERF.md, as `CLAUDE.md` asks.
7. The ponytail list above.

## Follow-up

Date: 2026-10-18, on branch `v1.1` after `f3922b7`. Every finding above, with the commit that fixed it or its status. Each fix has a test written first and seen failing against the previous code, unless noted. Nothing was merged, tagged or pushed. The audit's probes (`probes.e2e.ts`, `manual.mjs` in the audit's scratch clone) were still there; they are now permanent tests in `e2e/` (listed at the end) and `e2e/manual.mjs`.

### What did not hold

| # | Finding | Status |
|---|---|---|
| 1 | S2 only partly fixed: clip region and current path survive a replay | **Fixed** – 14dfb50 (`ctx.reset()`; the hand-written reset is gone; unit tests count `reset()` on the fake context; e2e: clip from frame A visited, then B, then A again; path probe) |
| 2 | After a worker restart, a navigation keeps the old page's canvases | **Fixed** – 2355d55 (per-page-load id on every relay port; canvases kept per tab, page load and canvas id; e2e as the probe, plus the replay size and the notice) |
| 3 | `drawImage` from a canvas source replays nothing, undocumented | **Documented, not replayed** (scope decision) – c5fd770 (own warning "drawImage from a canvas is not replayed", unit + e2e; README Known limitations). Seen on excalidraw.com with `e2e/manual.mjs` after the change. Ledger: open |
| 4 | A tab paused before a worker restart can't be resumed | **Fixed** – 0c92a18 (cause measured first: the restarted worker said `recording`, the page stayed paused, 0 relay connects. The page now reports its capture state on every port and the worker adopts it; a panel subscribing to a tab without a port asks the page to dial in) |
| 5 | README: "both sides use the same back-off" | **Fixed** – c09e361 (sentence corrected; the helper was later inlined into the panel, e46d356) |
| 6 | Bench gaps (live +42 %, scrub step +51 %) recorded without a reason | **Reason measured, not fixed** – 71d53ca (docs/PERF.md: `7b837b2` re-measured in a worktree gives the table's numbers today; per-commit probe: live +6 ms/s from the lint commit `f33efec`, scrub step +1.25 ms from the redesign `aea7444`, spread over rendering phases; no cheap fix). Ledger: open |

### Still open in the audit, now

| Item | Status |
|---|---|
| S4 `fill/stroke/clip(Path2D)` | **Fixed** – 59a8b68 (Path2D constructor and methods intercepted, real Path2D rebuilt in replay; e2e pixel-identical, 0 differing bytes) |
| S5 forged page messages | **Fixed** – 085eef3, 7b0457a (every batch and `CANVAS_META` checked in the worker, dropped and counted; per-chunk method lists; image refs only from `http:`, `https:`, `data:image/`; requests answered for the port's own tab). What is left (public sentinel, well-formed fake commands, the count not shown in the panel) is a ledger open item |
| S10 video and failed images re-fetched | **Open**, unchanged |
| The other `[ ]` items (per-tab cap, carried-over state, unknown methods, gradients, replay size, lint scope, import limits) | **Open**, unchanged |

### Over-engineering list

| # | Cut | Status |
|---|---|---|
| 1 | `resetContext` → `ctx.reset()` | Done – 14dfb50 |
| 2 | `backoff.ts` interface and factory for one caller | Done – e46d356 |
| 3 | Two replay-warning types | Done – af94363 |
| 4 | `RecordingStatus` `'error'` | Done – 3efec85 |
| 5 | `tabId` in every request | Done – 7b0457a (it was also a hole: a port could read another tab's history; e2e) |
| 6 | Unused `PAGE_NAVIGATED`/`HARD_RESET` payloads | Done – e4c7b47 |
| 7 | Five sub-unions in `canvas-commands.ts` | Done – dd94a5a (there were six) |
| 8 | `console.debug` on every page | Done – 78d9c49 |

None skipped. Stale comments: `SerializedRef`'s WeakMap lookup and the replay header's placeholder rectangle and `Path2D` lines – 59a8b68; the content script's "≤60/s" – the bookkeeping commit.

### Found during the follow-up

- **Pages outside a secure context threw from their own canvas calls** – 1ea9324. Ref ids came from `crypto.randomUUID()`, which only exists in a secure context; on a plain-http page `fillStyle = gradient`, `drawImage(img)` or `fill(path)` threw `TypeError: crypto.randomUUID is not a function` into the page. Fixed with a per-page prefix and counter, and `record()` can no longer throw into the page. e2e on a routed `http://canvaslint.test/`.
- **One method list per tab** – 085eef3. Every batch replaced it, so a forged batch relabeled every stored frame (this is why the audit's S5 probe saw `totallyFake`).
- **S5's first version cost +72 % worker CPU** (1.59 → 2.73 ms per page frame): a second walk over every batch. The check now also does the split by canvas, one walk, and avoids `%` on headers that arrive as heap doubles; worker 1.52 ms per frame (085eef3). Its per-chunk copy then made the push-cost unit test fail under load (ratio 2.5–3.3 against the limit 3); fixed in 0fc3ee1 (ratio 1.4–2.2).
- **Back/forward cache**: the audit could not test it because Playwright starts Chromium with `--disable-back-forward-cache`. With that flag dropped (harness option `bfcache`) the page is restored from the cache, and the bug is real: the restored page keeps a relay port that delivers nothing, so it captures nothing more (0 frames, 0 canvases after two batches). Not fixed (outside this round); pinned with `test.fail` "bfcache restore (ledger)". Ledger: open.
- **Script artifact noted in the audit** (re-selecting the selected canvas clears the frame state): not changed; a user can't trigger it.

### Real pages again (`node e2e/manual.mjs`, after 78d9c49)

| Page | Panel errors | Page errors | Replay warnings |
|---|---|---|---|
| excalidraw.com | none | none | "drawImage from a canvas is not replayed", `Unknown command method: roundRect` |
| particles.js.org | none | none | none (2 canvases listed this time, the audit saw 1; one had no painted pixels; not investigated) |
| chartjs.org bar sample | none | none | none |

### The audit's probes as permanent tests

| Probe | Test |
|---|---|
| B4 `setLineDash` | `panel.e2e.ts` "B4: setLineDash replays without aborting the rest of the frame" |
| S2 clip | `panel.e2e.ts` "S2: a clip set in one frame does not leak into the replay of another" |
| S2 path | `panel.e2e.ts` "S2: stepping back replays from a context without the current path" |
| Restart + navigation | `capture.e2e.ts` "worker restart, then navigation: …" |
| bfcache | `capture.e2e.ts` "bfcache restore (ledger): …" (`test.fail`) |
| Paused tab after a restart | `capture.e2e.ts` "worker restart while paused: …" |
| S5 forged batch | `capture.e2e.ts` "S5: forged page messages are dropped and counted; …" |
| S4 `fill(Path2D)` | `panel.e2e.ts` "S4: a stroked, filled and clipped Path2D replays pixel-identically" |
| Real pages (`manual.mjs`) | `e2e/manual.mjs` (needs the network, not in `npm test`) |

### Suite from a clean `npm ci` (after 78d9c49, with the bookkeeping changes)

| Step | Result |
|---|---|
| `npm ci` | 195 packages, 0 vulnerabilities |
| `npm run type-check`, `npm run lint`, `npm run build` | pass; 0 source maps in `dist/` |
| `npm test` | 48 unit (6 files) pass; e2e 47 passed (46 tests, plus the pinned bfcache test failing as expected), 1 skipped (the screenshot generator) |
| `npm run test:e2e` | the same 47 passed, 1 skipped |
| `npm audit` | 0 vulnerabilities |
