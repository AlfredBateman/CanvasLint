/**
 * StateInspector.tsx
 *
 * The replay context's state after the selected command (the whole frame's last
 * command when none is selected), diffed against the state after the command
 * before it. Changed rows first; the rest sit behind a native <details>.
 * The values are read from the live replay context (replayEngine.ts), not parsed.
 */

import { COLOR_PROPS, NA, decompose, diffState, type StateRow } from '../contextState';
import { usePanelStore } from '../usePanelStore';

function Value({ name, value }: { name: string; value: string }) {
  return (
    <>
      {COLOR_PROPS.has(name) && value !== NA && <span className="swatch" style={{ background: value }} aria-hidden="true" />}
      {value}
    </>
  );
}

function Row({ row }: { row: StateRow }) {
  const parts = row.key === 'transform' && row.value !== NA ? decompose(row.value) : null;
  return (
    <li className={`state-row${row.changed ? ' state-row--changed' : ''}`} data-key={row.key}>
      <span className="state-row__key">{row.key}</span>
      <span className="state-row__val">
        {row.before !== null && <><s className="state-row__before"><Value name={row.key} value={row.before} /></s> → </>}
        <Value name={row.key} value={row.value} />
        {parts && <span className="state-row__sub">{parts}</span>}
      </span>
    </li>
  );
}

export function StateInspector() {
  const inspected = usePanelStore((s) => s.inspected);
  const method    = usePanelStore((s) => s.frame?.frame.commands[s.inspected?.index ?? -1]?.method);

  if (!inspected) return <p className="findings__empty">No frame selected.</p>;

  const rows      = diffState(inspected.prev, inspected.state);
  const changed   = rows.filter((r) => r.changed);
  const unchanged = rows.filter((r) => !r.changed);

  return (
    <div className="inspector">
      <p className="inspector__head">
        {inspected.index < 0 ? 'Initial state (the frame has no commands)' : `After #${inspected.index} ${method}`}
      </p>
      {changed.length === 0 && <p className="findings__note">{inspected.prev ? 'This command changed no state.' : 'Nothing to compare with.'}</p>}
      <ul>{changed.map((r) => <Row key={r.key} row={r} />)}</ul>
      <details className="inspector__rest">
        <summary>Unchanged <span>{unchanged.length}</span></summary>
        <ul>{unchanged.map((r) => <Row key={r.key} row={r} />)}</ul>
      </details>
    </div>
  );
}
