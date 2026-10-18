/**
 * PanelApp.tsx — assembles the full panel layout.
 *
 * Layout, top to bottom:
 *   PanelHeader (status, canvas picker, frame counter, export/import)
 *   notices (offline file, file error, lost history, lost link), only when there is one
 *   TimelineSlider (frames and commands)
 *   [CommandList | ReplayCanvas | Findings and State tabs], the columns resizable
 *   footer with the keyboard shortcuts (see useShortcuts.ts)
 */

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useWorkerPort, type Request } from './useWorkerPort';
import { OFFLINE_ID, setOffline, withOffline } from './offline';
import { buildRecording, encodeRecording, readRecording, recordingFileName, RecordingError } from '../types/recording';
import { useFrames }       from './useFrames';
import { useFindings }     from './useFindings';
import { useShortcuts }    from './useShortcuts';
import { usePanelStore, selectActions } from './usePanelStore';
import { PanelHeader }    from './components/PanelHeader';
import { TimelineSlider } from './components/TimelineSlider';
import { CommandList }    from './components/CommandList';
import { FindingsList }   from './components/FindingsList';
import { ReplayCanvas }   from './components/ReplayCanvas';
import { StateInspector } from './components/StateInspector';
import { Splitter }       from './components/Splitter';

/** Column widths in px: the left and right columns; the middle takes the rest. */
const COLS_KEY = 'canvaslint.columns';
const DEFAULT_COLS = { l: 260, r: 300 };
const MIN = { l: 180, c: 280, r: 240 };

function readCols(): { l: number; r: number } {
  try {
    const v = JSON.parse(localStorage.getItem(COLS_KEY) ?? 'null');
    if (Number.isFinite(v?.l) && Number.isFinite(v?.r)) return { l: v.l, r: v.r };
  } catch { /* no storage: use the defaults */ }
  return DEFAULT_COLS;
}

