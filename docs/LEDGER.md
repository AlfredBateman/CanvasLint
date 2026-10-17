# v1.1 Ledger

Status of every item in `docs/AUDIT.md` and `docs/BLOAT.md`, checked against the code on branch `v1.1` (base `7f8252d`), not against the documents. `[x]` = already fixed (commit hash), `[ ]` = open.

## AUDIT.md – Blockers

- [x] B1 README describes a different product – 8860e33
- [ ] B2 Render Block parser missing (worker sends `renderBlocks: []`; the `allRenderBlocks`/`pendingDeltaBlocks` stubs and the TODO were removed in 10e9379)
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
- [ ] S6 Ring buffer copies all slots on every push (`items.slice()` in `pushToBuffer`)
- [ ] S7 Memory ceiling not guaranteed (`drawImage` stores full `src` per call, no byte cap)
- [x] S8 Unused `storage`/`scripting`/`activeTab` permissions – 6726cfe (`<all_urls>` host permission is still there by design)
- [ ] S9 Google Fonts loaded by `panel/index.html` and `popup/index.html`
- [ ] S10 Video sources and failed images re-fetched on every replay (`resolveRef` treats video as image; `onerror` deletes cache entry)
- [x] S11 `npm run dev` broken on Windows – 33069a7 (`scripts/dev.mjs`; verified: all three outputs appear, rebuild keeps the others)
- [x] S12 Dev-dependency vulnerabilities – 33069a7 (`npm audit`: 0 vulnerabilities, was 23; plain upgrade, no `--force`)
- [x] S13 Stale scratch files in repo root – c502276
- [ ] S14 Replay fidelity gaps (no `canvasId` filter, panel-sized replay canvas, DPR scale wiped by `resetTransform()`, resize doesn't re-replay)
- [ ] S15 Replay warnings accumulate without bound (`addWarning` appends every replay); slice cache goes stale (`cursor >= commands.length` check only)

## AUDIT.md – Optional

- [x] O1 Mislabeled 421 KB JPEG icons replaced with real PNGs – 5e50630 (C2PA metadata gone with the files; sizes now 257–1077 bytes)
- [x] O2 Extension fingerprinting – 80d7bce (`web_accessible_resources` removed; strict-CSP e2e passes before and after, so it is a regression guard only)
- [ ] O3 Template leftovers (`PanelHeader` `isAnalysing`/`onRunAnalysis`/`errorCount`, popup "Ready for Analysis")
- [x] O4 Dead protocol code – 10e9379 (also removed `WORKER_BLOCKS_DELTA`, `REQUEST_SNAPSHOT`, `isPanelToWorkerMessage`, `PortMessage`)
- [x] O5 `"engines"` – 33069a7 (`^20.19.0 || >=22.12.0`, not `>=18`: Vite 8 and ESLint 10 require it; README updated; `npm ci` verified)
- [x] O6 Interception coverage – 8860e33 (documented), 80d7bce (enumerates both 2D prototypes, read-only denylist, `getContext('2d')` attributes, `CANVAS_META`; list in `docs/DECISIONS.md`)
- [ ] O7 Timeline slider may stutter/drop drag mid-scrub (unverified in the audit, still unverified)
- [x] O8 Orphaned content scripts retry `connect` forever – 10e9379 (no retry loop; orphaned script removes its listener; e2e via CDP after `chrome.runtime.reload()`. Relay port now opens on the first batch, verified by a worker `onConnect` spy)
- [x] O9 Source maps ship in `dist/` – 33069a7 (maps only with `--mode development`; release `dist/` has 0 `.map` files)

## BLOAT.md

- [x] Delete dead reducer/state model in `src/types/app-state.ts` – 698d25b (file now exports only `RecordingStatus`, `ConnectionStatus`, `ReplayWarning`)
- [x] Remove unused `storage`/`scripting` permissions – 6726cfe (same as S8)
- [x] Remove empty `src/assets/` and `src/devtools/` – 33811b3
- [x] Add `REQUEST_COMMAND_SLICE` to `PanelToWorkerMessage` union and drop the two `as any` casts in `src/background/index.ts` – 10e9379
- [ ] Replace 250 ms `portRef` polling in `useReplayEngine.ts` with an `onMessage` hook from `useWorkerPort`
- [x] Extract shared reconnect back-off – 33811b3 (`src/types/backoff.ts`)
- [x] Delete duplicate demo fixture – 1eb9a10 (`demo/demo.html` kept)
- [ ] Collapse dead `if/else` in `replayEngine.ts` `case 'stroke'`
- [ ] Drop hard-coded `errorCount={0}` prop from `PanelHeader`
- [ ] Replace static `PopupApp.tsx` React mount with plain HTML
- [ ] Delete unused `selectBufferHasWrapped` and `selectInspectedTabId` in `usePanelStore.ts`
- [x] Size audit: icon bloat (85% of repo) – 5e50630; scratch-file ignore rules – c502276
- [x] Dependency audit: no unused dependency (`@types/chrome` flagged by depcheck is a false positive); nothing to do
- Cross-references (tracked above): O1 → done, O4 → done, S12 → open, S13 → done, B2 dead helpers (`createInitialParserState`, `pathBlockLabel`, `immediatePaintLabel`, `PATH_OPENER_METHODS`/`PATH_TERMINATOR_METHODS`/`DIRECT_PAINT_METHODS`) → open with B2

## Extra open items

- [ ] Service-worker idle kill loses the command buffer (all state lives in worker globals; Chrome terminates the idle worker)
- [x] No automated tests – 06acaf9 (vitest + Playwright e2e; no unit tests yet). 10e9379: 6 e2e tests, none pinned
- [x] Dev script broken on Windows – 33069a7 (same as S11)

## Log

- v1.1 setup: branch `v1.1`, `CLAUDE.md`, this ledger, local `commit-msg` hook. No source changes.
- e2e safety net (06acaf9): `npm test`; B3 and B5 failures verified for the right reason (panel count stays 0; worker count 1 instead of 11 after another tab navigates). Capture-after-idle passes. No product code changed.
- Per-tab capture (10e9379): B3, B5, S1, O4, O8 and the slice-request BLOAT item. Design changes vs. the prompt (in the commit body): panels tracked as `Map<Port, tabId>` so a second subscriber can't evict the panel; pause is per tab, survives navigation, and is re-sent when a tab's relay port connects; `REQUEST_SNAPSHOT` removed; no frame count (no consumer). type-check, lint, build, `npm test` 6/6, `--repeat-each=3` 18/18. All 5 new or flipped tests fail against the previous `src/`. Open: buffers still die with the worker (Extra open items); S15 stale slice cache matters more now that counts update live.
- Toolchain upgrade (33069a7): `"type": "module"`, Vite 8.3, plugin-react 6, TypeScript 6.0.3, ESLint 10 flat config (`eslint.config.js`), typescript-eslint 8.71, vitest 4.1, @types/chrome 0.3. type-check, lint, build, `npm test` (same 1 pass + B3/B5 pinned) and `npm ci` verified. Vite CJS Node API warning gone.

- Injection & coverage (80d7bce): S3, O2, O6. Every method/setter of `CanvasRenderingContext2D` + `OffscreenCanvasRenderingContext2D` wrapped (29 recorded methods, 3 by hand, 13 read-only, 27 setters in Chromium 156). `CANVAS_META` sent at a canvas's first recorded command, not at `getContext` (keeps the relay-port test valid; size read after DPR resize). type-check, lint, build, `npm test` 8/8, `--repeat-each=3` 24/24. Open: new methods/setters (`roundRect`, `set:filter`, …) replay as `unknown-command` (S14); `CANVAS_META` not consumed by the panel yet (S14); batching untouched (P9).

## Toolchain follow-ups

- [ ] TypeScript 7 (`latest` on npm) not adopted: typescript-eslint 8.71 peers `typescript >=4.8.4 <6.1.0` and npm refuses the tree. Revisit when typescript-eslint supports 7.
- [ ] react-hooks v7 compiler rules (`refs`, `immutability`) not enabled; they flag `useWorkerPort.ts:45` (ref read in render) and `:103` (`openPort` used before declaration). Only `rules-of-hooks` + `exhaustive-deps` are on, as before.
- [ ] vitest 5 / `@types/node` 26 / React 19 not adopted (vitest 5 needs Node >=22.12; React 18 kept on request).
