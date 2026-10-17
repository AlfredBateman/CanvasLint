// Using React 18 JSX transform
import type { ConnectionStatus } from '../../types/app-state';
import { usePanelStore, selectActions } from '../usePanelStore';

interface PanelHeaderProps {
  warningCount:      number;
  recording:         boolean;
  onToggleRecording: () => void;
  onHardReset:       () => void;
  connectionStatus:  ConnectionStatus;
  bufferHasWrapped:  boolean;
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
}: PanelHeaderProps) {
  const isConnected = connectionStatus === 'connected';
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
                #{c.canvasId} · {c.width}×{c.height} · {c.kind === 'OffscreenCanvas' ? 'offscreen 2d' : '2d'}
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
