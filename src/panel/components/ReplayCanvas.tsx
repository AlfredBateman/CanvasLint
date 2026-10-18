/**
 * ReplayCanvas.tsx
 *
 * The replay pane: a secondary canvas element that replays the loaded frame
 * (up to the command cursor) whenever either changes, with a Fit / 100% toggle
 * above and a status line (size, zoom, replay warnings) below.
 *
 * ── Sizing strategy ───────────────────────────────────────────────────────────
 * The bitmap is the source canvas's bitmap size (from its CANVAS_META), so
 * commands replay in the coordinates they were recorded in: no DPR or panel
 * scale is applied to the context. Only the element's CSS size changes: Fit
 * scales it (up or down, aspect kept) to the stage, 100% is one bitmap pixel per
 * CSS pixel and scrolls. Neither touches the bitmap, so nothing is redrawn.
 * Fit is pure CSS (container query units on the stage), so it follows a resize
 * in the same frame; the zoom readout is measured separately and may lag it.
 */

import { useRef, useEffect, useLayoutEffect, useState } from 'react';
import { usePanelStore, selectActions } from '../usePanelStore';
import { createReplayer, onImageLoaded } from '../replayEngine';

type Zoom = 'fit' | '100';

/** What the stage says when there is no frame to draw, from what is actually known. */
function emptyState(noFrames: boolean, recording: string, connection: string): { title: string; body: string; busy?: boolean } {
  if (connection === 'connecting') return { title: 'Connecting', body: 'Opening a link to the extension’s background worker.', busy: true };
  if (connection !== 'connected') return { title: 'Not connected', body: 'The link to the background worker is down. The panel retries by itself.' };
  if (!noFrames) return { title: 'No frame loaded', body: 'The selected frame is no longer in the history, or is still loading.' };
  if (recording === 'recording') return { title: 'Waiting for a frame', body: 'Recording is on. A frame appears when the inspected page draws to a 2D canvas. WebGL and WebGPU canvases are not captured.' };
  if (recording === 'paused') return { title: 'Recording is paused', body: 'Press Rec to capture frames.' };
  if (recording === 'error') return { title: 'Recording failed', body: 'Injection or connection failed for this page.' };
  return { title: 'Not recording', body: 'Press Rec, then draw on the inspected page.' };
}

/** The replay's warnings, in their own component: every replay sets a new warnings array, which must not re-render the canvas. */
function ReplayIssues() {
  const warnings = usePanelStore((s) => s.warnings);
  const issues = warnings.filter((w) => w.kind !== 'buffer-full');
  if (issues.length === 0) return null;
  return (
    <details className="canvas-foot__issues">
      <summary>{issues.length} replay warning{issues.length > 1 ? 's' : ''}</summary>
      <ul className="canvas-foot__list">
        {issues.map((w, i) => <li key={i}><b>#{w.atIndex}</b>{w.message}</li>)}
      </ul>
    </details>
  );
}

export function ReplayCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef  = useRef<HTMLDivElement>(null);
  const [replay, setReplay] = useState(createReplayer);
  const [zoom, setZoom] = useState<Zoom>('fit');
  const [avail, setAvail] = useState({ w: 0, h: 0 });

  // A draw skipped for an image that was still loading is only redone by a full replay: a new replayer is one.
  useEffect(() => {
    let raf = 0;
    const off = onImageLoaded(() => {
      cancelAnimationFrame(raf); // a page of sprites loads many images: one replay per animation frame
      raf = requestAnimationFrame(() => setReplay(() => createReplayer()));
    });
    return () => { off(); cancelAnimationFrame(raf); };
  }, []);

  // The room Fit works in: the stage minus its padding (for the zoom readout only).
  useLayoutEffect(() => {
    const el = stageRef.current!;
    const read = () => {
      const cs = getComputedStyle(el);
      setAvail({
        w: el.clientWidth  - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
        h: el.clientHeight - parseFloat(cs.paddingTop)  - parseFloat(cs.paddingBottom),
      });
    };
    const observer = new ResizeObserver(read);
    observer.observe(el);
    read();
    return () => observer.disconnect();
  }, []);

  const loaded        = usePanelStore((s) => s.frame);
  const commandCursor = usePanelStore((s) => s.commandCursor);
  const noFrames      = usePanelStore((s) => s.frameCount === 0 && s.frameRange === null);
  const connection    = usePanelStore((s) => s.status);
  const recording     = usePanelStore((s) => s.recordingStatus);
  const hasCanvas     = usePanelStore((s) => s.canvases.some((c) => c.canvasId === s.canvasId));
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

  const scale = zoom === 'fit' && avail.w > 0 && avail.h > 0 ? Math.min(avail.w / width, avail.h / height) : 1;
  const empty = loaded ? null : emptyState(noFrames, recording, connection);

  return (
    <section className="pane pane--canvas" aria-label="Replay canvas">
      <div className="pane__header">
        <h2 className="pane__title">Replay canvas</h2>
        <div className="segmented" role="group" aria-label="Zoom">
          <button aria-pressed={zoom === 'fit'} onClick={() => setZoom('fit')} title="Scale the canvas to the pane">Fit</button>
          <button aria-pressed={zoom === '100'} onClick={() => setZoom('100')} title="One bitmap pixel per CSS pixel">100%</button>
        </div>
      </div>

      <div className="replay-stage" ref={stageRef}>
        <canvas
          ref={canvasRef}
          className={`replay-canvas${scale > 1 ? ' replay-canvas--up' : ''}`}
          width={width}
          height={height}
          style={zoom === 'fit' ? { width: `min(100cqw, ${(100 * width) / height}cqh)` } : { width, height }}
          hidden={!loaded}
          aria-label={loaded ? `Replay of frame ${loaded.frame.id}, ${commandCursor === null ? 'all commands' : `up to command ${commandCursor}`}` : 'Canvas replay view'}
          role="img"
        />

        {empty && (
          <div className={`replay-canvas__overlay${empty.busy ? ' replay-canvas__overlay--busy' : ''}`} role="status">
            <strong>{empty.title}</strong>
            <p>{empty.body}</p>
          </div>
        )}
      </div>

      <div className="canvas-foot label">
        <span>{hasCanvas ? `${width}×${height} px` : 'no canvas'}</span>
        {loaded && <span>{zoom === 'fit' ? `fit ${Math.round(scale * 100)}%` : '100%'}</span>}
        <ReplayIssues />
      </div>
    </section>
  );
}
