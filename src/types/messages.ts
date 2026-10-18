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
 *      control commands (record/pause/reset) and requests (list canvases,
 *      list frames, get one frame), each answered by a REPLY with its id.
 *
 * All messages are discriminated on `type` and fully typed.
 * `unknown` is used at trust boundaries (A).
 */

import type { CanvasCommand } from './canvas-commands';
import type { CommandBatch } from './batch';

export type { CommandBatch };
import type { RecordingStatus } from './app-state';

// ─── Channel A: Page script → Content script ──────────────────────────────
// Sent via window.postMessage. The content script validates the origin and
// the __canvasLint sentinel before forwarding to the background.

/** Sentinel field added to every postMessage payload for origin validation. */
export const PAGE_MESSAGE_SENTINEL = '__canvasLint' as const;

/**
 * Commands are BATCHED: the inject script collects all calls fired during a
 * single animation frame and sends them in one compact CommandBatch
 * (./batch.ts), reducing postMessage overhead from O(commands) to O(frames).
 *
 * `frame` counts animation-frame flushes. An eager flush (4096 queued commands)
 * keeps the current number, so the worker can join a frame's batches.
 */
/** Payload posted by the injected script to the content script. */
export interface PageCommandBatchMessage {
  readonly [PAGE_MESSAGE_SENTINEL]: true;
  readonly type: 'CANVAS_COMMAND_BATCH';
  readonly payload: CommandBatch;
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
  readonly payload: CommandBatch;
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

/**
 * First message on every relay port. `pageId` is new for every page load, so the
 * worker tells a navigation from a reconnect even when it missed PAGE_NAVIGATED
 * (it was restarted, and the old page's port died with it).
 */
export interface PageHelloMessage {
  readonly type: 'PAGE_HELLO';
  /**
   * `paused`: the page's capture state, which the worker adopts (the page is the
   * source of truth). null until the page got its first CONTROL: a new page then
   * takes the tab's state.
   */
  readonly payload: { pageId: string; paused: boolean | null };
}

export type ContentToWorkerMessage =
  | PageHelloMessage
  | RelayCommandBatchMessage
  | RelayCanvasMetaMessage
  | PageNavigatedMessage;

/**
 * Worker → content script, as a one-off chrome.tabs.sendMessage: open the relay
 * port. Sent when a panel subscribes to a tab that has none, e.g. a paused page
 * after a worker restart (it posts no batch that would re-dial).
 */
export interface ContentConnectMessage {
  readonly type: 'CONNECT';
}

/** Worker → content script, forwarded to the MAIN-world inject script. */
export interface ContentControlMessage {
  readonly type: 'CONTROL';
  readonly payload: { cmd: 'pause' | 'resume' | 'reset' };
}

// ─── Frames ─────────────────────────────────────────────────────────────────

/**
 * The commands one canvas issued between two animation-frame flushes.
 * `id` is per canvas and consecutive; command indices are frame-relative.
 * Refs in `commands` carry no `data`: it is sent once per frame in `assets`.
 */
export interface Frame {
  readonly id: number;
  readonly canvasId: number;
  readonly timestamp: number;
  readonly commands: CanvasCommand[];
  /** Set when the frame hit the history's byte cap; later commands of the frame were dropped. */
  readonly truncated?: true;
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

/** Panel pauses recording (history retained). */
export interface PauseRecordingMessage {
  readonly type: 'PAUSE_RECORDING';
}

/** Panel executes "Hard Reset & Resync" (PRD §5). */
export interface HardResetMessage {
  readonly type: 'HARD_RESET';
  readonly payload: { tabId: number };
}

/** Sent every 20 s by an open panel: each port message resets the worker's 30 s idle timer (Chrome 114+). */
export interface PingMessage {
  readonly type: 'PING';
}

/** Request name → request payload and reply payload. Answered for the tab the port subscribed to (DEVTOOLS_INIT). */
export interface Requests {
  LIST_CANVASES: { req: Record<string, never>; res: CanvasMeta[] };
  /** Frame ids are consecutive per canvas, so the list is a range; null when the canvas has none left. */
  LIST_FRAMES:   { req: { canvasId: number }; res: { firstId: number; lastId: number } | null };
  /** `assets`: refId → data (e.g. an image src) for the refs in this frame. Null once the frame is evicted. */
  GET_FRAME:     { req: { canvasId: number; frameId: number }; res: { frame: Frame; assets: Record<string, string> } | null };
  /** Every frame of a canvas still in the history, with `assets` merged once (for export). Null when it has none. */
  GET_RECORDING: { req: { canvasId: number }; res: { frames: Frame[]; assets: Record<string, string> } | null };
}

export type RequestMessage = {
  [K in keyof Requests]: { readonly type: K; readonly id: number; readonly payload: Requests[K]['req'] }
}[keyof Requests];

export type PanelToWorkerMessage =
  | DevToolsInitMessage
  | StartRecordingMessage
  | PauseRecordingMessage
  | HardResetMessage
  | PingMessage
  | RequestMessage;

// ─── Channel C: Background worker → DevTools panel (Port messages) ─────────

/**
 * State of the subscribed tab, sent in response to DEVTOOLS_INIT and after a
 * HARD_RESET or the tab navigating. Frames are fetched one at a time with
 * GET_FRAME; the panel never receives the whole history in one message.
 */
export interface WorkerSnapshotMessage {
  readonly type: 'WORKER_SNAPSHOT';
  readonly payload: {
    frameCount:       number;
    /** True once whole oldest frames have been evicted. */
    bufferHasWrapped: boolean;
    recordingStatus:  RecordingStatus;
    /** The worker was restarted (e.g. idle-killed) and lost this tab's earlier history. Cleared by reset or navigation. */
    interrupted:      boolean;
    /** Invalid commands and rejected batches or canvas descriptions from this page, dropped by the worker (S5). */
    dropped:          number;
  };
}

/** Live update for the subscribed tab, sent at most every ~250 ms while it has new commands. */
export interface WorkerCountMessage {
  readonly type: 'WORKER_COUNT';
  readonly payload: {
    frameCount:       number;
    bufferHasWrapped: boolean;
  };
}

/** Answer to a RequestMessage with the same id. */
export interface ReplyMessage {
  readonly type: 'REPLY';
  readonly id: number;
  readonly payload: unknown;
}

/** Status update following a Start/Pause/Reset action. */
export interface RecordingStatusMessage {
  readonly type: 'RECORDING_STATUS';
  readonly payload: { status: RecordingStatus };
}

export type WorkerToPanelMessage =
  | WorkerSnapshotMessage
  | WorkerCountMessage
  | ReplyMessage
  | RecordingStatusMessage;
