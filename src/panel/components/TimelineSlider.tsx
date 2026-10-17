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
 * ── Performance ───────────────────────────────────────────────────────────────
 * onChange fires on every pixel of drag; it is debounced at 50 ms so each
 * stop fetches one frame.
 */

import { useCallback, useRef } from 'react';
import { usePanelStore, selectActions } from '../usePanelStore';

const DEBOUNCE_MS = 50;

/** Ruler spacing: a power of ten that gives at most ~100 ticks across the track. */
function tickEvery(max: number): number {
  return 10 ** Math.max(1, Math.ceil(Math.log10(Math.max(1, max) / 100)));
}

export function TimelineSlider() {
  const range  = usePanelStore((s) => s.frameRange);
  const cursor = usePanelStore((s) => s.frameCursor);
  const { setFrameCursor } = usePanelStore(selectActions);

  const debounceRef = useRef<ReturnType<typeof setTimeout>>(null!);

  const first = range?.firstId ?? 0;
  const last  = range?.lastId ?? 0;
  const count = range ? last - first + 1 : 0;
  const value = Math.min(Math.max(cursor ?? last, first), last);
  const isLive = cursor === null;

  // Back to live when moved onto the newest frame
  const move = useCallback((id: number) => {
    setFrameCursor(id >= last ? null : Math.max(first, id));
  }, [first, last, setFrameCursor]);

  // ── Handlers ────────────────────────────────────────────────────────────
  const handleChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => move(val), DEBOUNCE_MS);
  }, [move]);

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

        <div className="timeline-bar__scale" aria-hidden="true">
          <span>{isLive ? 'following newest frame' : `frame #${value}`}</span>
          <span>tick = {tick} frm</span>
        </div>
      </div>
    </div>
  );
}
