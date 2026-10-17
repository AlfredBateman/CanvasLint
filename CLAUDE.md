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

## Ledger
After each prompt, update `docs/LEDGER.md` (tick items, add the commit hash).
