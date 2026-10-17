/**
 * CommandList.tsx
 *
 * The loaded frame's commands, in order. Clicking one replays the frame up to
 * and including it; clicking it again replays the whole frame. The selection
 * is the command cursor the timeline's command slider moves too.
 */

import { useEffect, useRef } from 'react';
import { usePanelStore, selectActions } from '../usePanelStore';
import type { CanvasCommand, SerializedRef } from '../../types/canvas-commands';

/** `fillRect(0, 0, 10, 10)` / `set:fillStyle = "#f00"`; refs show their type. */
function describe(cmd: CanvasCommand): string {
  const show = (v: unknown) =>
    (v as SerializedRef | null)?.__type === 'SerializedRef' ? `<${(v as SerializedRef).originalType}>` : JSON.stringify(v);
  if ('value' in cmd) return `${cmd.method} = ${show(cmd.value)}`;
  return `${cmd.method}(${(cmd.args as unknown[]).map(show).join(', ')})`;
}

export function CommandList() {
  const loaded        = usePanelStore((s) => s.frame);
  const hasFrames     = usePanelStore((s) => s.frameRange !== null);
  const commandCursor = usePanelStore((s) => s.commandCursor);
  const { setCommandCursor } = usePanelStore(selectActions);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.querySelector('.command-item--selected')?.scrollIntoView({ block: 'nearest' });
  }, [commandCursor]);

  if (!loaded) {
    return <p className="command-list__empty">{hasFrames ? 'This frame was evicted.' : 'No frames captured yet.'}</p>;
  }

  const { commands, truncated } = loaded.frame;
  const end = commandCursor ?? commands.length - 1;

  return (
    <div ref={listRef} className="command-list" role="list" aria-label="Frame commands">
      {commands.map((cmd, i) => (
        <button
          key={i}
          role="listitem"
          className={`command-item${i === commandCursor ? ' command-item--selected' : ''}${i > end ? ' command-item--after' : ''}`}
          onClick={() => setCommandCursor(i === commandCursor ? null : i)}
          aria-current={i === commandCursor ? 'true' : undefined}
        >
          <span className="command-item__index" aria-hidden="true">{String(i).padStart(3, '0')}</span>
          <span className="command-item__label" title={describe(cmd)}>{describe(cmd)}</span>
        </button>
      ))}
      {truncated && <p className="command-list__empty">Frame truncated at the history's byte cap.</p>}
    </div>
  );
}
