/**
 * messages.ts
 *
 * The complete inter-context message protocol for CanvasLint.
 *
 * Three communication channels exist:
 *
 *   A. Injected page script → Content script
 *      (window.postMessage with origin check — NOT chrome.runtime)
 *      Commands are BATCHED: collected per animation frame and sent as an
 *      array in a single postMessage call. Cost: O(frames) ≈ 60/s, not O(calls).
 *
 *   B. Content script ↔ Background worker
 *      (chrome.runtime.Port — long-lived, named 'content-relay', opened lazily
 *      on the first batch). Batches flow in; CONTROL (pause/resume/reset)
 *      flows back out over the same port.
 *
 *   C. Background worker ↔ DevTools panel
 *      (chrome.runtime.Port — long-lived, named 'devtools')
 *      A panel subscribes to one tab with DEVTOOLS_INIT and receives only that
 *      tab's snapshot, status, and ~4 Hz WORKER_COUNT updates; it sends
 *      control commands (record/pause/reset) and command-slice requests.
 *
 * All messages are discriminated on `type` and fully typed.
 * `unknown` is used at trust boundaries (A).
 */

import type { CanvasCommand }     from './canvas-commands';
import type { RenderBlock }       from './render-blocks';
import type { RecordingStatus } from './app-state';

// ─── Channel A: Page script → Content script ──────────────────────────────
// Sent via window.postMessage. The content script validates the origin and
// the __canvasLint sentinel before forwarding to the background.

/** Sentinel field added to every postMessage payload for origin validation. */
export const PAGE_MESSAGE_SENTINEL = '__canvasLint' as const;

/**
 * Payload posted by the injected script to the content script.
 * Commands are BATCHED: the inject script collects all calls fired during a
 * single animation frame and sends them as one array, reducing postMessage
 * overhead from O(commands) to O(frames) ≈ 60/s max.
 */
export interface PageCommandBatchMessage {
  readonly [PAGE_MESSAGE_SENTINEL]: true;
  readonly type: 'CANVAS_COMMAND_BATCH';
  readonly payload: CanvasCommand[];
}

/** Sent once per canvas, before its first recorded command. */
export interface CanvasMeta {
  readonly canvasId: number;
  readonly kind: 'HTMLCanvasElement' | 'OffscreenCanvas';
  /** Bitmap size. */
  readonly width: number;
  readonly height: number;
  /** CSS size; null for an OffscreenCanvas or a canvas not in the document. */
  readonly clientWidth: number | null;
  readonly clientHeight: number | null;
  readonly devicePixelRatio: number;
  /** Effective attributes from getContext('2d'); null if the context predates the wrapper. */
  readonly contextAttributes: Pick<
    CanvasRenderingContext2DSettings,
    'alpha' | 'willReadFrequently' | 'desynchronized' | 'colorSpace'
  > | null;
}

export interface PageCanvasMetaMessage {
  readonly [PAGE_MESSAGE_SENTINEL]: true;
  readonly type: 'CANVAS_META';
  readonly payload: CanvasMeta;
}

/** Type guard for incoming postMessage events (batches and canvas metadata). */
export function isPageMessage(data: unknown): data is PageCommandBatchMessage | PageCanvasMetaMessage {
  if (typeof data !== 'object' || data === null) return false;
  const d = data as Record<string, unknown>;
  return d[PAGE_MESSAGE_SENTINEL] === true && (d.type === 'CANVAS_COMMAND_BATCH' || d.type === 'CANVAS_META');
}

// ─── Channel B: Content script → Background worker ────────────────────────
// Communicated over a long-lived Port named 'content-relay' to avoid the
// per-message handshake cost of chrome.runtime.sendMessage.

/** The name used when opening the Channel B Port. */
export const CONTENT_RELAY_PORT_NAME = 'content-relay' as const;

/** Relays a BATCH of captured commands from the content script to the background. */
export interface RelayCommandBatchMessage {
  readonly type: 'RELAY_COMMAND_BATCH';
  readonly payload: CanvasCommand[];
}

