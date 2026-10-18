# Decisions

## Interception coverage (S3, O6)

`src/inject/index.ts` runs as a manifest content script with `"world": "MAIN"`, `"run_at": "document_start"`, `all_frames: false` (Chrome 111+; the manifest now requires 114, see the history decision below). There is no lazy injection, no `<script>` tag and no web-accessible resource.

Coverage comes from enumerating `Object.getOwnPropertyNames()` of `CanvasRenderingContext2D.prototype` and `OffscreenCanvasRenderingContext2D.prototype`, so it follows the browser. The lists below are what Playwright's bundled Chromium 156 exposes. Both prototypes are identical except that `drawFocusIfNeeded` exists only on `CanvasRenderingContext2D`.

**Methods, recorded as `{ method, args }`:**
`arc`, `arcTo`, `beginPath`, `bezierCurveTo`, `clearRect`, `clip`, `closePath`, `drawFocusIfNeeded`, `ellipse`, `fill`, `fillRect`, `fillText`, `lineTo`, `moveTo`, `putImageData`, `quadraticCurveTo`, `rect`, `reset`, `resetTransform`, `restore`, `rotate`, `roundRect`, `save`, `scale`, `setLineDash`, `setTransform`, `stroke`, `strokeRect`, `strokeText`, `transform`, `translate`

**Method wrapped by hand:** `drawImage`, recorded as `drawImage:3` / `:5` / `:9` by argument count. (`save`/`restore` used to carry `saveDepthAfter`/`stackDrift` for the render-block parser; both went with it.)

**Read-only methods (`READ_ONLY_METHODS` in `src/types/canvas-commands.ts`):** recorded like any other call, the page gets the native return value, and replay skips them by name.
`createConicGradient`, `createImageData`, `createLinearGradient`, `createPattern`, `createRadialGradient`, `getContextAttributes`, `getImageData`, `getLineDash`, `getTransform`, `isContextLost`, `isPointInPath`, `isPointInStroke`, `measureText`

**Setters, recorded as `{ method: 'set:<name>', value }`:**
`direction`, `fillStyle`, `filter`, `font`, `fontKerning`, `fontStretch`, `fontVariantCaps`, `globalAlpha`, `globalCompositeOperation`, `imageSmoothingEnabled`, `imageSmoothingQuality`, `lang`, `letterSpacing`, `lineCap`, `lineDashOffset`, `lineJoin`, `lineWidth`, `miterLimit`, `shadowBlur`, `shadowColor`, `shadowOffsetX`, `shadowOffsetY`, `strokeStyle`, `textAlign`, `textBaseline`, `textRendering`, `wordSpacing`

**`getContext`** on `HTMLCanvasElement.prototype` and `OffscreenCanvas.prototype` is wrapped. A 2D context's effective `alpha`, `willReadFrequently`, `desynchronized` and `colorSpace` (read with the native `getContextAttributes`) are kept for that canvas. `webgl`, `webgl2`, `webgpu` and `bitmaprenderer` contexts come back untouched, and none of their prototypes are wrapped.

**`CANVAS_META`** is posted once per canvas, just before its first recorded command (not at `getContext`), with: `canvasId`, `kind`, bitmap `width`/`height`, `clientWidth`/`clientHeight` (or `null` for an `OffscreenCanvas` or a detached canvas), `devicePixelRatio` and the context attributes. Sending it at the first draw keeps pages that call `getContext` but never draw from waking the worker, and it reads the size after the usual resize-for-DPR. The worker keeps the list per tab and returns it for `LIST_CANVASES`; it survives a hard reset and a worker restart (it is mirrored to `chrome.storage.session`) and is cleared on navigation. Later resizes are not tracked.

**`Path2D`** (S4): the constructor (empty, SVG string, copy of another path) is wrapped with a `Proxy`, so `instanceof`, subclasses and `toString` behave as before, and so are `moveTo`, `lineTo`, `arc`, `arcTo`, `rect`, `roundRect`, `ellipse`, `bezierCurveTo`, `quadraticCurveTo`, `closePath` and `addPath`. Each path's construction is kept as a list of ops (a copy or `addPath` inlines the other path's ops at that moment), whether capture is on or not. A call that takes a path (`fill`, `stroke`, `clip`, `isPointInPath`, `isPointInStroke`) records a ref whose `data` is those ops as JSON; the ref id is stable while the path is unchanged, and a path that grew gets a new one (as an image whose `src` changed). Replay builds a new `Path2D` from the ops. A call with a non-finite number is not recorded, as the browser ignores it.

