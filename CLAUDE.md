# CanvasLint v1.1 – working rules

## Git
- Work only on branch `v1.1`. Never push, tag, open PRs, or change git config unless explicitly asked.
- Commits are authored by the repo's existing configured git identity only.
- No `Co-Authored-By` trailer (not for Claude, Anthropic, or anyone). No "Generated with Claude Code" line, no claude.ai session link. A local `commit-msg` hook rejects these.
- Conventional-commit messages, one logical change per commit.

## Before every commit
Run `npm run type-check`, `npm run lint`, `npm run build`, and `npm test` once it exists. Do not commit if any fails.

## Code
- Keep diffs minimal.
- No new dependency without a one-line justification in the commit message.
- Scripts must work on Windows cmd.exe and Git Bash.
- Never edit `dist/`, `node_modules/`, or `docs/legacy/`.

## Evidence
- Never claim something is fixed without evidence: a test, a probe, or a measured number.
- Do not invent performance numbers.

## Bench (manual, not in CI)
Run `npm run bench` before committing a change to `src/inject/`, `src/content/`, `src/background/`, `src/types/batch.ts`, the command list or the replay engine. It rebuilds `dist/`, then runs `demo/bench.html` 3 × 30 s without and with the extension (about 6 min) and prints medians as JSON. Run it with the machine idle and on AC power, and compare against the "After" table in `docs/PERF.md`. A median more than 10 % worse than that table (the spread between runs there was under 5 %) is a regression: re-run once, and if it holds, fix it or record it in `docs/PERF.md` with the reason. `npm run bench -- <seconds> <repeats> "<query>"` changes duration, repeats and load (`rects`, `lines`, `saves`).

## Ledger
After each prompt, update `docs/LEDGER.md` (tick items, add the commit hash).

## Tests
`npm test` runs vitest (unit) then the Playwright e2e suite; `npm run test:e2e` runs only e2e. Playwright's bundled Chromium (`channel: 'chromium'`, new headless) loads `dist/` as an unpacked extension; the suite rebuilds `dist/` first via `e2e/global-setup.ts`, serves `demo/` and `e2e/pages/` over local HTTP, and needs a one-time `npx playwright install chromium`. `e2e/harness.ts` provides `tabId(page)`, `workerState(page)` (reads that tab's capture state by subscribing like a panel with `DEVTOOLS_INIT`) and `openPanel(tabId)` (real panel page with `chrome.devtools` stubbed). Known bugs are pinned with `test.fail` and the ledger ID in the title (one: "bfcache restore (ledger)"; the `bfcache` harness option keeps the back/forward cache on); when you fix one, Playwright will report the test as unexpectedly passing, so switch it to `test`.
