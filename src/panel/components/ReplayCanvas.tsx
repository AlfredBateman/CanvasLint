/**
 * ReplayCanvas.tsx
 *
 * The secondary canvas element displayed in the DevTools panel. Replays the
 * loaded frame (up to the command cursor) whenever either changes.
 *
 * ── Sizing strategy ───────────────────────────────────────────────────────────
 * The bitmap is the source canvas's bitmap size (from its CANVAS_META), so
 * commands replay in the coordinates they were recorded in: no DPR or panel
 * scale is applied to the context. CSS shrinks the element to fit the pane;
 * resizing the panel never touches the bitmap, so there is nothing to redraw.
 */

import { useRef, useEffect, useState } from 'react';
import { usePanelStore, selectActions } from '../usePanelStore';
import { createReplayer, onImageLoaded } from '../replayEngine';

export function ReplayCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [replay, setReplay] = useState(createReplayer);

  // A draw skipped for an image that was still loading is only redone by a full replay: a new replayer is one.
  useEffect(() => {
    let raf = 0;
    const off = onImageLoaded(() => {
      cancelAnimationFrame(raf); // a page of sprites loads many images: one replay per animation frame
      raf = requestAnimationFrame(() => setReplay(() => createReplayer()));
    });
    return () => { off(); cancelAnimationFrame(raf); };
  }, []);

  const loaded        = usePanelStore((s) => s.frame);
  const commandCursor = usePanelStore((s) => s.commandCursor);
  const noFrames      = usePanelStore((s) => s.frameCount === 0);
  // ponytail: size as of the canvas's first recorded command; a later resize of the source canvas isn't seen.
  const width         = usePanelStore((s) => s.canvases.find((c) => c.canvasId === s.canvasId)?.width  ?? 300); // the HTML canvas default
  const height        = usePanelStore((s) => s.canvases.find((c) => c.canvasId === s.canvasId)?.height ?? 150);
  const { setWarnings, setInspected } = usePanelStore(selectActions);

  // Runs after React applied width/height (which clears the bitmap when they change).
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx    = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    if (!loaded) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      setWarnings([]);
      setInspected(null);
      return;
    }
    const { commands } = loaded.frame;
    const result = replay(ctx, commands, commandCursor ?? commands.length - 1, loaded.assets);
    // Replaces the previous replay's warnings, so the count always matches what is on screen.
    setWarnings(result.issues.map((issue) => ({
      kind:    issue.kind === 'unknown-command' ? 'unresolved-ref' : issue.kind,
      message: issue.message,
      atIndex: issue.atIndex,
    })));
    setInspected({ index: result.index, state: result.state, prev: result.prev });
    if (result.durationMs > 100) {
      console.warn(`[CanvasLint:Replay] Slow replay: ${result.durationMs.toFixed(1)}ms for ${result.executed} commands`);
    }
  }, [loaded, commandCursor, width, height, setWarnings, setInspected, replay]);

  return (
    <div className="replay-canvas-container">
      <canvas
        ref={canvasRef}
        className="replay-canvas"
        width={width}
        height={height}
        aria-label="Canvas replay view"
        role="img"
      />

      {!loaded && (
        <div className="replay-canvas__overlay" aria-hidden="true">
          <strong>{noFrames ? 'No frames captured' : 'No frame loaded'}</strong>
          <span>{noFrames ? 'Record, then draw on the inspected page.' : 'Pick a canvas with frames.'}</span>
        </div>
      )}
    </div>
  );
}
