/**
 * Splitter.tsx
 *
 * A vertical rule between two columns that resizes one of them: drag it, or
 * focus it and use the arrow keys (Shift = bigger steps, Home/End = min/max).
 * `dir` is +1 when dragging right grows the column (the left one), -1 when it
 * shrinks it (the right one).
 */

import { useRef } from 'react';

interface SplitterProps {
  label: string;
  value: number;
  min: number;
  max: number;
  dir: 1 | -1;
  onChange: (px: number) => void;
}

export function Splitter({ label, value, min, max, dir, onChange }: SplitterProps) {
  const drag = useRef<{ x: number; value: number } | null>(null);
  const set = (px: number) => onChange(Math.round(Math.min(Math.max(px, min), Math.max(min, max))));

  return (
    <div
      className="splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.dataset.drag = '';
        drag.current = { x: e.clientX, value };
      }}
      onPointerMove={(e) => { if (drag.current) set(drag.current.value + dir * (e.clientX - drag.current.x)); }}
      onPointerUp={(e) => { drag.current = null; delete e.currentTarget.dataset.drag; }}
      onPointerCancel={(e) => { drag.current = null; delete e.currentTarget.dataset.drag; }}
      onKeyDown={(e) => {
        const step = (e.shiftKey ? 64 : 16) * dir;
        if (e.key === 'ArrowRight') set(value + step);
        else if (e.key === 'ArrowLeft') set(value - step);
        else if (e.key === 'Home') set(dir === 1 ? min : max);
        else if (e.key === 'End') set(dir === 1 ? max : min);
        else return;
        e.preventDefault();
      }}
    />
  );
}