/** Sent when the content script detects a page navigation (URL change). */
export interface PageNavigatedMessage {
  readonly type: 'PAGE_NAVIGATED';
  readonly payload: { tabId: number; newUrl: string };
}

export interface RelayCanvasMetaMessage {
  readonly type: 'RELAY_CANVAS_META';
  readonly payload: CanvasMeta;
}

export type ContentToWorkerMessage =
  | RelayCommandBatchMessage
  | RelayCanvasMetaMessage
  | PageNavigatedMessage;

/** Worker → content script, forwarded to the MAIN-world inject script. */
export interface ContentControlMessage {
  readonly type: 'CONTROL';
  readonly payload: { cmd: 'pause' | 'resume' | 'reset' };
}

// ─── Channel C: DevTools panel → Background worker (Port messages) ─────────

/**
 * First message sent by the panel after opening the port. Subscribes the port
 * to one tab; the worker answers with that tab's WORKER_SNAPSHOT.
 */
export interface DevToolsInitMessage {
  readonly type: 'DEVTOOLS_INIT';
  readonly payload: { tabId: number };
}

/** Panel starts or resumes recording. */
export interface StartRecordingMessage {
  readonly type: 'START_RECORDING';
}

/** Panel pauses recording (buffer retained). */
export interface PauseRecordingMessage {
  readonly type: 'PAUSE_RECORDING';
}

/** Panel executes "Hard Reset & Resync" (PRD §5). */
export interface HardResetMessage {
  readonly type: 'HARD_RESET';
  readonly payload: { tabId: number };
}

export type PanelToWorkerMessage =
  | DevToolsInitMessage
  | StartRecordingMessage
  | PauseRecordingMessage
  | HardResetMessage
  | CommandSliceRequestMessage;

// ─── Channel C: Background worker → DevTools panel (Port messages) ─────────

/**
 * Full state snapshot of the subscribed tab, sent in response to DEVTOOLS_INIT
 * and after a HARD_RESET or the tab navigating (with empty arrays).
 *
 * Block batching: rather than sending every command, the worker sends the
 * *parsed* RenderBlock list. The panel renders blocks in its list view and
 * requests individual command slices only when the user scrubs the timeline.
 *
 * This keeps Port traffic O(blocks) not O(commands).
 */
export interface WorkerSnapshotMessage {
  readonly type: 'WORKER_SNAPSHOT';
  readonly payload: {
    renderBlocks:     RenderBlock[];
    commandCount:     number;
    bufferHasWrapped: boolean;
    recordingStatus:  RecordingStatus;
    /** Every canvas the tab's page has recorded on (kept across HARD_RESET, cleared on navigation). */
    canvases:         CanvasMeta[];
  };
}

/** Live update for the subscribed tab, sent at most every ~250 ms while it has new commands. */
export interface WorkerCountMessage {
  readonly type: 'WORKER_COUNT';
  readonly payload: {
    commandCount:     number;
    bufferHasWrapped: boolean;
  };
}

/**
 * Sent when the panel requests a command slice for timeline replay.
 * The worker extracts commands [startIndex, endIndex] from the circular buffer
 * and sends them in order. This is the only time raw commands cross the Port.
 *
 * Note: `startIndex` and `endIndex` are *logical* indices within the buffer
 * (0 = oldest live item), not CommandIndex ordinals.
 */
export interface CommandSliceRequestMessage {
  readonly type: 'REQUEST_COMMAND_SLICE';
  readonly payload: { startLogical: number; endLogical: number };
}

export interface CommandSliceResponseMessage {
  readonly type: 'COMMAND_SLICE';
  readonly payload: {
    commands: CanvasCommand[];
    startLogical: number;
    endLogical: number;
  };
}

/** Status update following a Start/Pause/Reset action. */
export interface RecordingStatusMessage {
  readonly type: 'RECORDING_STATUS';
  readonly payload: { status: RecordingStatus };
}

export type WorkerToPanelMessage =
  | WorkerSnapshotMessage
  | WorkerCountMessage
  | CommandSliceResponseMessage
  | RecordingStatusMessage;
