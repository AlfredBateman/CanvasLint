/**
 * PanelApp.tsx — assembles the full panel layout.
 *
 * Layout (CSS grid rows):
 *   Row 1: PanelHeader
 *   Row 2: "capture was interrupted" notice (only when the worker lost history)
 *   Row 3: TimelineSlider (frames of the selected canvas)
 *   Row 4: [canvas + CommandList | ReplayCanvas]
 */

import { useCallback, useState } from 'react';
import { useWorkerPort, type Request } from './useWorkerPort';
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

export function PanelApp() {
  const { sendToWorker, request } = useWorkerPort();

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
