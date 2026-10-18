# CanvasLint

I wanted to scrub through Canvas 2D draw calls the way the Network panel lets
you scrub through requests — pick a point in a page's rendering history and
see exactly what the canvas looked like at that moment. This is a Manifest V3
Chrome extension that does that: it records every `CanvasRenderingContext2D`
call a page makes, keeps them per canvas and per animation frame, replays a
frame into a DevTools panel, and lets you step through its commands.

Version 1.1.0 adds a lint pass over the recorded calls, a state inspector,
and export/import of recordings. It is not an accessibility or DOM linter, and
only 2D contexts are intercepted (WebGL, WebGPU and `bitmaprenderer` are left
alone).

### Lint rules

Seven rules run in the panel, on the frame you have selected, and show up in
the **Findings** tab with an MDN link each. The thresholds are starting points,
not measured values; they are constants at the top of each file in `src/lint/`.
Each rule has a unit test with a positive and a negative fixture.

| Id | Severity | What it flags |
|---|---|---|
| L001 `bitmap-dpr-mismatch` | warning | bitmap size differs by more than 2 px from CSS size × `devicePixelRatio` (likely blurry) |
| L002 `redundant-state-set` | info | a context property set to the value it already has, with no draw in between |
| L003 `unbalanced-save-restore` | error | `restore()` at depth 0, or a frame that ends with an unmatched `save()` |
| L004 `readback-without-hint` | warning | `getImageData` called 2+ times in a frame on a context without `willReadFrequently` |
| L005 `shadow-in-hot-path` | warning | `shadowBlur > 0` while 100+ draw calls run |
| L006 `fractional-drawimage` | info | non-integer `drawImage` destination x/y |
| L007 `static-redraw` | info, **heuristic** | a frame of 50+ commands identical to the previous frame's |

The severities are my choice. Rules see one frame at a time, so state set in an
earlier frame is unknown to them (details in
[docs/DECISIONS.md](docs/DECISIONS.md) "Lint engine").

### State inspector

The **State** tab shows the context state after the selected command, read
from the replay context itself rather than parsed from the call log: style,
line, shadow and text properties, line dash, the transform matrix (plus
translate/scale/rotate) and the `save()` depth. Rows that changed at this
command come first, as `was → now`. It shows what *replay* produced, so it is
wrong wherever replay is (see Known limitations).

### Export / import

**Export** in the panel header writes the selected canvas as gzip'd JSON
(`canvaslint-canvas<id>-<timestamp>.json.gz`). **Import** opens such a file as
an "offline" canvas next to the live ones, with the same replay, lint and
inspector; live capture keeps running underneath. The format and the
validation rules are in [docs/RECORDING_FORMAT.md](docs/RECORDING_FORMAT.md).
An e2e test exports, imports and compares the replay canvas's `toDataURL()`
before and after, byte for byte.

### Keyboard

←/→ one command, Shift+←/→ one frame, Home/End oldest frame / live edge, Space
pause/resume. The panel follows DevTools' dark or light theme.

---

## Install and build

There is no 1.1.0 release download; build it from source. Requires Node 20.19+
or 22.12+ (`engines` in `package.json`) and Chrome 114+ (`minimum_chrome_version`
in the manifest).

```bash
npm ci
npm run build
```

Then in Chrome: `chrome://extensions` → enable **Developer mode** → **Load
unpacked** → select the `dist/` folder.

Open [demo/demo.html](demo/demo.html) in a tab, then open Chrome DevTools on
that tab and switch to the **CanvasLint** panel.

`npm run dev` runs the three Vite builds in watch mode (`scripts/dev.mjs`;
works on Windows `cmd.exe` and Git Bash). Reload the unpacked extension after a
change.

`npm test` runs the vitest unit tests, then the Playwright e2e suite in
Playwright's bundled Chromium (one-time `npx playwright install chromium`).
`npm run bench` is a manual benchmark, not part of CI.

The extension asks for the `storage` permission and `<all_urls>` host access
(the capture script runs on every page at `document_start`). Capture is on by
default on every page; history lives in the service worker's memory and is not
written to disk unless you export it. The panel and popup make no requests to
other origins (an e2e test fails on any).

---

## How it works

```
page (MAIN world, document_start)   src/inject
   │  wraps every method/setter on CanvasRenderingContext2D and
   │  OffscreenCanvasRenderingContext2D; calls through; records the call
   │  into compact batches; flushes once per animation frame (numbered),
   │  or at 4,096 queued commands, which stays in the same frame
   │  window.postMessage({ sentinel, batch })
   ▼
content script (isolated world)     src/content
   │  forwards over one long-lived port per tab ('content-relay')
   ▼
service worker                      src/background
   │  per tab: frames = one canvas between two animation-frame flushes;
   │  oldest whole frames evicted past 10,000 frames or ~32 MiB (estimated);
   │  answers LIST_CANVASES / LIST_FRAMES / GET_FRAME / GET_RECORDING
   ▼
DevTools panel (React + Zustand)    src/panel
   │  holds one frame at a time: timeline picks a frame, the command list
   │  picks a step; lint runs on the loaded frame
   ▼
replay canvas: new context at the source canvas's bitmap size, run the
frame's commands 0..N; unresolvable refs (e.g. an image that has not loaded)
are skipped with a warning
```

Arguments that can't cross the message boundary (images, gradients, `Path2D`,
`ImageData`) become an opaque reference (`SerializedRef`); an image's `src` is
kept once per ref and sent with the frame. Each canvas's size, DPR and context
attributes are sent once as `CANVAS_META`, just before its first recorded
command. The list of intercepted methods and setters, and what is not covered,
is in [docs/DECISIONS.md](docs/DECISIONS.md) "Interception coverage".

---

