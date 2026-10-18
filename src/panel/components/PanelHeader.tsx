// Using React 18 JSX transform
import { useRef } from 'react';
import type { ConnectionStatus, RecordingStatus } from '../../types/app-state';
import { usePanelStore, selectActions } from '../usePanelStore';
import { OFFLINE_ID } from '../offline';
import { FrameCounter } from './TimelineSlider';

interface PanelHeaderProps {
  warningCount:      number;
  recordingStatus:   RecordingStatus;
  onToggleRecording: () => void;
  onHardReset:       () => void;
  connectionStatus:  ConnectionStatus;
  bufferHasWrapped:  boolean;
  /** Export the selected live canvas (disabled when there is nothing to export). */
  onExport:          () => void;
  canExport:         boolean;
  onImport:          (file: File) => void;
  /** A file is being written or read: that control shows it and ignores clicks. */
  busy:              'export' | 'import' | null;
}

const CONNECTION_LABEL: Record<ConnectionStatus, string> = {
  connecting:   'connecting',
  connected:    'connected',
  disconnected: 'disconnected',
  error:        'link error',
};
const CONNECTION_TONE: Record<ConnectionStatus, string> = {
  connecting: '', connected: ' pill--ok', disconnected: ' pill--error', error: ' pill--error',
};

const RECORDING_PILL: Record<RecordingStatus, { label: string; tone: string }> = {
  idle:      { label: 'idle',   tone: '' },
  recording: { label: 'rec',    tone: ' pill--rec' },
  paused:    { label: 'paused', tone: ' pill--warning' },
  error:     { label: 'error',  tone: ' pill--error' },
};

export function PanelHeader({
  warningCount,
  recordingStatus,
  onToggleRecording,
  onHardReset,
  connectionStatus,
  bufferHasWrapped,
  onExport,
  canExport,
  onImport,
  busy,
}: PanelHeaderProps) {
  const isConnected = connectionStatus === 'connected';
  const recording = recordingStatus === 'recording';
  const offline = usePanelStore((s) => s.offline);
  const canvases = usePanelStore((s) => s.canvases);
  const canvasId = usePanelStore((s) => s.canvasId);
  const findingCount = usePanelStore((s) => s.findings.length);
  const { selectCanvas } = usePanelStore(selectActions);
  const fileInput = useRef<HTMLInputElement>(null);
  const pill = RECORDING_PILL[recordingStatus];
  const notConnected = isConnected ? undefined : 'Not connected to the extension';

  return (
    <header className="panel-header">
      <div className="panel-header__group">
        <img className="panel-header__logo" src="/assets/icon16.png" alt="" />
        <h1 className="panel-header__title">CanvasLint</h1>
        <span className={`pill label${CONNECTION_TONE[connectionStatus]}`} role="status">
          <span className="sr-only">Connection: </span>{CONNECTION_LABEL[connectionStatus]}
        </span>
        <span className={`pill label${pill.tone}`} role="status">
          <span className="sr-only">Recording: </span>{pill.label}
        </span>
      </div>

      <div className="panel-header__group">
        <select
          className="pane__select"
          aria-label="Canvas"
          disabled={canvases.length === 0}
          value={canvasId ?? ''}
          onChange={(e) => selectCanvas(Number(e.target.value))}
        >
          {canvases.length === 0 && <option value="">no canvas yet</option>}
          {canvases.map((c) => (
            <option key={c.canvasId} value={c.canvasId}>
              {c.canvasId === OFFLINE_ID
                ? `offline · ${offline?.name ?? 'file'} · ${c.width}×${c.height}`
                : `#${c.canvasId} · ${c.width}×${c.height} · ${c.kind === 'OffscreenCanvas' ? 'offscreen 2d' : '2d'}`}
            </option>
          ))}
        </select>
        <FrameCounter />
      </div>

      <div className="panel-header__group panel-header__group--end">
        <div className="panel-header__stats label">
          <span className={`stat${warningCount > 0 ? ' stat--fault' : ''}`} title="Commands the replay could not run exactly (details under the canvas)">replay warnings <b>{warningCount}</b></span>
          <span className="stat" title="Lint findings in the selected frame">lint findings <b>{findingCount}</b></span>
          {bufferHasWrapped && (
            <span className="stat stat--fault" title="History full — oldest frames dropped">
              history full
            </span>
          )}
        </div>

        <div className="panel-header__actions">
          <button
            className="btn"
            onClick={onExport}
            disabled={!canExport}
            aria-busy={busy === 'export' || undefined}
            title={canExport ? "Save the selected canvas's frames as a .json.gz file"
              : canvasId === OFFLINE_ID ? 'The open recording is already a file' : 'No frames to export yet'}
          >
            {busy === 'export' ? 'Exporting…' : 'Export'}
          </button>
          <button
            className="btn"
            onClick={() => fileInput.current?.click()}
            aria-busy={busy === 'import' || undefined}
            disabled={busy === 'import'}
            title="Open a recording file (offline)"
          >
            {busy === 'import' ? 'Reading…' : 'Import'}
          </button>
          <input
            ref={fileInput}
            type="file"
            hidden
            aria-label="Import recording"
            accept=".gz,.json,application/gzip,application/json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = ''; // picking the same file again must fire onChange
              if (file) onImport(file);
            }}
          />
          <button
            className={`btn${recording ? '' : ' btn--rec'}`}
            onClick={onToggleRecording}
            disabled={!isConnected}
            aria-label={recording ? 'Pause recording' : 'Start recording'}
            aria-keyshortcuts="Space"
            title={notConnected ?? (recording ? 'Pause recording' : 'Start recording')}
          >
            {recording ? '■ Pause' : '● Rec'}
          </button>
          <button
            className="btn btn--danger"
            onClick={onHardReset}
            disabled={!isConnected}
            aria-label="Hard reset — clear buffer and resync"
            title={notConnected ?? 'Hard Reset & Resync (clears all captured commands)'}
          >
            Reset
          </button>
        </div>
      </div>
    </header>
  );
}
