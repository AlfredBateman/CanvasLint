/**
 * TimelineSlider.tsx
 *
 * Scrubs the frames of the selected canvas, and the commands of the loaded frame.
 *
 * • cursor === null  → Live mode. Slider at the newest frame, which it follows.
 * • cursor === id    → That frame is loaded and replayed.
 *
 * Each track is a transparent native range input over a drawn ruler: one tick per
 * frame (per power of ten of frames once there are more than ~100), a taller tick
 * every tenth, the replayed part shaded, finding markers under the ruler coloured
 * by their worst severity. The input's thumb is the playhead; a flag with the
 * position rides on it. FrameCounter (shown in the header) reads the same state.
 *
 * ── Keyboard support ──────────────────────────────────────────────────────────
 * Arrow keys nudge by 1 frame. Shift+Arrow nudges by 10.
 * Home/End jump to the oldest frame / back to live.
 *
 * ── Performance ───────────────────────────────────────────────────────────────
 * onChange fires on every pixel of drag; the latest value is committed once
 * per animation frame. Until then the thumb shows the dragged value, so React
 * never snaps a controlled input back mid-drag.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePanelStore, selectActions } from '../usePanelStore';
import { OFFLINE_ID } from '../offline';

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

/** Ruler spacing: 1 up to ~100 steps, else a power of ten that gives at most ~100 ticks across the track. */
function tickEvery(span: number): number {
  return 10 ** Math.max(0, Math.ceil(Math.log10(Math.max(1, span) / 100)));
}

const padTo = (count: number) => {
  const width = Math.max(4, String(count).length);
  return (n: number) => String(n).padStart(width, '0');
};

/** Header readout: mode (live / replay / file), 1-based position of the cursor frame, and the frame total. */
export function FrameCounter() {
  const range   = usePanelStore((s) => s.frameRange);
  const cursor  = usePanelStore((s) => s.frameCursor);
  const offline = usePanelStore((s) => s.canvasId === OFFLINE_ID);
  const count = range ? range.lastId - range.firstId + 1 : 0;
  const position = range ? Math.min(Math.max(cursor ?? range.lastId, range.firstId), range.lastId) - range.firstId + 1 : 0;
  const pad = padTo(count);
  const mode = offline ? 'offline' : cursor === null ? 'live' : 'replay';

  return (
    <div className="frame-counter" role="group" aria-label="Frame position" aria-live="polite" aria-atomic="true">
      <span className={`frame-counter__mode frame-counter__mode--${mode} label`}>{offline ? 'file' : mode}</span>
      <output className={`frame-counter__step${count > 0 ? '' : ' frame-counter__step--idle'}`}>{pad(position)}</output>
      <span className="frame-counter__total">/ {pad(count)} frm</span>
    </div>
  );
}

export function TimelineSlider() {
  const range  = usePanelStore((s) => s.frameRange);
  const cursor = usePanelStore((s) => s.frameCursor);
  const commandCount  = usePanelStore((s) => s.frame?.frame.commands.length ?? 0);
  const commandCursor = usePanelStore((s) => s.commandCursor);
  const linted = usePanelStore((s) => s.lintedFrames);
  const offline = usePanelStore((s) => s.canvasId === OFFLINE_ID);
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

  // ── Geometry: fractions of the track for the playhead, ruler and markers ──
  const position  = value - first + 1;
  const stepLabel = isLive ? 'LIVE' : `Frame ${position} / ${count}`;
  const pad   = padTo(count);
  const span  = Math.max(0, last - first);
  const marked = Object.entries(linted).filter(([id, l]) => l.count > 0 && Number(id) >= first && Number(id) <= last);

  const frac = (v: number, s: number) => (s > 0 ? v / s : 0);
  const frameStyle = {
    '--p':    frac(value - first, span),
    '--tick': span > 0 ? `${(tickEvery(span) / span) * 100}%` : '100%',
  } as React.CSSProperties;
  const cmdSpan = Math.max(0, commandCount - 1);
  const cmdStyle = {
    '--p': frac(commandValue, cmdSpan),
  } as React.CSSProperties;

  return (
    <div className="timeline-bar" role="group" aria-label="Frame timeline">
      <span className="timeline-bar__label label">frames</span>
      <div className={`tl${count === 0 ? ' tl--off' : ''}`} style={frameStyle}>
        <div className="tl__ruler label" aria-hidden="true">{count === 0 ? 'no frames recorded' : null}</div>
        {count > 0 && (
          <span className={`tl__flag${frac(value - first, span) > 0.5 ? ' tl__flag--end' : ''}`} aria-hidden="true">{pad(position)}</span>
        )}
        {marked.length > 0 && (
          <div className="timeline-bar__marks" role="img" aria-label={`Frames with lint findings: ${marked.map(([id]) => id).join(', ')}`}>
            {marked.map(([id, l]) => (
              <span
                key={id}
                className={`timeline-mark timeline-mark--${l.worst}`}
                style={{ '--f': frac(Number(id) - first, span) } as React.CSSProperties}
              />
            ))}
          </div>
        )}
        <input
          type="range"
          className="timeline-slider"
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
      </div>
      <output className="timeline-bar__readout" title="Frame id">{count === 0 ? '—' : isLive ? (offline ? 'last frame' : 'live edge') : `id #${value}`}</output>

      <span className="timeline-bar__label label">cmds</span>
      <div className={`tl tl--cmd${commandCount === 0 ? ' tl--off' : ''}`} style={cmdStyle}>
        <div className="tl__ruler" aria-hidden="true" />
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
      <output className="timeline-bar__readout timeline-bar__command">
        {commandCount > 0 ? `${commandValue + 1} / ${commandCount}` : '0 / 0'}
      </output>
    </div>
  );
}
