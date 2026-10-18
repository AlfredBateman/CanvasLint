/**
 * PanelApp.tsx — assembles the full panel layout.
 *
 * Layout (CSS grid rows):
 *   Row 1: PanelHeader
 *   Row 2: "capture was interrupted" notice (only when the worker lost history)
 *   Row 3: TimelineSlider (frames of the selected canvas)
 *   Row 4: [canvas + CommandList | ReplayCanvas]
 */

import { useCallback, useMemo, useState } from 'react';
import { useWorkerPort, type Request } from './useWorkerPort';
import { OFFLINE_ID, setOffline, withOffline } from './offline';
import { buildRecording, encodeRecording, readRecording, recordingFileName, RecordingError } from '../types/recording';
import { useFrames }       from './useFrames';
import { useFindings }     from './useFindings';
import { usePanelStore, selectActions } from './usePanelStore';
import { PanelHeader }    from './components/PanelHeader';
import { TimelineSlider } from './components/TimelineSlider';
import { CommandList }    from './components/CommandList';
import { FindingsList }   from './components/FindingsList';
import { ReplayCanvas }   from './components/ReplayCanvas';
import { StateInspector } from './components/StateInspector';

/** Runs useFrames and useFindings in their own component: they subscribe to every count update, which must not re-render the panel. */
function FrameSync({ request }: { request: Request }) {
  useFrames(request);
  useFindings(request);
  return null;
}

function download(blob: Blob, name: string): void {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export function PanelApp() {
  const { sendToWorker, request: workerRequest } = useWorkerPort();
  const request = useMemo(() => withOffline(workerRequest), [workerRequest]);
  const [fileError, setFileError] = useState<string | null>(null);
  const offline   = usePanelStore((s) => s.offline);
  const canvasId  = usePanelStore((s) => s.canvasId);
  const canExport = usePanelStore((s) => s.canvasId !== null && s.canvasId !== OFFLINE_ID && s.frameRange !== null);

  const handleExport = useCallback(async () => {
    const { canvasId: id, canvases } = usePanelStore.getState();
    const meta = canvases.find((c) => c.canvasId === id);
    try {
      const got = meta && await workerRequest('GET_RECORDING', { tabId: chrome.devtools.inspectedWindow.tabId, canvasId: meta.canvasId });
      if (!got) { setFileError('Nothing to export: the canvas has no frames left.'); return; }
      download(await encodeRecording(buildRecording(meta, got.frames, got.assets)), recordingFileName(meta.canvasId));
      setFileError(null);
    } catch (err) {
      setFileError(`Export failed: ${(err as Error).message}`);
    }
  }, [workerRequest]);

  const handleImport = useCallback(async (file: File) => {
    try {
      const { recording, droppedAssets } = await readRecording(file);
      setOffline(recording);
      usePanelStore.getState().actions.setOffline({ name: file.name, droppedAssets });
      setFileError(null);
    } catch (err) {
      setFileError(err instanceof RecordingError ? err.message : `Could not read the file: ${(err as Error).message}`);
    }
  }, []);

  const handleBackToLive = useCallback(() => {
    setOffline(null);
    usePanelStore.getState().actions.setOffline(null);
  }, []);

  const connectionStatus  = usePanelStore((s) => s.status);
  const recordingStatus   = usePanelStore((s) => s.recordingStatus);
  // A number, not the array: every replay sets a new warnings array.
  const warningCount      = usePanelStore((s) => s.warnings.filter((w) => w.kind !== 'buffer-full').length
    + (s.bufferHasWrapped ? 1 : 0));
  const bufferHasWrapped  = usePanelStore((s) => s.bufferHasWrapped);
  const interrupted       = usePanelStore((s) => s.interrupted);
  const commandCount      = usePanelStore((s) => s.frame?.frame.commands.length ?? 0);
  const findingCount      = usePanelStore((s) => s.findings.length);
  const [tab, setTab]     = useState<'commands' | 'findings' | 'state'>('commands');
  const { hardReset } = usePanelStore(selectActions);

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

  return (
    <div className="panel-root" data-connection={connectionStatus}>
      <FrameSync request={request} />

      {/* Row 1 — Header */}
      <PanelHeader
        warningCount={warningCount}
        recording={recordingStatus === 'recording'}
        onToggleRecording={handleToggleRecording}
        onHardReset={handleHardReset}
        connectionStatus={connectionStatus}
        bufferHasWrapped={bufferHasWrapped}
        onExport={handleExport}
        canExport={canExport}
        onImport={handleImport}
      />

      {/* Row 2a — the selected canvas is an imported file */}
      {offline && canvasId === OFFLINE_ID ? (
        <div className="notice notice--offline" role="status">
          OFFLINE: showing the recording in "{offline.name}", not the inspected page. Live capture continues
          separately.{offline.droppedAssets > 0 ? ` ${offline.droppedAssets} image URL(s) in the file are not loaded (only inline images are), so those draws replay as warnings.` : ''}{' '}
          <button className="btn" onClick={handleBackToLive}>Back to live</button>
        </div>
      ) : null}
      {fileError ? <div className="notice" role="alert">{fileError}</div> : null}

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
          <div className="pane__header pane__tabs" role="tablist">
            <button role="tab" aria-selected={tab === 'commands'} className="pane__tab" onClick={() => setTab('commands')}>
              Commands <span className="pane__meta">{commandCount}</span>
            </button>
            <button role="tab" aria-selected={tab === 'findings'} className="pane__tab" onClick={() => setTab('findings')}>
              Findings <span className="pane__count">{findingCount}</span>
            </button>
            <button role="tab" aria-selected={tab === 'state'} className="pane__tab" onClick={() => setTab('state')}>
              State
            </button>
          </div>
          {/* Commands and findings stay mounted: switching tabs keeps the command list's scroll position. The inspector re-renders on every replay, so it mounts only while shown. */}
          <div className="pane__body" role="tabpanel" hidden={tab !== 'commands'}><CommandList /></div>
          <div className="pane__body" role="tabpanel" hidden={tab !== 'findings'}><FindingsList /></div>
          <div className="pane__body" role="tabpanel" hidden={tab !== 'state'}>{tab === 'state' && <StateInspector />}</div>
        </section>

        <section className="pane" aria-label="Replay canvas">
          <div className="pane__header">Replay canvas</div>
          <ReplayCanvas />
        </section>
      </main>
    </div>
  );
}
