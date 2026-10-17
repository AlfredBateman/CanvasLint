/**
 * CommandList.tsx
 *
 * The loaded frame's commands, in order. Clicking one replays the frame up to
 * and including it; clicking it again replays the whole frame. The selection
 * is the command cursor the timeline's command slider moves too.
 *
 * Virtualized: rows have a fixed height (ROW_H, set in panel.css), and only the
 * rows in view plus OVERSCAN on each side are in the DOM, so a 10,000-command
 * frame renders a few dozen rows. Rows are memoized; moving the cursor
 * re-renders only the rows whose selected/after state changed.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { usePanelStore, selectActions } from '../usePanelStore';
import type { CanvasCommand, SerializedRef } from '../../types/canvas-commands';

/** Row height in px; must match `.command-item { height }` in panel.css. */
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
  selected: boolean;
  after:    boolean;
  onPick:   (index: number) => void;
}

const Row = memo(function Row({ cmd, index, selected, after, onPick }: RowProps) {
  const label = describe(cmd);
  return (
    <button
      role="listitem"
      className={`command-item${selected ? ' command-item--selected' : ''}${after ? ' command-item--after' : ''}`}
      onClick={() => onPick(index)}
      aria-current={selected ? 'true' : undefined}
    >
      <span className="command-item__index" aria-hidden="true">{String(index).padStart(3, '0')}</span>
      <span className="command-item__label" title={label}>{label}</span>
    </button>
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
    rows.push(<Row key={i} cmd={commands[i]} index={i} selected={i === commandCursor} after={i > end} onPick={pick} />);
  }

  return (
    <div
      ref={listRef}
      className="command-list"
      role="list"
      aria-label="Frame commands"
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
    >
      {loaded ? (
        <div className="command-list__window" style={{ height: commands.length * ROW_H }}>
          <div style={{ transform: `translateY(${first * ROW_H}px)` }}>{rows}</div>
        </div>
      ) : (
        <p className="command-list__empty">{hasFrames ? 'This frame was evicted.' : 'No frames captured yet.'}</p>
      )}
      {loaded?.frame.truncated && <p className="command-list__empty">Frame truncated at the history's byte cap.</p>}
    </div>
  );
}