**Not covered:**
- Getters: reads such as `ctx.fillStyle` are not recorded. Neither is the getter-only `canvas`.
- Contexts inside workers, including `transferControlToOffscreen()`
- Iframes (`all_frames: false`)

**Replay:** it only knows the typed variants in `src/types/canvas-commands.ts`. Newly captured methods and setters such as `roundRect` and `reset` are recorded (`set:direction` and `set:filter` replay since the State Inspector) but replay as `unknown-command` warnings (S14).

## Lint engine

**Decision:** rules are pure functions in `src/lint/` (`check(frame, canvasMeta, prevFrame?) → Finding[]`, no DOM, no `chrome.*`). The panel runs them on the loaded frame (`useFindings`), never the worker or the page, so capture cost does not change. The data is what is already recorded: `getImageData` and the other read-only methods are captured (see above), `CANVAS_META` carries the size, DPR and context attributes.

**Limits that come from the data, not from the rules:**
- Only the selected frame is linted. The timeline markers therefore cover frames that were selected or followed live, not the whole history. Linting every frame would mean fetching up to 10,000 of them into the panel.
- Rules see one frame. Context state set in an earlier frame is unknown, so L002 never flags the first assignment of a property, L003's depth starts at 0 and L005's `shadowBlur` starts at 0.
- `CANVAS_META` is read at the canvas's first recorded command and later resizes or DPR changes are not tracked, so L001 judges the canvas as it was then.
- L002 compares values literally (`'#f00'` and `'red'` differ). L007 compares calls and arguments, not pixels: a `drawImage` source or a gradient can change without changing a command, and a gradient created per frame always differs (new ref id), so L007 can miss and can over-report. It is labeled as a heuristic.
- A frame that hit the history's byte cap is cut short, so L003's "ends with an unmatched save" and L007 skip it. The newest frame of a >4096-command burst is re-linted as it grows.

**Cost:** 3.6 ms median (p95 6.6 ms) for `lintFrame` on a 7,000-command frame with an identical previous frame (the worst case, since L007 serializes both), measured in Node with vitest, not in the panel. In live mode the loaded frame is linted at most once a second, and only when its id or length changed; the previous frame (for L007) is fetched once per lint. Measured in the panel with the bench load: +7 ms/s of main thread (docs/PERF.md).

## State Inspector

**Decision:** no parser. The replay engine runs the frame up to the selected command on the replay context, then `readState` (`src/panel/contextState.ts`) reads the context itself: the style, line, shadow, text, `filter`, `imageSmoothingEnabled` properties, `getLineDash()` and `getTransform()`. The same replayer is used, so selecting the next command runs one command, not the frame. To diff, the replayer stops one command short, reads, runs the last one, reads again; a step of one reuses the previous read.

**Limits:**
- The save() depth is counted by the replay engine (`save` +1, `restore` -1, not below 0, as the context does it); the context cannot report its stack.
- It shows what replay produced, so it is wrong wherever replay is: a gradient or pattern `fillStyle` replays as `transparent` (S4-like), and a setter replay does not know yet shows its default.
- A property this Chrome lacks, or whose getter throws, shows `n/a`. The matrix is rounded to 4 decimals (`rotate` leaves 6e-17). translate/scale/rotate ignores skew.
- State comes from the frame alone (it starts from a default context), as the pixels do.

## Capture history and the idle-killed worker (S6, S7, idle kill)

**Decision:** the history stays in the service worker's memory. An open panel pings the worker every 20 s, and a worker that restarts anyway says so: the panel shows "capture was interrupted".

