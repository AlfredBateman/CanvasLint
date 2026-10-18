# Panel UI audit

Audit of the DevTools panel at commit `bbb7010` (before the redesign). Evidence: `docs/screenshots/before-<state>-dark.png`, one per state (empty, live, scrubbed, findings, inspector, imported, error), taken at 1280×720 by `npm run shots -- before` (`e2e/screenshots.e2e.ts`, a 480×320 canvas, 24 frames, frame 10 leaks a `save()`). The old `before-live.png` / `after-live.png` pairs in the same folder are from the v1.0 → v1.1 rewrite and are kept.

Contrast ratios are WCAG 2 values computed from the hex tokens in `panel.css`. Counts of sizes and spacings are from a grep of `panel.css`. Nothing else here is measured.

Severity: **H** = the user misreads or cannot do something, **M** = hard to use or inconsistent, **L** = polish.

## Tokens and type

| # | Sev | Problem | Where |
|---|-----|---------|-------|
| U1 | M | No type scale: six sizes in use (9, 10, 10.5, 11, 12, 30 px) chosen per rule, 10 px in 12 of 20 declarations. | `panel.css` |
| U2 | M | No spacing scale: 1, 2, 3, 4, 5, 6, 8, 10, 12, 16 px all appear; 6 and 12 px carry most of it, the rest are one-offs (3, 5, 10). | `panel.css` |
| U3 | H | One accent (red) means five things: playhead, selected row, recording, error finding, and a fault count. On a timeline with finding markers, a playhead and a marker cannot be told apart by colour; a selected finding row looks like an error. | `.timeline-slider::-webkit-slider-thumb`, `.command-item--selected`, `.btn--rec`, `.findings__group--error`, `.stat--fault` |
| U4 | H | Severity is invisible: warning and info findings both render as grey text; only "errors" is coloured. There is no warning colour at all. | `.findings__group` |
| U5 | M | `--fg-3` (#7a7a7a) is 4.59:1 on `--bg` but 3.97:1 on `--bg-3` (hovered/selected rows) and 4.33:1 on `--bg-2` (finding group heads, changed state rows). The file's own comment claims it clears 4.5:1 everywhere. It carries index numbers, "after cursor" commands, the "unchanged" summary and every scale label. | `--fg-3` |
| U6 | H | The checkerboard behind transparent pixels is `--bg-2` on `--bg`: 1.06:1. Transparency cannot be read, and the canvas edge is invisible, so a transparent canvas looks like missing output. | `.replay-canvas` |
| U7 | M | Selected command row is `--bg-3` on `--bg`: 1.15:1. Only the 2 px red left border says which row is selected. | `.command-item--selected` |
| U8 | M | Dark only. `chrome.devtools.panels.themeName` is never read, so a light DevTools gets a black panel. | `main.tsx`, `panel.css` |
| U9 | H | Google Fonts requested on every open (ledger S9): third-party request with the user's IP, and `--font` puts the downloaded face first. The e2e harness aborts the request, so these screenshots show the fallback. | `panel/index.html`, `popup/index.html` |

## Layout and hierarchy

| # | Sev | Problem | Where |
|---|-----|---------|-------|
| U10 | M | Fixed 280 px left column holds Commands, Findings and State behind tabs, and cannot be resized. State values wrap to three lines at that width (`16px sans-serif → 10px sans-serif`, `before-imported-dark.png`); finding messages wrap to four. The 750 px replay pane beside it is mostly empty. | `.panel-main` |
| U11 | M | The three things a user compares at once (commands, canvas, state/findings) cannot be on screen together: one is always hidden behind a tab. | `PanelApp.tsx` |
| U12 | M | Timeline takes about 95 px of vertical space (two sliders, scale text, marker row) before any content, and the frame counter is a 30 px numeral that is bigger than anything else on the screen. | `.timeline-bar` |
| U13 | M | Header mixes brand, connection, canvas picker, two ambiguous counters, four buttons in one wrapping flex row. At narrow widths it wraps wherever it falls. Frame counter lives in the timeline, not the header. | `PanelHeader.tsx` |
| U14 | L | All-caps micro labels everywhere, including values such as the pane title and the tab names; nothing is left to carry emphasis. | `panel.css` |
| U15 | L | No narrow layout: below about 700 px the left column and replay compete, and the header wraps. | `.panel-main` |

## Timeline

| # | Sev | Problem | Where |
|---|-----|---------|-------|
| U16 | H | The cursor is a 3 px bar, red like everything else, with no label. It is findable only by looking for the one red thing; the frame number is in a separate readout 200 px to the left. | `.timeline-slider` |
| U17 | H | Finding markers are white 2 px ticks in a separate row under the track, at the same colour as the scale text, with no severity. They sit under the ruler, so they read as extra ruler ticks (`before-scrubbed-dark.png`). | `.timeline-bar__marks` |
| U18 | M | The ruler is not frame ticks: it is a power-of-ten grid of at least 10 frames (`tick = 10 frm`), so 24 frames show three dividers. The command slider has no `--tick` and shows ten arbitrary divisions of an unrelated length. | `tickEvery`, `.timeline-slider` |
| U19 | M | Shading of the part already replayed is `--bg-3` on `--bg` (1.15:1). Barely there. | `.timeline-slider` |
| U20 | M | The two sliders look identical, so frame and command scrubbing have the same weight. | `TimelineSlider.tsx` |

## Replay canvas

| # | Sev | Problem | Where |
|---|-----|---------|-------|
| U21 | M | Shrink to fit only; a 40×30 canvas is 40×30 px in a 750 px pane, and a canvas larger than the pane cannot be seen at 100 %. No zoom readout. | `.replay-canvas` |
| U22 | M | Replay warnings are only counted ("WARN 1"). Their messages are in the store and shown nowhere, so the user cannot learn what did not replay. | `PanelHeader.tsx`, `ReplayCanvas.tsx` |
| U23 | L | No canvas frame: the bitmap has no border or size label. | `ReplayCanvas.tsx` |

## States

| # | Sev | Problem | Where |
|---|-----|---------|-------|
| U24 | H | Imported file: the timeline says `LIVE` and the frame counter follows "newest frame" while showing a file (`before-imported-dark.png`). | `TimelineSlider.tsx` |
| U25 | M | Empty state says twice that there are no frames (left list and centre), draws the message over a fake 300×150 canvas, and tells the user to "Record" when the Pause button shows that recording is already on. Tabs show `COMMANDS 0`, `FINDINGS 0`. | `ReplayCanvas.tsx`, `CommandList.tsx` |
| U26 | M | Disconnected / link error: only the bracketed text `[ disconnected ]` changes. `errorMessage` is stored and never shown; Rec and Reset go disabled without a reason. | `PanelHeader.tsx` |
| U27 | M | Error notice for a bad file is a line of red text: no label, no way to dismiss, no distinction from the OFFLINE banner above it, which stays after a failed import. | `PanelApp.tsx` |
| U28 | M | No loading state anywhere: decompressing and validating an import, a frame fetch and a worker request all show nothing; the control stays enabled and a second click re-runs it. | `PanelApp.tsx`, `useFrames.ts` |
| U29 | L | Header counters are ambiguous: `WARN` counts replay problems, `FINDINGS` counts lint results, and the lint rules also have a "warning" severity. | `PanelHeader.tsx` |

## Controls

| # | Sev | Problem | Where |
|---|-----|---------|-------|
| U30 | M | Hover, focus, disabled and active are defined per control, not once: buttons invert on hover, rows tint, tabs change colour, the canvas `<select>` and the Import label have no hover, sliders only change the cursor. Disabled is dashed for buttons, nothing for tabs, `cursor` only for a finding. | `panel.css` |
| U31 | L | The canvas picker is the browser's `<select>` with its default chevron and cramped next to the connection label. | `PanelHeader.tsx` |
| U32 | L | 6 px scrollbar thumb is `--line` (1.37:1). | `panel.css` |
| U33 | L | No `prefers-reduced-motion` handling (the only motion is a 120 ms colour transition and a 1 px press offset, so low impact). | `panel.css` |

## Not addressed here

- Tab keyboard navigation (roving tabindex, arrow keys) is not implemented in the panel; tabs are reached with Tab.
- The popup (`popup/popup.css`) is a separate, light-weight page with its own token set and the same Google Fonts request. Only the request is removed.

## Resolution

After shots: `docs/screenshots/after-<state>-dark.png` and `-light.png`, same scene, same script (`npm run shots -- after`). Decisions and limits: `docs/DECISIONS.md` "Panel UI". Contrast values below are computed from the hex tokens now in `panel.css`.

| # | Resolution |
|---|-----------|
| U1, U2 | Type scale `--fs-xs … --fs-xl` (5 sizes) and spacing scale `--s-1 … --s-6`; components use the tokens. |
| U3, U4 | Five semantic colours with one meaning each (accent cyan, warning, error, muted, ok). Findings are coloured by severity (error red, warning amber, info neutral), and so are the timeline markers. |
| U5 | `--muted` is at least 4.91:1 on the lowest surface in both themes (was 3.97:1 on hovered rows). |
| U6 | Checkerboard squares 1.29:1 (dark) / 1.71:1 (light), was 1.06:1; the canvas has a 1 px outline. |
| U7 | Selected row: accent tint, 3 px accent bar, accent index number. |
| U8 | Dark and light palettes, chosen from `themeName`; e2e checks both. |
| U9 | `<link>`s removed from the panel and popup, system font stacks; e2e fails on any request to another origin, and fails with the old `<link>` put back. |
| U10, U11 | Commands left, canvas centre, Findings/State right; draggable and keyboard-resizable splitters with minimums; widths saved. |
| U12 | Timeline height is the two tracks only (about 78 px, was about 95, measured on the 1280×720 screenshots), the counter moved into the header at 18 px. |
| U13 | Header grouped: status and brand, canvas and frame counter, counters and actions; wraps by group. |
| U14 | Uppercase kept for labels and tabs only; values and sentences are not. |
| U15 | At 760 px wide and below the canvas sits on top, commands and inspector side by side below (checked in a 560 px screenshot, not covered by a test). |
| U16 | Playhead 3 px accent bar that widens on hover, with a flag showing the position. |
| U17 | Markers are triangles under the ruler, coloured by worst severity (e2e: the leaking frame's marker is `timeline-mark--error`). |
| U18 | One tick per frame up to ~100 frames (then powers of ten, a taller tick every tenth). Commands track has no ticks. |
| U19, U20 | Shading is 12 % accent; the commands track is shorter and thinner than the frames track. |
| U21 | Fit enlarges or shrinks, 100 % is 1:1 and scrolls, zoom shown; e2e for both. |
| U22 | Replay warnings listed under the canvas (e2e: summary text). |
| U23 | 1 px outline on the canvas, size in the status line. |
| U24 | Counter says `file`, the timeline `last frame`, for an imported recording. |
| U25 | One empty state, in the centre, from what is known: connecting, not connected, waiting (recording on), paused, not recording, failed, no frame loaded. No fake canvas (e2e). |
| U26 | Lost link: a notice and a pill; Rec/Reset say why they are off. Seen in a screenshot taken 120 ms after stopping the worker; the e2e restart tests pass but do not assert it (it reconnects in under a second). |
| U27 | Error notice with an `error` tag and a Dismiss button; the OFFLINE notice has its own tag and colour. |
| U28 | Export and Import show a busy state and ignore clicks while working. Frame fetches have none (see Decisions). Not tested. |
| U29 | Counters renamed `replay warnings` and `lint findings`. |
| U30 | One focus ring (accent), one hover (`--hover` tint or border to `--fg`), one disabled (dashed, muted), one busy (stripe), one press (1 px) across buttons, tabs, rows, select, segmented control, splitters and sliders. Not every combination was exercised by a test. |
| U31 | Select has its own chevron; the label is no longer packed against it. |
| U32 | Scrollbar thumb `--line-strong`, 8 px. |
| U33 | `prefers-reduced-motion` turns off every animation and transition (e2e on the busy stripe). |
