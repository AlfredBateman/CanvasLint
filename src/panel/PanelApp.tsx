/**
 * PanelApp.tsx — assembles the full panel layout.
 *
 * Layout (CSS grid rows):
 *   Row 1: PanelHeader
 *   Row 2: "capture was interrupted" notice (only when the worker lost history)
 *   Row 3: TimelineSlider (frames of the selected canvas)
 *   Row 4: [canvas + CommandList | ReplayCanvas]
 */

import { useCallback } from 'react';
import { useWorkerPort }   from './useWorkerPort';
import { useFrames }       from './useFrames';
import { usePanelStore, selectActions } from './usePanelStore';
import { PanelHeader }    from './components/PanelHeader';
import { TimelineSlider } from './components/TimelineSlider';
import { CommandList }    from './components/CommandList';
import { ReplayCanvas }   from './components/ReplayCanvas';

export function PanelApp() {
  const { sendToWorker, request } = useWorkerPort();
  useFrames(request);

  const connectionStatus  = usePanelStore((s) => s.status);
  const recordingStatus   = usePanelStore((s) => s.recordingStatus);
  const warnings          = usePanelStore((s) => s.warnings);
  const bufferHasWrapped  = usePanelStore((s) => s.bufferHasWrapped);
  const interrupted       = usePanelStore((s) => s.interrupted);
  const canvases          = usePanelStore((s) => s.canvases);
  const canvasId          = usePanelStore((s) => s.canvasId);
  const commandCount      = usePanelStore((s) => s.frame?.frame.commands.length ?? 0);
  const { hardReset, selectCanvas } = usePanelStore(selectActions);

  const handleToggleRecording = useCallback(() => {
    if (recordingStatus === 'recording') {
      sendToWorker({ type: 'PAUSE_RECORDING' });
    } else {
      sendToWorker({ type: 'START_RECORDING' });
    }
  }, [recordingStatus, sendToWorker]);

  const handleHardReset = useCallback(() => {
    hardReset();
    sendToWorker({
      type:    'HARD_RESET',
      payload: { tabId: chrome.devtools.inspectedWindow.tabId },
    });
  }, [hardReset, sendToWorker]);

  const warningCount = warnings.filter((w) => w.kind !== 'buffer-full').length
    + (bufferHasWrapped ? 1 : 0);

  return (
    <div className="panel-root" data-connection={connectionStatus}>

      {/* Row 1 — Header */}
      <PanelHeader
        errorCount={0}
        warningCount={warningCount}
        isAnalysing={recordingStatus === 'recording'}
        onRunAnalysis={handleToggleRecording}
        onHardReset={handleHardReset}
        connectionStatus={connectionStatus}
        bufferHasWrapped={bufferHasWrapped}
      />

      {/* Row 2 — lost history */}
      {interrupted ? (
        <div className="notice" role="status">
          Capture was interrupted: Chrome stopped the extension's background worker and the frames
          recorded before that are gone. New frames are captured as usual. Reload the page to record
          it from the start; Reset dismisses this notice.
        </div>
      ) : null}

      {/* Row 3 — Frame scrubber */}
      <TimelineSlider />

      {/* Row 4 — main content */}
      <main className="panel-main">
        <section className="pane" aria-label="Frame commands">
          <div className="pane__header">
            {canvases.length > 1 ? (
              <select
                className="pane__select"
                aria-label="Canvas"
                value={canvasId ?? ''}
                onChange={(e) => selectCanvas(Number(e.target.value))}
              >
                {canvases.map((c) => (
                  <option key={c.canvasId} value={c.canvasId}>
                    canvas {c.canvasId} · {c.width}×{c.height}
                  </option>
                ))}
              </select>
            ) : <span>Commands</span>}
            <span className="pane__meta">{commandCount}</span>
          </div>
          <CommandList />
        </section>

        <section className="pane" aria-label="Replay canvas">
          <div className="pane__header">Replay canvas</div>
          <ReplayCanvas />
        </section>
      </main>
    </div>
  );
}