**Model** (`src/background/history.ts`): per tab, frames in arrival order. A frame is one canvas's commands between two animation-frame flushes. The inject script numbers its rAF flushes, and the 4096-command eager flush keeps the number, so a burst stays one frame. Commands travel and are stored in compact batches (`src/types/batch.ts`: one number array of headers and number arguments, one array for other arguments); the worker keeps a single-canvas batch as the arrays the port delivered and decodes a frame to `(method, args | value)` objects, with frame-relative indices, only for `GET_FRAME`. Batches are plain arrays because the content → worker port serializes JSON (a `Float64Array` arrives as `{"0": …}`). Whole oldest frames are evicted past 10,000 frames or 32 MiB (estimated) per tab, and push is O(1) amortised. Refs are interned per refId, so an image's `src` (possibly a multi-MB `data:` URL) is held once and sent once per `GET_FRAME` as `assets`. The panel asks `LIST_CANVASES`, `LIST_FRAMES` (a consecutive id range) and `GET_FRAME` and holds one frame at a time.

**Why, from Chrome's documented behavior** ([service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)):
- Chrome stops an extension worker after 30 s without events. Receiving an event or calling an extension API resets the timer, and since Chrome 114, so does each message on a long-lived port. Merely holding a port open no longer counts.
- A drawing page sends one port message per frame, and an open panel pings every 20 s. So the worker can only idle out when no capturing tab has drawn and no panel has been open for 30 s. That is the time nobody is looking at the history.
- `chrome.storage.session` is in memory, outlives the worker, and is cleared on browser restart or extension reload (10 MB quota). That is the right lifetime for a "this tab had history" marker. The marker and each tab's `CanvasMeta` are written when a tab gains or loses history or a canvas appears, never per batch.

**Rejected:**
- *IndexedDB.* Capture is on by default on every page from `document_start` (S3). Persisting would mean every canvas page (ads, maps, games) writes its frame stream to disk continuously, to protect history that is only lost while nobody inspects it. It would also put page text (`fillText`) on disk, and every message would have to wait for an async rehydrate.
- *History in the panel page.* The panel exists only while DevTools is open, but capture starts before that, so the worker would still hold everything recorded first. It would add a second store without closing the gap.

**Measured:** under Playwright the worker is never idle-killed. With no port, with an open idle port, and with a 20 s ping, the worker was still running after 45 s idle (probe, Chromium 156). So the 30 s timer is documented, not measured here. The e2e tests stop the worker with CDP `ServiceWorker.stopAllWorkers`, as Chrome would, and check the notice with DevTools opened afterwards and with the panel already open. The byte estimate came within 3–8 % of measured V8 heap growth for 200k commands in Node (28.8 MB estimated vs 29.8 MB measured, 27.5 vs 29.8). That was for per-command objects; the compact batches since `9a57342` are estimated as 8 bytes per number, and the bench's worker heap after 30 s is 32.4 MB against the 32 MiB cap (docs/PERF.md). Push cost is 0.56–0.66 µs at 1k frames and 0.84–0.96 µs at 100k (the unit test fails a ratio above 3×; with a per-push copy it was 321×).

**Downside:** history recorded while DevTools is closed is lost once the tab stops drawing for 30 s. The common case is a chart drawn at load and inspected a minute later. The panel then shows the notice and the page has to be reloaded to record it again. The worker also loses pause state and the relay port on a restart, so a tab paused before the restart cannot be resumed until it reloads (found by reading the code, not tested). The cap is per tab, so N drawing tabs can hold N × 32 MiB. The manifest now needs Chrome 114 (port messages as keep-alive) and the `storage` permission, which shows no install warning.


## Recording export/import

**Decision:** a recording is one canvas's frames as gzip'd JSON (`docs/RECORDING_FORMAT.md`). Export asks the worker for the whole canvas in one `GET_RECORDING` (assets merged once; per-frame `GET_FRAME` would send a multi-MB image `src` once per frame). Import is panel-only: the file is validated (`src/types/recording.ts`) and held in panel memory, and `withOffline` in `src/panel/offline.ts` wraps the panel's `request`, answering canvas id `-1` (live ids are never negative) from the file and passing everything else to the worker. So an imported canvas is listed in the picker after the live ones and goes through the same `useFrames`, replay engine, lint and State Inspector, and live capture is not touched: the worker, the page and the live canvases keep running, and "Back to live" drops the file. One imported recording at a time.

