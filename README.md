# CanvasLint

[![GitHub release](https://img.shields.io/github/v/release/AlfredBateman/CanvasLint)](https://github.com/AlfredBateman/CanvasLint/releases)

I wanted to scrub through Canvas 2D draw calls the way the Network panel lets
you scrub through requests — pick a point in a page's rendering history and
see exactly what the canvas looked like at that moment. This is a Manifest V3
Chrome extension that does that: it records every `CanvasRenderingContext2D`
call a page makes, replays them into a DevTools panel, and lets you drag a
slider through the command history.

It also lints the recorded drawing calls (seven rules, below). It is not an
accessibility or DOM linter.

### Lint rules

They run in the panel, on the frame you have selected, and show up in the
**Findings** tab. Each links to MDN. The thresholds are starting points, not
measured values; they are constants at the top of each file in `src/lint/`.

| Id | Severity | What it flags |
|---|---|---|
| L001 `bitmap-dpr-mismatch` | warning | bitmap size is not CSS size × `devicePixelRatio` (likely blurry) |
| L002 `redundant-state-set` | info | a context property set to the value it already has, with no draw in between |
| L003 `unbalanced-save-restore` | error | `restore()` at depth 0, or a frame that ends with an unmatched `save()` |
| L004 `readback-without-hint` | warning | `getImageData` called repeatedly on a context without `willReadFrequently` |
| L005 `shadow-in-hot-path` | warning | `shadowBlur > 0` while 100+ draw calls run |
| L006 `fractional-drawimage` | info | non-integer `drawImage` destination x/y |
| L007 `static-redraw` | info, **heuristic** | the frame's commands are identical to the previous frame's |

---

## Download & Install

1. Download `canvas-lint-v1.0.0.zip` from the
   [Releases page](https://github.com/AlfredBateman/CanvasLint/releases).
2. Unzip it.
3. Open `chrome://extensions` in Chrome.
4. Enable **Developer mode** (top right toggle).
5. Click **Load unpacked** and select the unzipped folder.

This is mid-build software — see [Known limitations](#known-limitations)
before relying on it for anything beyond casual debugging.

---

## Before / after

The panel was redesigned from a generic dashboard look to an industrial
telemetry style, with honest empty states instead of placeholder content.

| | Before | After |
|---|---|---|
| **Live capture** | ![Before, live capture](docs/screenshots/before-live.png) | ![After, live capture](docs/screenshots/after-live.png) |
| **Scrubbed to a frame** | ![Before, scrubbed](docs/screenshots/before-scrubbed.png) | ![After, scrubbed](docs/screenshots/after-scrubbed.png) |

Second pass: layout, tokens, timeline, themes (audit in [docs/UI-AUDIT.md](docs/UI-AUDIT.md)). The panel follows DevTools' dark or light theme.

| | Before (dark) | After (dark) | After (light) |
|---|---|---|---|
| **Empty** | ![](docs/screenshots/before-empty-dark.png) | ![](docs/screenshots/after-empty-dark.png) | ![](docs/screenshots/after-empty-light.png) |
| **Live** | ![](docs/screenshots/before-live-dark.png) | ![](docs/screenshots/after-live-dark.png) | ![](docs/screenshots/after-live-light.png) |
| **Scrubbed** | ![](docs/screenshots/before-scrubbed-dark.png) | ![](docs/screenshots/after-scrubbed-dark.png) | ![](docs/screenshots/after-scrubbed-light.png) |
| **Findings** | ![](docs/screenshots/before-findings-dark.png) | ![](docs/screenshots/after-findings-dark.png) | ![](docs/screenshots/after-findings-light.png) |
| **State inspector** | ![](docs/screenshots/before-inspector-dark.png) | ![](docs/screenshots/after-inspector-dark.png) | ![](docs/screenshots/after-inspector-light.png) |
| **Imported file** | ![](docs/screenshots/before-imported-dark.png) | ![](docs/screenshots/after-imported-dark.png) | ![](docs/screenshots/after-imported-light.png) |
| **Error** | ![](docs/screenshots/before-error-dark.png) | ![](docs/screenshots/after-error-dark.png) | ![](docs/screenshots/after-error-light.png) |

---

## Build from source

Requires Node 20.19+ (or 22.12+).

```bash
npm ci
npm run build
```

Then in Chrome: `chrome://extensions` → enable **Developer mode** → **Load
unpacked** → select the `dist/` folder.

Open [demo/demo.html](demo/demo.html) in a tab, then open Chrome DevTools on
that tab and switch to the **CanvasLint** panel.

`npm run dev` (watch mode) is currently broken on Windows — its three `vite
build --watch` processes are chained with `&`, which npm runs through
`cmd.exe`, where `&` runs commands sequentially instead of in parallel, so the
first watcher never exits and the other two never build. Until that's fixed,
re-run `npm run build` and reload the unpacked extension after each change.

---

## How it works

```
host page ──(prototype wrappers, MAIN world)──► inject/index.js
   │  batches per animation frame (or every 500 commands) →
   │  window.postMessage({ __canvasLint: true, ... })
   ▼
content/index.js (isolated world, every top-level page)
   │  filters by source === window + a sentinel flag, forwards over a
   │  long-lived port ('content-relay'); sends PAGE_NAVIGATED on unload
   ▼
background/index.js (MV3 service worker)
   │  per tab: frames (one canvas, one animation frame each), oldest evicted
   │  past 10,000 frames or ~32 MiB; answers LIST_CANVASES / LIST_FRAMES /
   │  GET_FRAME
   ▼
panel (React + Zustand, DevTools tab)
   │  timeline slider picks a frame → GET_FRAME; the command list picks a step
   ▼
replay canvas: reset context → execute the frame's commands 0..N via a
switch; unresolvable refs (e.g. an unloaded image) are skipped with a warning
```

`inject/index.ts` is a `"world": "MAIN"` content script at `document_start`, so
it is in place before any page script runs, and it doesn't depend on the page's
CSP. It wraps every method and setter it finds on `CanvasRenderingContext2D` and
`OffscreenCanvasRenderingContext2D` (list in
[docs/DECISIONS.md](docs/DECISIONS.md)), calls through to the real
implementation, and records the call. Each canvas's size, DPR, and context
attributes are sent once as `CANVAS_META`.
Objects passed as arguments (images, gradients, `Path2D`) can't cross the
`postMessage`/port boundary, so they're replaced with an opaque reference
token (`SerializedRef`) carrying enough information (like an image's `src`)
for the replay side to reconstruct something close to the original call.

---

## Decisions and trade-offs

- **Replay from a command log, not periodic snapshots.** A snapshot approach
  would need to serialize actual pixel data or full canvas state at intervals,
  which is heavier and loses fidelity between snapshots. Replaying a command
  log from scratch is exact for anything that doesn't depend on an
  unresolvable external reference, at the cost of having to re-run the whole
  history up to the scrub point on every frame.
- **Long-lived ports instead of one-shot `sendMessage`.** The relay
  (`content-relay`) and DevTools connections are both high-frequency and
  bidirectional (batches flowing one way, replay/control messages flowing the
  other), so a persistent `chrome.runtime.connect()` port made more sense than
  repeated `sendMessage` round-trips. Both sides reconnect with the same
  exponential back-off (250ms doubling to 8s).
- **rAF batching over per-call messages.** Sending a `postMessage` for every
  single `fillRect` call would flood the isolated world's message queue on
  anything that draws per-frame. Commands are queued in the MAIN world and
  flushed once per animation frame, with an eager flush at 500 queued
  commands so a synchronous burst (e.g. procedural generation in a tight
  loop) doesn't grow unbounded between frames.

---

## Known limitations

This is mid-build. Capture, the per-tab frame history, and basic replay work;
the gaps that remain:

- **History lives in the service worker.** Chrome stops an idle worker after
  30 s. An open panel keeps it alive, but a capture made with DevTools closed
  is lost once the tab has stopped drawing for 30 s; the panel then says
  "capture was interrupted" (see [docs/DECISIONS.md](docs/DECISIONS.md)).
- **A frame replays from a fresh context.** State set in earlier frames
  (transform, styles) is not carried into the replay.

A few smaller known gaps: `Path2D` fill/stroke/clip replays against whatever
the *current* path happens to be rather than the path that was actually
passed in, and the replay canvas is sized to the panel, not the page's canvas.
The full list is in [docs/LEDGER.md](docs/LEDGER.md).
