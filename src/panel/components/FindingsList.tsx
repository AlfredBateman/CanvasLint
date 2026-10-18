/**
 * FindingsList.tsx
 *
 * Lint findings of the loaded frame, grouped by severity. Clicking one selects
 * its first command (the command cursor, as in the command list). The empty
 * state says which rules ran and which could not judge this frame.
 */

import { RULES, skippedRules, type Severity } from '../../lint';
import { usePanelStore, selectActions } from '../usePanelStore';

const GROUPS: { severity: Severity; label: string }[] = [
  { severity: 'error',   label: 'Errors' },
  { severity: 'warning', label: 'Warnings' },
  { severity: 'info',    label: 'Info' },
];

/** Colour is never the only signal: each severity also has its own shape (the timeline markers use the same three). */
const ICON: Record<Severity, string> = { error: '✖', warning: '▲', info: '◆' };

const SEVERITY = new Map(RULES.map((r) => [r.id, r.severity]));

export function FindingsList() {
  const findings      = usePanelStore((s) => s.findings);
  const loaded        = usePanelStore((s) => s.frame);
  const firstId       = usePanelStore((s) => s.frameRange?.firstId ?? 0);
  const meta          = usePanelStore((s) => s.canvases.find((c) => c.canvasId === s.canvasId));
  const commandCursor = usePanelStore((s) => s.commandCursor);
  const { setCommandCursor } = usePanelStore(selectActions);

  if (!loaded || !meta) return <p className="empty">No frame selected.</p>;

  const skipped = Object.entries(skippedRules(meta, loaded.frame.id > firstId));
  const titles = new Map(RULES.map((r) => [r.id, r.title]));

  return (
    <div className="findings">
      {findings.length === 0 && <p className="empty">No issues found in this frame</p>}

      {GROUPS.map(({ severity, label }) => {
        const items = findings.filter((f) => SEVERITY.get(f.ruleId) === severity);
        if (!items.length) return null;
        return (
          <section key={severity} aria-label={label}>
            <h3 className={`findings__group findings__group--${severity}`}><span aria-hidden="true">{ICON[severity]}</span> {label} <span>{items.length}</span></h3>
            <ul>
              {items.map((f, i) => {
                const first = f.commandIndices[0];
                const where = first === undefined ? 'the canvas as a whole'
                  : `command #${first}${f.commandIndices.length > 1 ? ` (+${f.commandIndices.length - 1} more)` : ''}`;
                return (
                  <li key={`${f.ruleId}-${i}`} className={`finding finding--${severity}`}>
                    <button
                      className="finding__body"
                      disabled={first === undefined}
                      aria-current={first !== undefined && first === commandCursor ? 'true' : undefined}
                      onClick={() => first !== undefined && setCommandCursor(first)}
                    >
                      <span className="finding__rule"><span className="finding__icon" aria-hidden="true">{ICON[severity]}</span> {f.ruleId} {titles.get(f.ruleId)}</span>
                      <span className="finding__msg">{f.message}</span>
                      <span className="finding__where">{where}</span>
                    </button>
                    <a className="finding__docs" href={f.docsUrl} target="_blank" rel="noreferrer" aria-label={`${f.ruleId} docs (opens in a new tab)`}>docs</a>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}

      <p className="findings__note">
        Rules run: {RULES.filter((r) => !skipped.some(([id]) => id === r.id)).map((r) => `${r.id} ${r.title}`).join(', ') || 'none'}.
      </p>
      {skipped.length > 0 && (
        <p className="findings__note">
          Not run: {skipped.map(([id, why]) => `${id} (${why})`).join(', ')}.
        </p>
      )}
      <p className="findings__note">
        Only the selected frame is linted; timeline marks show frames with findings that you have selected or followed live.
      </p>
    </div>
  );
}