## Decisions and trade-offs

- **Frames instead of the render-block parser.** The first design inferred
  "render blocks" from the call stream (a parser guessing where a path or a
  paint starts and ends) and showed parser snapshots in the old inspector. I
  dropped it rather than finish it. A frame boundary is something the inject
  script observes directly (the animation-frame flush), so nothing is guessed;
  history, replay, lint and export all use that one unit, and the inspector
  now reads the real replay context instead of parser state. The cost: a frame
  replays from a default context, so state set in earlier frames is not carried
  over (Known limitations). The ledger entry is B2 in
  [docs/LEDGER.md](docs/LEDGER.md).
- **Storage: history stays in the service worker's memory.** Chrome stops an
  idle extension worker after 30 s. I chose not to persist: capture is on for
  every page from `document_start`, so persisting would write every canvas
  page's frame stream (including `fillText` content) to disk to protect
  history that is only lost while nobody is inspecting it. An open panel pings
  the worker every 20 s, and a worker that restarts anyway says so
  ("capture was interrupted", via a marker in `chrome.storage.session`).
  IndexedDB and keeping history in the panel page are rejected in
  [docs/DECISIONS.md](docs/DECISIONS.md) "Capture history and the idle-killed
  worker". The downside is real and listed below.
- **Replay from a command log, not pixel snapshots.** Context state
  (transform, styles, clip, current path) can't be restored from pixels, so
  checkpoints were not built. Replaying a frame is exact for anything that
  doesn't depend on an unresolvable external reference.
- **Compact batches over per-call messages.** Per-call `postMessage` would
  flood the message queue, so commands are queued in the page and flushed once
  per animation frame as one number array plus one array for other arguments.
  The worker decodes a frame only when the panel asks for it.
- **Long-lived ports instead of one-shot `sendMessage`.** The relay and the
  DevTools connection are high-frequency and bidirectional. Only the panel
  reconnects with an exponential back-off (`src/panel/useWorkerPort.ts`). The
  content script has no reconnect loop, so a page that stopped drawing does
  not keep waking the worker: it re-dials on its next batch, or when the
  worker asks it to because a panel opened on its tab.
- **Performance.** I measured before changing anything and kept only what the
  numbers supported; the table of what each change did, and what I tried and
  dropped, is in [docs/PERF.md](docs/PERF.md). Headline, from that file (one
  load: 7,034 mostly numeric commands per frame, Chromium 156, 3 × 30 s
  medians): page frame time 3.73 ms without the extension, 13.16 ms with the
  first version, 4.07 ms now (+9 %); worker CPU per page frame 11.8 → 1.55 ms;
  command-list rows in the DOM 7,034 → 36; frame switch 189 → 21 ms. Strings,
  gradients and images were not measured.

---

## Known limitations

From [docs/LEDGER.md](docs/LEDGER.md); this is what is still open.

**Capture**
- History recorded while DevTools is closed is lost once the tab stops drawing
  for 30 s and the worker is stopped; the panel then says "capture was
  interrupted". After such a restart a paused tab can't be resumed until it
  reloads (read from the code, not tested).
- The history cap is per tab: N drawing tabs can hold N × 32 MiB.
- Not intercepted: getters, `Path2D` construction, contexts inside workers
  (including `transferControlToOffscreen()`), iframes (`all_frames: false`).
- The page ↔ extension `postMessage` boundary uses a public sentinel and no
  schema validation, and the panel fetches a ref's `data` URL without
  restriction (S5). Imported files are validated and their remote image URLs
  dropped, but live captures are not.

**Replay**
- A frame replays from a cleared, default context: state and pixels from
  earlier frames are not carried over.
- `fill`/`stroke`/`clip` with a `Path2D` argument replay against the current
  path, not the path passed in, with no warning (S4).
- Gradient and pattern styles replay as `transparent` (so the inspector shows
  transparent too); methods and setters added after the replay list was
  written (`roundRect`, `reset`, `fontKerning`, …) replay as `unknown-command`
  warnings.
- The replay canvas has the source canvas's size at its first recorded
  command; a later resize is not seen.
- Video sources and images that failed to load are re-fetched on every replay
  (S10).

**Lint and inspector**
- Only the selected frame is linted, so timeline markers cover frames you
  viewed or followed live, not the whole history. Rules see one frame, and
  L001 judges the canvas as it was at its first draw.

**Import**
- One imported recording at a time, one canvas per file. Gradient, pattern,
  `Path2D` and `ImageData` refs replay as warnings, and only inline
  `data:image/*` images replay from a file. A recording larger than Chrome's
  64 MiB port-message limit may never arrive from the worker (not tested).

**Performance**
- With the panel open in live mode, the bench page drops from about 245 to 111
  fps while the panel itself uses 33 ms/s of main thread; I did not isolate the
  cause (the panel is a second page in the same headless browser).
- Since the UI redesign the scrub step is 5.12 ms against 4.07 ms before it
  (+26 %), cause not isolated ([docs/PERF.md](docs/PERF.md)).
- The bench covers one numeric-heavy load; `fillText`, gradient and
  image-heavy pages are not measured.

**Not tested:** screen-reader output, a real mouse drag, the narrow layout
beyond screenshots, export time and memory on a full 32 MiB history.

## What's next

Stack traces (which line of page code made a call) and pixel-to-call lookup
(click a pixel, find the command that drew it). Neither is started.

## History

[docs/AUDIT.md](docs/AUDIT.md) is the pre-1.1 audit, kept as history;
[docs/LEDGER.md](docs/LEDGER.md) has the current status of every item in it.
Before/after screenshots of the panel are in [docs/screenshots/](docs/screenshots/)
and the audit behind them in [docs/UI-AUDIT.md](docs/UI-AUDIT.md).