const TABS = ['findings', 'state'] as const;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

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
  const [busy, setBusy] = useState<'export' | 'import' | null>(null);
  const [cols, setCols] = useState(readCols);
  const [mainWidth, setMainWidth] = useState(0);
  const mainRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = mainRef.current!;
    const observer = new ResizeObserver(() => setMainWidth(el.clientWidth));
    observer.observe(el);
    setMainWidth(el.clientWidth);
    return () => observer.disconnect();
  }, []);
  const offline   = usePanelStore((s) => s.offline);
  const canvasId  = usePanelStore((s) => s.canvasId);
  const canExport = usePanelStore((s) => s.canvasId !== null && s.canvasId !== OFFLINE_ID && s.frameRange !== null);

  const handleExport = useCallback(async () => {
    const { canvasId: id, canvases } = usePanelStore.getState();
    const meta = canvases.find((c) => c.canvasId === id);
    setBusy('export');
    try {
      const got = meta && await workerRequest('GET_RECORDING', { tabId: chrome.devtools.inspectedWindow.tabId, canvasId: meta.canvasId });
      if (!got) { setFileError('Nothing to export: the canvas has no frames left.'); return; }
      download(await encodeRecording(buildRecording(meta, got.frames, got.assets)), recordingFileName(meta.canvasId));
      setFileError(null);
    } catch (err) {
      setFileError(`Export failed: ${(err as Error).message}`);
    } finally {
      setBusy(null);
    }
  }, [workerRequest]);

  const handleImport = useCallback(async (file: File) => {
    setBusy('import');
    try {
      const { recording, droppedAssets } = await readRecording(file);
      setOffline(recording);
      usePanelStore.getState().actions.setOffline({ name: file.name, droppedAssets });
      setFileError(null);
    } catch (err) {
      setFileError(err instanceof RecordingError ? err.message : `Could not read the file: ${(err as Error).message}`);
    } finally {
      setBusy(null);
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
  const [tab, setTab]     = useState<'findings' | 'state'>('findings');
  const errorMessage      = usePanelStore((s) => s.errorMessage);
  const { hardReset } = usePanelStore(selectActions);

  const handleToggleRecording = useCallback(() => {
    if (recordingStatus === 'recording') {
      sendToWorker({ type: 'PAUSE_RECORDING' });
    } else {
      sendToWorker({ type: 'START_RECORDING' });
    }
  }, [recordingStatus, sendToWorker]);

  const connected = connectionStatus === 'connected';
  useShortcuts(useCallback(() => { if (connected) handleToggleRecording(); }, [connected, handleToggleRecording]));

  const handleHardReset = useCallback(() => {
    hardReset();
    sendToWorker({
      type:    'HARD_RESET',
      payload: { tabId: chrome.devtools.inspectedWindow.tabId },
    });
  }, [hardReset, sendToWorker]);

  // Tabs: ←/→ switch (wrapping), Home/End go to the first/last, focus follows.
  const onTabKey = (e: React.KeyboardEvent) => {
    const i = TABS.indexOf(tab);
    const next = e.key === 'ArrowRight' ? (i + 1) % TABS.length : e.key === 'ArrowLeft' ? (i + TABS.length - 1) % TABS.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    setTab(TABS[next]);
    document.getElementById(`tab-${TABS[next]}`)?.focus();
  };

  // Effective widths: the saved ones, kept inside the minimums for the room there is.
  const room = mainWidth - 2; // the two 1px splitters
  const l = mainWidth ? clamp(cols.l, MIN.l, room - MIN.c - MIN.r) : cols.l;
  const r = mainWidth ? clamp(cols.r, MIN.r, room - MIN.c - l) : cols.r;
  const resize = (side: 'l' | 'r') => (px: number) => setCols((c) => {
    const next = { ...c, [side]: px };
    try { localStorage.setItem(COLS_KEY, JSON.stringify(next)); } catch { /* not persisted */ }
    return next;
  });

  return (
    <div className="panel-root" data-connection={connectionStatus}>
      <FrameSync request={request} />

      <PanelHeader
        warningCount={warningCount}
        recordingStatus={recordingStatus}
        onToggleRecording={handleToggleRecording}
        onHardReset={handleHardReset}
        connectionStatus={connectionStatus}
        bufferHasWrapped={bufferHasWrapped}
        onExport={handleExport}
        canExport={canExport && busy === null}
        onImport={handleImport}
        busy={busy}
      />

      {/* The selected canvas is an imported file */}
      {offline && canvasId === OFFLINE_ID ? (
        <div className="notice notice--offline" role="status">
          <span className="notice__tag label">offline</span>
          <span className="notice__text">
            Showing the recording in “{offline.name}”, not the inspected page. Live capture continues
            separately.{offline.droppedAssets > 0 ? ` ${offline.droppedAssets} image URL(s) in the file are not loaded (only inline images are), so those draws replay as warnings.` : ''}
          </span>
          <button className="btn" onClick={handleBackToLive}>Back to live</button>
        </div>
      ) : null}
      {fileError ? (
        <div className="notice notice--error" role="alert">
          <span className="notice__tag label">error</span>
          <span className="notice__text">{fileError}</span>
          <button className="btn btn--quiet" onClick={() => setFileError(null)}>Dismiss</button>
        </div>
      ) : null}

      {/* Lost history */}
      {interrupted ? (
        <div className="notice notice--warning" role="status">
          <span className="notice__tag label">history lost</span>
          <span className="notice__text">
            Capture was interrupted: Chrome stopped the extension's background worker and the frames
            recorded before that are gone. New frames are captured as usual. Reload the page to record it from the start; Reset
            dismisses this notice.
          </span>
        </div>
      ) : null}

      {/* Lost link: it reconnects by itself */}
      {connectionStatus === 'disconnected' || connectionStatus === 'error' ? (
        <div className="notice notice--error" role="status">
          <span className="notice__tag label">{connectionStatus === 'error' ? 'link error' : 'disconnected'}</span>
          <span className="notice__text">
            The panel lost its link to the extension's background worker and is retrying. Recording
            controls are off until it is back.{errorMessage ? ` ${errorMessage}` : ''}
          </span>
        </div>
      ) : null}

      <TimelineSlider />

      <main className="panel-main" ref={mainRef} style={{ '--col-l': `${l}px`, '--col-r': `${r}px` } as React.CSSProperties}>
        <section className="pane pane--commands" aria-label="Frame commands">
          <div className="pane__header">
            <h2 className="pane__title">Commands</h2>
            <span className="pane__meta">{commandCount}</span>
          </div>
          <div className="pane__body"><CommandList /></div>
        </section>

        <Splitter label="Resize command list" value={l} min={MIN.l} max={room - MIN.c - r} dir={1} onChange={resize('l')} />

        <ReplayCanvas />

        <Splitter label="Resize inspector" value={r} min={MIN.r} max={room - MIN.c - l} dir={-1} onChange={resize('r')} />

        <section className="pane pane--inspector" aria-label="Inspector">
          <h2 className="sr-only">Inspector</h2>
          <div className="pane__header pane__tabs" role="tablist" aria-label="Inspector" onKeyDown={onTabKey}>
            <button role="tab" id="tab-findings" aria-controls="panel-findings" aria-selected={tab === 'findings'} tabIndex={tab === 'findings' ? 0 : -1} className="pane__tab" onClick={() => setTab('findings')}>
              Findings <span className="pane__count">{findingCount}</span>
            </button>
            <button role="tab" id="tab-state" aria-controls="panel-state" aria-selected={tab === 'state'} tabIndex={tab === 'state' ? 0 : -1} className="pane__tab" onClick={() => setTab('state')}>
              State
            </button>
          </div>
          {/* Findings stay mounted. The inspector re-renders on every replay, so it mounts only while shown. */}
          <div className="pane__body" role="tabpanel" id="panel-findings" aria-labelledby="tab-findings" hidden={tab !== 'findings'}><FindingsList /></div>
          <div className="pane__body" role="tabpanel" id="panel-state" aria-labelledby="tab-state" hidden={tab !== 'state'}>{tab === 'state' && <StateInspector />}</div>
        </section>
      </main>

      <footer className="shortcuts label" aria-label="Keyboard shortcuts">
        <span><kbd>←</kbd><kbd>→</kbd> command</span>
        <span><kbd>Shift</kbd>+<kbd>←</kbd><kbd>→</kbd> frame</span>
        <span><kbd>Home</kbd><kbd>End</kbd> oldest / live</span>
        <span><kbd>Space</kbd> pause / resume</span>
      </footer>
    </div>
  );
}
