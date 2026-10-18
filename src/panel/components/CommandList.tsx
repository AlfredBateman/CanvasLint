/**
 * CommandList.tsx
 *
 * The loaded frame's commands, in order. Clicking one replays the frame up to
 * and including it; clicking it again replays the whole frame. The selection
 * is the command cursor the timeline's command slider moves too.
 *
 * A listbox with one tab stop: the list has focus and names the selected row with
 * aria-activedescendant; ↑/↓ and ←/→ move the selection (←/→ via useShortcuts).
 *
 * Virtualized: rows have a fixed height (ROW_H, set in panel.css), and only the
 * rows in view plus OVERSCAN on each side are in the DOM, so a 10,000-command
 * frame renders a few dozen rows. Rows are memoized; moving the cursor
 * re-renders only the rows whose selected/after state changed.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { usePanelStore, selectActions } from '../usePanelStore';
import { stepCommand } from '../useShortcuts';
import type { CanvasCommand, SerializedRef } from '../../types/canvas-commands';

/** Row height in px; must match `--row-h` in panel.css. */
const ROW_H = 22;
const OVERSCAN = 10;

/** `fillRect(0, 0, 10, 10)` / `set:fillStyle = "#f00"`; refs show their type. */
function describe(cmd: CanvasCommand): string {
  const show = (v: unknown) =>
    (v as SerializedRef | null)?.__type === 'SerializedRef' ? `<${(v as SerializedRef).originalType}>` : JSON.stringify(v);
  if ('value' in cmd) return `${cmd.method} = ${show(cmd.value)}`;
  return `${cmd.method}(${(cmd.args as unknown[]).map(show).join(', ')})`;
}

interface RowProps {
  cmd:      CanvasCommand;
  index:    number;
  total:    number;
  selected: boolean;
  after:    boolean;
  onPick:   (index: number) => void;
}

const Row = memo(function Row({ cmd, index, total, selected, after, onPick }: RowProps) {
  const label = describe(cmd);
  return (
    <div
      id={`cmd-${index}`}
      role="option"
      aria-selected={selected}
      aria-posinset={index + 1}
      aria-setsize={total}
      className={`command-item${selected ? ' command-item--selected' : ''}${after ? ' command-item--after' : ''}`}
      onClick={() => onPick(index)}
    >
      <span className="command-item__index" aria-hidden="true">{String(index).padStart(3, '0')}</span>
      <span className="command-item__label" title={label}>{label}</span>
    </div>
  );
});

export function CommandList() {
  const loaded        = usePanelStore((s) => s.frame);
  const hasFrames     = usePanelStore((s) => s.frameRange !== null);
  const commandCursor = usePanelStore((s) => s.commandCursor);
  const { setCommandCursor } = usePanelStore(selectActions);
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewHeight, setViewHeight] = useState(0);

  useLayoutEffect(() => {
    const el = listRef.current!;
    const observer = new ResizeObserver(() => setViewHeight(el.clientHeight));
    observer.observe(el);
    setViewHeight(el.clientHeight);
    return () => observer.disconnect();
  }, []);

  // Keep the selected row in view (the scroll event then renders it).
  useEffect(() => {
    const el = listRef.current;
    if (!el || commandCursor === null) return;
    const top = commandCursor * ROW_H;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight;
  }, [commandCursor]);

  const pick = useCallback((i: number) => {
    setCommandCursor(i === usePanelStore.getState().commandCursor ? null : i);
  }, [setCommandCursor]);

  const commands = loaded?.frame.commands ?? [];
  const end   = commandCursor ?? commands.length - 1;
  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const last  = Math.min(commands.length, Math.ceil((scrollTop + viewHeight) / ROW_H) + OVERSCAN);
  const rows  = [];
  for (let i = first; i < last; i++) {
    rows.push(<Row key={i} cmd={commands[i]} index={i} total={commands.length} selected={i === commandCursor} after={i > end} onPick={pick} />);
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') stepCommand(1);
    else if (e.key === 'ArrowUp') stepCommand(-1);
    else return;
    e.preventDefault();
  };

  return (
    <>
      <div
        ref={listRef}
        className="command-list"
        // The empty-state text is not a listbox child, so the role is only there with rows.
        role={loaded ? 'listbox' : undefined}
        tabIndex={loaded ? 0 : undefined}
        aria-label={loaded ? 'Commands' : undefined}
        aria-activedescendant={loaded && commandCursor !== null ? `cmd-${commandCursor}` : undefined}
        onKeyDown={onKeyDown}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        {loaded ? (
          <div className="command-list__window" style={{ height: commands.length * ROW_H }}>
            <div style={{ transform: `translateY(${first * ROW_H}px)` }}>{rows}</div>
          </div>
        ) : (
          <p className="empty">{hasFrames ? 'No frame loaded.' : 'No commands yet. They appear when the inspected page draws.'}</p>
        )}
      </div>
      {loaded?.frame.truncated && <p className="empty">Frame truncated at the history’s byte cap.</p>}
    </>
  );
}
