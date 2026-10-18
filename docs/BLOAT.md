# Bloat / Over-Engineering Audit

Resolved. The original audit (written against a tree with zero commits, with a 1.98 MB size table that no longer applies) is in git history: `git log --follow docs/BLOAT.md`. Per-item status with commit hashes is in [LEDGER.md](LEDGER.md) under "BLOAT.md".

## Resolved from the original audit

- Dead reducer/state model in `src/types/app-state.ts` — deleted (698d25b)
- Unused `storage`/`scripting` permissions — `scripting` removed (6726cfe); `storage` is back on purpose, for the restart marker (docs/DECISIONS.md "Capture history")
- Empty `src/assets/` and `src/devtools/` — removed (33811b3)
- `REQUEST_COMMAND_SLICE` `as any` casts — gone (10e9379)
- 250 ms `portRef` polling in `useReplayEngine.ts` — file deleted (feb0a48)
- Duplicated reconnect back-off — `src/types/backoff.ts` (33811b3)
- Duplicate demo fixture — removed (1eb9a10)
- Dead `if/else` in `replayEngine.ts` `case 'stroke'` — collapsed in the 1.1.0 docs commit
- Hard-coded `errorCount={0}` — removed (d6240dc)
- React mount for the static popup — plain HTML in `public/popup/index.html` (6a990a3)
- Unused store selectors — store rewritten (feb0a48)
- Icon bloat (85 % of the repo) — real PNGs, 257–1077 bytes each (5e50630)
- Scratch files — deleted and ignored (c502276)
- Dependency audit — no unused dependency (`@types/chrome` flagged by depcheck is a false positive); nothing to do

## Found in the 1.1.0 review (ponytail-review over the diff since `main`)

Deleted, unused anywhere in `src/`, `e2e/` or `scripts/`: `clearImageCache` (`replayEngine.ts`), and `Timestamp`, `SerializedDOMMatrix`, `CanvasCommandMethod` (`canvas-commands.ts`). 24 lines deleted, 2 added in `src/` (including the `stroke` branch); type-check, lint, build and `npm test` passed after.

Not changed: about 70 command and message types are `export`ed but only used inside their own file (the union members in `canvas-commands.ts` and `messages.ts`, a few constants and slice types). Un-exporting them is churn without a behavior change.
