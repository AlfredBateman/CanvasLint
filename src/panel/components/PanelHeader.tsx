// Using React 18 JSX transform
import type { ConnectionStatus } from '../../types/app-state';
import { usePanelStore, selectActions } from '../usePanelStore';
import { OFFLINE_ID } from '../offline';

interface PanelHeaderProps {
  warningCount:      number;
  recording:         boolean;
  onToggleRecording: () => void;
  onHardReset:       () => void;
  connectionStatus:  ConnectionStatus;
  bufferHasWrapped:  boolean;
  /** Export the selected live canvas (disabled when there is nothing to export). */
  onExport:          () => void;
  canExport:         boolean;
  onImport:          (file: File) => void;
}

const CONNECTION_LABEL: Record<ConnectionStatus, string> = {
  connecting:   '[ connecting ]',
  connected:    '[ connected ]',
  disconnected: '[ disconnected ]',
  error:        '[ link error ]',
};

export function PanelHeader({
  warningCount,
  recording,
  onToggleRecording,
  onHardReset,
  connectionStatus,
  bufferHasWrapped,
  onExport,
  canExport,
  onImport,
}: PanelHeaderProps) {
  const isConnected = connectionStatus === 'connected';
  const offline = usePanelStore((s) => s.offline);
  const canvases = usePanelStore((s) => s.canvases);
  const canvasId = usePanelStore((s) => s.canvasId);
  const findingCount = usePanelStore((s) => s.findings.length);
  const { selectCanvas } = usePanelStore(selectActions);

  return (
    <header className="panel-header">
      <div className="panel-header__brand">
        <img className="panel-header__logo" src="/assets/icon16.png" alt="" />
        <span className="panel-header__title">CanvasLint</span>
        <span
          className={`panel-header__conn panel-header__conn--${connectionStatus}`}
          aria-live="polite"
          aria-label={`Connection status: ${connectionStatus}`}
        >
          {CONNECTION_LABEL[connectionStatus]}
        </span>
        {canvases.length > 0 && (
          <select
            className="pane__select"
            aria-label="Canvas"
            value={canvasId ?? ''}
            onChange={(e) => selectCanvas(Number(e.target.value))}
          >
            {canvases.map((c) => (
              <option key={c.canvasId} value={c.canvasId}>
                {c.canvasId === OFFLINE_ID
                  ? `offline · ${offline?.name ?? 'file'} · ${c.width}×${c.height}`
                  : `#${c.canvasId} · ${c.width}×${c.height} · ${c.kind === 'OffscreenCanvas' ? 'offscreen 2d' : '2d'}`}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="panel-header__stats">
        <span className={`stat${warningCount > 0 ? ' stat--fault' : ''}`}>warn <b>{warningCount}</b></span>
        <span className="stat" title="Lint findings in the selected frame">findings <b>{findingCount}</b></span>
        {bufferHasWrapped && (
          <span className="stat stat--fault" title="History full — oldest frames dropped">
            buffer wrapped
          </span>
        )}
      </div>

      <div className="panel-header__actions">
        <button className="btn" onClick={onExport} disabled={!canExport} title="Save the selected canvas's frames as a .json.gz file">
          Export
        </button>
        <label className="btn" title="Open a recording file (offline)">
          Import
          <input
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
        </label>
        <button
          className={`btn${recording ? '' : ' btn--rec'}`}
          onClick={onToggleRecording}
          disabled={!isConnected}
          aria-label={recording ? 'Pause recording' : 'Start recording'}
          title={recording ? 'Pause recording' : 'Start recording'}
        >
          {recording ? '■ Pause' : '● Rec'}
        </button>

        <button
          className="btn"
          onClick={onHardReset}
          disabled={!isConnected}
          aria-label="Hard reset — clear buffer and resync"
          title="Hard Reset & Resync (clears all captured commands)"
        >
          Reset
        </button>
      </div>
    </header>
  );
}