**No "P6 validator" or "asset URL rules" existed in the repo or the ledger** (as with "P5" earlier); the rules in the format doc are new. The live path now has its own checks (S5, below).

**Choices:**
- 64 MiB decompressed cap, enforced while decompressing. The history holds ~32 MiB by its own estimate; JSON of the same data is about the same size. Not a measured limit.
- Remote image URLs are dropped on import (counted in the banner), not rejected: most real captures have `http(s)` image sources, and fetching them on open would let a file make the panel call an arbitrary URL. Inline `data:image/*` is kept.
- Unknown methods are accepted if their arguments are plain data, so a capture containing `roundRect` or `set:fontKerning` exports and imports (replay then warns, as live).
- Frames are built once at import, so a refetched frame is the same object and the replay does not restart on live count updates.

**Found on the way:** an image still loading when its `drawImage` was replayed stayed skipped until something forced another full replay (ledger item, from S14). A panel opening a file has an empty image cache, so this is the normal case for import. The engine now announces a finished load (`onImageLoaded`) and `ReplayCanvas` starts a fresh replayer (one replay per animation frame at most).

**Pixel equality test (`e2e/recording.e2e.ts`):** export → import compares `toDataURL()` of the replay canvas before and after, byte for byte. It pins the panel's canvases to CPU raster (`willReadFrequently`), because Chrome moves a canvas between GPU and CPU raster after repeated readbacks and the two anti-alias edges differently: without the pin, 316 of 20,000 pixels differed by 1–7 levels on the arc's edge.

## Panel UI (docs/UI-AUDIT.md)

**Tokens.** All in `src/panel/panel.css` `:root`: a type scale (`--fs-xs` 10 px … `--fs-xl` 18 px), a spacing scale (`--s-1` 2 px … `--s-6` 24 px), surfaces, text tones and five semantic colours. Components use tokens; the raw px left in the file are 1 px rules, the thumb and marker geometry.

**Semantic colours, one meaning each.** `accent` (cyan): playhead, selection, focus, "replay" mode. `warning` (amber): lint warnings, replay warnings, paused. `error` (red): lint errors, recording, failures. `muted`: secondary text. `ok` (green): link status and the live mode only. The old panel used red for all of accent, selection, recording and errors (U3); a playhead and an error marker could not be told apart. Cyan replaces red as the accent, so the red of the earlier look now means only "wrong or recording". This changes the look of the previous version on purpose.

**Themes.** `main.tsx` sets `data-theme` on `<html>` from `chrome.devtools.panels.themeName` (`dark` / `default`) and follows `setThemeChangeHandler`; outside DevTools it uses the OS preference. Dark is charcoal with white phosphor text; light is paper with ink, with its own accent/warning/error values chosen for contrast on paper, not inverted from dark. Contrast was computed from the hex values (WCAG 2): body, secondary and muted text are at least 4.5:1 on all three surfaces of both themes; the lowest is muted on the raised surface, 4.91 in light and 5.11 in dark. Semantic colours are at least 4.95:1 on all three surfaces in light and 5.62:1 in dark. Checkerboard squares: 1.29:1 dark, 1.71:1 light (was 1.06:1).

**Fonts.** System stacks only (`'Cascadia Code', Consolas, ui-monospace, …` for data; `ui-sans-serif, system-ui, …` for the wordmark and empty-state headlines). No font file, no request (S9). `e2e/ui.e2e.ts` records every request from the panel and the popup and fails on any other origin; with the Google Fonts `<link>` put back it fails.

**Layout.** Header (link and recording status, canvas picker, frame counter, counters, export/import/rec/reset) → notices → timeline → command list | replay canvas | inspector (Findings and State tabs). Column widths are saved in `localStorage` (`canvaslint.columns`, optional: no storage, no persistence) and clamped to minimums of 180 / 280 / 240 px (commands / canvas / inspector) for the room there is. Below 760 px wide the splitters go and the canvas sits on top with the two side panes below it. The Findings tab is the default; State mounts only while shown, as before.

