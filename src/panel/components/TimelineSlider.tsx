/**
 * TimelineSlider.tsx
 *
 * Scrubs the frames of the selected canvas.
 *
 * • cursor === null  → Live mode. Slider at the newest frame, which it follows.
 * • cursor === id    → That frame is loaded and replayed.
 *
 * ── Keyboard support ──────────────────────────────────────────────────────────
 * Arrow keys nudge by 1 frame. Shift+Arrow nudges by 10.
 * Home/End jump to the oldest frame / back to live.
 *
 * A second slider steps through the commands of the loaded frame; it shares
 * the command cursor with the command list.
 *
 * ── Performance ───────────────────────────────────────────────────────────────
 * onChange fires on every pixel of drag; the latest value is committed once
 * per animation frame. Until then the thumb shows the dragged value, so React
 * never snaps a controlled input back mid-drag.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePanelStore, selectActions } from '../usePanelStore';

/** Shows the dragged value immediately and commits the latest one per animation frame. */
function useRafCommit(commit: (v: number) => void): [number | null, (v: number) => void] {
  const [pending, setPending] = useState<number | null>(null);
  const raf = useRef(0);
  const commitRef = useRef(commit);
  useEffect(() => { commitRef.current = commit; });
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  const schedule = useCallback((v: number) => {
    setPending(v);
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => { commitRef.current(v); setPending(null); });
  }, []);
  return [pending, schedule];
}

/** Ruler spacing: a power of ten that gives at most ~100 ticks across the track. */
function tickEvery(max: number): number {
  return 10 ** Math.max(1, Math.ceil(Math.log10(Math.max(1, max) / 100)));
}

export function TimelineSlider() {
  const range  = usePanelStore((s) => s.frameRange);
  const cursor = usePanelStore((s) => s.frameCursor);
  const commandCount  = usePanelStore((s) => s.frame?.frame.commands.length ?? 0);
  const commandCursor = usePanelStore((s) => s.commandCursor);
  const linted = usePanelStore((s) => s.lintedFrames);
  const { setFrameCursor, setCommandCursor } = usePanelStore(selectActions);

  const first = range?.firstId ?? 0;
  const last  = range?.lastId ?? 0;
  const count = range ? last - first + 1 : 0;

  // Back to live when moved onto the newest frame
  const move = useCallback((id: number) => {
    setFrameCursor(id >= last ? null : Math.max(first, id));
  }, [first, last, setFrameCursor]);

  const [pendingFrame, scheduleFrame]     = useRafCommit(move);
  const [pendingCommand, scheduleCommand] = useRafCommit(setCommandCursor);

  const value = Math.min(Math.max(pendingFrame ?? cursor ?? last, first), last);
  const isLive = cursor === null && pendingFrame === null;
  const commandValue = pendingCommand ?? commandCursor ?? commandCount - 1;

  // ── Handlers ────────────────────────────────────────────────────────────
  const handleChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    scheduleFrame(Number(e.target.value));
  }, [scheduleFrame]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    const step = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowLeft'  || e.key === 'ArrowDown') { e.preventDefault(); move(value - step); }
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); move(value + step); }
    else if (e.key === 'Home') { e.preventDefault(); move(first); }
    else if (e.key === 'End')  { e.preventDefault(); move(last); }
  }, [value, first, last, move]);

  // ── Label ────────────────────────────────────────────────────────────────
  const position  = value - first + 1;
  const stepLabel = isLive ? 'LIVE' : `Frame ${position} / ${count}`;

  const width = Math.max(4, String(count).length);
  const pad   = (n: number) => String(n).padStart(width, '0');
  const span  = Math.max(0, last - first);
  const tick  = tickEvery(span);
  const marked = Object.entries(linted).filter(([id, n]) => n > 0 && Number(id) >= first && Number(id) <= last);

  // Position shading + ruler spacing, as percentages of the track
  const trackStyle = {
    '--pos':  span > 0 ? `${((value - first) / span) * 100}%` : '0%',
    '--tick': span > 0 ? `${(tick / span) * 100}%` : '100%',
  } as React.CSSProperties;

  return (
    <div className="timeline-bar" role="group" aria-label="Frame timeline">
      <div className="timeline-bar__readout" aria-live="polite" aria-atomic="true">
        <span className={`timeline-bar__label${isLive ? '' : ' timeline-bar__label--replay'}`}>
          {isLive ? 'live' : 'replay'}
        </span>
        {count > 0 ? (
          <>
            <output className="timeline-bar__step">{pad(position)}</output>
            <span className="timeline-bar__total">/ {pad(count)} frm</span>
          </>
        ) : (
          <output className="timeline-bar__step timeline-bar__step--idle">{pad(0)}</output>
        )}
      </div>

      <div className="timeline-bar__track">
        <input
          type="range"
          className="timeline-slider"
          style={trackStyle}
          min={first}
          max={last}
          value={value}
          step={1}
          disabled={count === 0}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          aria-label={`Timeline — ${stepLabel}`}
          aria-valuetext={stepLabel}
        />

        {marked.length > 0 && (
          <div className="timeline-bar__marks" role="img" aria-label={`Frames with lint findings: ${marked.map(([id]) => id).join(', ')}`}>
            {marked.map(([id, n]) => (
              <span
                key={id}
                className="timeline-mark"
                style={{ left: span > 0 ? `${((Number(id) - first) / span) * 100}%` : '0%' }}
                title={`Frame #${id}: ${n} finding${n > 1 ? 's' : ''}`}
              />
            ))}
          </div>
        )}

        <div className="timeline-bar__scale" aria-hidden="true">
          <span>{isLive ? 'following newest frame' : `frame #${value}`}</span>
          <span>tick = {tick} frm</span>
        </div>
      </div>

      <div className="timeline-bar__readout">
        <span className="timeline-bar__label">cmd</span>
        <output className="timeline-bar__command">
          {commandCount > 0 ? `${commandValue + 1} / ${commandCount}` : '0 / 0'}
        </output>
      </div>
      <input
        type="range"
        className="timeline-slider"
        min={0}
        max={Math.max(0, commandCount - 1)}
        value={Math.max(0, commandValue)}
        step={1}
        disabled={commandCount === 0}
        onChange={(e) => scheduleCommand(Number(e.target.value))}
        aria-label="Command in frame"
        aria-valuetext={`Command ${commandValue + 1} of ${commandCount}`}
      />
    </div>
  );
}
