/**
 * ReplayCanvas.tsx
 *
 * The secondary canvas element displayed in the DevTools panel. Replays the
 * loaded frame (up to the command cursor) whenever either changes, or the
 * container is resized (resizing clears the bitmap).
 *
 * ── Sizing strategy ───────────────────────────────────────────────────────────
 * We track the container's ResizeObserver and keep the canvas element sized
 * to fill it. The `width`/`height` attributes (bitmap dimensions) are set to
 * the container's clientWidth × clientHeight in CSS pixels. This means the
 * replay shows at panel resolution, not the captured page's canvas resolution.
 */

import { useRef, useEffect, useState } from 'react';
import { usePanelStore, selectActions } from '../usePanelStore';
import { replayCommands } from '../replayEngine';

export function ReplayCanvas() {
  const canvasRef    = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [resizes, setResizes] = useState(0);

  const loaded        = usePanelStore((s) => s.frame);
  const commandCursor = usePanelStore((s) => s.commandCursor);
  const frameCount    = usePanelStore((s) => s.frameCount);
  const { setWarnings } = usePanelStore(selectActions);

  // ResizeObserver: keep canvas bitmap size in sync with container
  useEffect(() => {
    const container = containerRef.current;
    const canvas    = canvasRef.current;
    if (!container || !canvas) return;

    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      canvas.width  = Math.round(width  * devicePixelRatio);
      canvas.height = Math.round(height * devicePixelRatio);
      // Scale ctx so coordinate space matches CSS pixels
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.scale(devicePixelRatio, devicePixelRatio);
      setResizes((n) => n + 1);
    });

    ro.observe(container);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx    = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    if (!loaded) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      setWarnings([]);
      return;
    }
    const { commands } = loaded.frame;
    const result = replayCommands(ctx, commands, commandCursor ?? commands.length - 1, loaded.assets);
    setWarnings(result.issues.map((issue) => ({
      kind:    issue.kind === 'unknown-command' ? 'unresolved-ref' : issue.kind,
      message: issue.message,
      atIndex: issue.atIndex,
    })));
    if (result.durationMs > 100) {
      console.warn(`[CanvasLint:Replay] Slow replay: ${result.durationMs.toFixed(1)}ms for ${result.executed} commands`);
    }
  }, [loaded, commandCursor, resizes, setWarnings]);

  return (
    <div ref={containerRef} className="replay-canvas-container">
      <canvas
        ref={canvasRef}
        className="replay-canvas"
        aria-label="Canvas replay view"
        role="img"
      />

      {!loaded && (
        <div className="replay-canvas__overlay" aria-hidden="true">
          <strong>{frameCount === 0 ? 'No frames captured' : 'No frame loaded'}</strong>
          <span>{frameCount === 0 ? 'Record, then draw on the inspected page.' : 'Pick a canvas with frames.'}</span>
        </div>
      )}
    </div>
  );
}