**Timeline.** One tick per frame up to ~100 frames, then powers of ten with a taller tick every tenth; the part already replayed is shaded; the playhead (the range input's thumb) carries a flag with the position; markers under the ruler are coloured by the worst severity found in that frame (`lintedFrames` now stores `{ count, worst }`). Markers still cover only frames that were selected or followed live (see "Lint engine"). The commands track has shading and a playhead but no ticks: up to 10,000 of them would be noise.

**Replay canvas.** Fit is CSS only (`container-type: size` on the stage, `width: min(100cqw, …cqh)`), so it follows a resize in the same frame; it enlarges small canvases (the old panel never did), with `image-rendering: pixelated` above 100 %. 100 % is one bitmap pixel per CSS pixel and scrolls. The zoom percentage in the status line is measured separately and may lag one frame. Replay warnings, which used to be only counted, are listed under the canvas.

**Loading.** Export and Import show a striped busy state and ignore clicks while a file is written or read. There is no loading state for frames: a frame that is fetched shows nothing until it arrives, and "no frame loaded" says it may still be loading. Not tested: the busy state's timing (it was checked by setting the attribute by hand, not by a slow file).

**Perf, found by the bench.** The first version of the panel measured worse than the previous commit on the same machine (3 × 30 s, 15 s probes below): a blinking recording dot (CSS animation) cost about 20 ms/s of main thread in live mode and 17 ms/s with a pinned frame, and a 120 ms background transition on command rows started one transition per scrub step. Both are gone: the dot is static, rows have no transition. Numbers in docs/PERF.md.

**Not done.** Splitter positions are not in the e2e screenshots at other than default. (Tab arrow keys and the popup were done in "Keyboard and accessibility" below.)

## Keyboard and accessibility

Reviewed against the Web Interface Guidelines (accessibility, focus, animation, typography, content rules) by reading the panel and popup source, then checked with `e2e/a11y.e2e.ts`.

**Shortcuts** (`src/panel/useShortcuts.ts`, one `keydown` listener on `window`, hint in the panel footer): ←/→ one command, Shift+←/→ one frame (onto the newest frame = live), Home/End oldest frame / live edge, Space pause/resume. Decisions the request left open:
- *Home/End are frame jumps*, as the frame slider always did, not first/last command. The command slider keeps its native Home/End (first/last command).
- *Stepping a command sets a number*, also on the last one, so a row is always selected; the "whole frame" state (`commandCursor` null) is only what a frame change or a fresh load gives. In live mode stepping a command pins the frame, as clicking a row already did.
- *Shift+Arrow used to be ±10 frames on the frame slider*; it is now ±1 frame, as asked. Nothing steps by 10 any more (Page Up/Down on the slider are native).
- *A focused slider is taken over*: native arrows would step it by a different unit than the footer says, so the handler calls `preventDefault`. Up/Down and Page keys stay native.
- *No shortcut fires while typing:* the handler returns for text inputs, textareas, `<select>` and `contenteditable` (all keys), for buttons, links, `<summary>` and tabs (Space only: Space on a focused Pause button toggles once, not twice), and for any event a widget already handled (`defaultPrevented`: splitters, tabs, the command list's ↑/↓), and for Ctrl/Alt/Meta combinations. The panel has no text input today; the e2e test adds one to prove the guard.

**Names and roles.** Frame slider: label "Timeline frame" (it used to carry the position in its name, which changed on every step), `aria-valuetext` `frame 12, command 340` (`(live)` after the frame number on the newest frame; the command number is the 1-based one the readout shows, not the 0-based index in the command list). Command slider: `command 340 of 7034`. The command list is a `listbox` with one tab stop, rows are `option`s with `aria-selected`, `aria-posinset`/`aria-setsize` (the list is virtualized) and `aria-activedescendant` on the list; ↑/↓ move the selection. It was `button role="listitem"`, which is neither. The inspector tabs follow the tab pattern: ids, `aria-controls`, `aria-labelledby`, roving `tabindex`, ←/→/Home/End. Status pills are `role="status"` with hidden "Connection:" / "Recording:" text (they were `aria-label` on a `<span>`, which assistive technology may ignore). The frame counter lost its `aria-live` (it announced every step and the slider's value text says the same). The wordmark is the `<h1>`; the inspector has a hidden `<h2>`. Docs links are named after their rule. The replay canvas label says which frame and command it shows.

**Colour is never the only signal.** Findings have a shape beside the colour: ✖ error, ▲ warning, ◆ info (group heading and each finding; the group text "Errors" was there already). Timeline markers differ by shape too: triangle, diamond, square, and their `aria-label` lists frames by severity. Status pills, notices and the mode readout always had text.

**Contrast** is now a test, in both themes, from the computed tokens (`--hover` and `--sel` mixed over `--bg`): every text colour on `bg` and `surface`, `fg`/`fg-2`/`muted` on `raised`, hover and selected rows, the inverted tags, all at least 4.5:1; the accent against `bg` at least 3:1 (focus ring, playhead). It found one failure: dark `muted` on the selected row, 4.46:1. Dark `--muted` went from `#8d8c8a` to `#9a9996`; nothing else changed. Light theme was already above 4.5:1 everywhere tested. Not tested: the DevTools-injected selection colours, the replay canvas contents, the checkerboard (decoration, 1.29:1 dark / 1.71:1 light, unchanged).

**Focus.** One `:focus-visible` outline (2 px accent) for every control; the command list takes it inside its box; splitters show their accent bar. The e2e test tabs through the panel and asserts the order (Canvas, Export, Import, Pause, Reset, frame slider, command slider, command list, left splitter, Fit, 100 %, right splitter, selected tab, findings and their docs links), a name for every stop and a non-zero outline (or the splitter bar). Not tested: screen-reader output (only the accessibility tree through Playwright's role queries and `ariaSnapshot`).

**Popup.** `public/popup/index.html`: plain HTML and inline CSS, no script, same tokens as the panel, light and dark by `prefers-color-scheme`, a `<h1>`, the shortcuts in a `<kbd>` line. It sits in `public/` so Vite copies it verbatim; it is no longer a build entry, so `src/popup/*` and the React mount are gone and `dist/popup/index.html` is the same path the manifest names. (The request said `popup/index.html`; the source path moved under `public/` for that reason, the extension path did not move.) The test checks that `dist/` has no popup bundle and that the page has no script element.

## Page messages (S5)

Any script on the page can post a batch or a `CANVAS_META` with the public sentinel; the MAIN-world inject script has no secret to sign with. So the worker treats both as untrusted, and the panel never runs them unchecked:

- **Worker, per batch** (`checkBatch` in `src/types/batch.ts`, which also splits the batch by canvas, so the worker still walks each batch once): the structure (finite `frame`/`time`, arrays, every `nums` entry a number or `null`, headers that fit the arrays exactly), at most 4,096 commands, and per command a known method (the 2D context prototypes' methods and `set:` setters, read from the worker's own `OffscreenCanvasRenderingContext2D.prototype`, plus `drawFocusIfNeeded`) and plain-data arguments: strings up to 10,000 chars, number lists up to 1,024, refs with only their four fields and `data` up to 8 Mi chars. An invalid command is dropped and the rest of the batch kept; a malformed batch is dropped whole. At most 1,000 batches per tab per second. `CANVAS_META` goes through the same check as an imported file's canvas (`metaOf`: size caps, known fields). Everything dropped is counted per tab (`dropped` in `WORKER_SNAPSHOT`; the panel does not show it yet). The relay message handler catches anything a message makes it throw and counts that message as dropped.
- **Cost:** the checking walk measured 0.48 ms of worker CPU per page frame on the bench load, against 0.39 ms for the split walk it replaces (CPU profile of the worker, same session). A first version with a second walk cost +72 % worker CPU in `npm run bench`; `%` on headers that arrive as heap doubles (an `fmod` call) was half of what remained.
- **History:** each batch's chunks keep that batch's method list, so a batch with another list can't relabel stored frames (before, one list per tab was replaced by every batch).
- **Panel replay:** an image ref is loaded only from `http:`, `https:` or `data:image/`; anything else (`file:`, `chrome-extension:`, `blob:`, …) is a warning. Every command runs in its own `try`, so one bad command is skipped with a warning and the replay goes on.
- **Limits of this:** the page can still post well-formed commands it never drew, and pause its own capture with a forged control event. Both only affect its own tab's history (B5).
