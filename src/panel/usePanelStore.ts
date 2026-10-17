/**
 * usePanelStore.ts
 *
 * Central Zustand store for the CanvasLint DevTools panel.
 *
 * ── Why Zustand over useReducer? ─────────────────────────────────────────────
 * The panel receives live count updates from the background worker
 * (throttled to ~4 Hz while the inspected page draws). Zustand lets each
 * component subscribe only to the slice it needs, and lets the Port message
 * handler (not a component) write via `getState().actions.X()`.
 *
 * ── State shape ──────────────────────────────────────────────────────────────
 *   connection   — Port lifecycle
 *   capture      — the inspected tab's capture status, mirrored from the worker
 *   ui           — selected canvas, frame and command; the loaded frame
 *
 * ── Cursor semantics ──────────────────────────────────────────────────────────
 * `frameCursor`   null = live (follow the newest frame), else a frame id.
 * `commandCursor` null = the whole frame, else replay its commands 0..N.
 *                 Setting it in live mode pins the loaded frame.
 * The panel holds one frame at a time (`frame`), fetched with GET_FRAME.
 */

import { create } from 'zustand';

import type { ConnectionStatus, RecordingStatus, ReplayWarning } from '../types/app-state';
import type { CanvasMeta, Requests } from '../types/messages';

export type LoadedFrame = NonNullable<Requests['GET_FRAME']['res']>;
export type FrameRange  = NonNullable<Requests['LIST_FRAMES']['res']>;

// ─── Store shape ─────────────────────────────────────────────────────────────

export interface ConnectionSlice {
  status:       ConnectionStatus;
  errorMessage: string | null;
}

export interface CaptureSlice {
  frameCount:       number;
  /** True once the worker has evicted whole oldest frames. */
  bufferHasWrapped: boolean;
  recordingStatus:  RecordingStatus;
  /** The worker restarted and lost this tab's earlier frames. */
  interrupted:      boolean;
  /** Bumped by every snapshot / count message, so even a full history (constant count) triggers a refresh. */
  updates:          number;
  /** Issues from the latest replay. */
  warnings:         ReplayWarning[];
}

export interface UISlice {
  canvases:      CanvasMeta[];
  canvasId:      number | null;
  frameRange:    FrameRange | null;
  frameCursor:   number | null;
  frame:         LoadedFrame | null;
  commandCursor: number | null;
}

// ─── Actions ─────────────────────────────────────────────────────────────────

export interface PanelActions {
  setConnected:    () => void;
  setDisconnected: () => void;
  setConnError:    (msg: string) => void;

  applySnapshot: (payload: {
    frameCount:       number;
    bufferHasWrapped: boolean;
    recordingStatus:  RecordingStatus;
    interrupted:      boolean;
  }) => void;
  applyCount: (payload: { frameCount: number; bufferHasWrapped: boolean }) => void;
  setRecordingStatus: (s: RecordingStatus) => void;
  setWarnings:        (w: ReplayWarning[]) => void;

  /** Also selects the first canvas when none is selected. */
  setCanvases:      (canvases: CanvasMeta[]) => void;
  selectCanvas:     (canvasId: number) => void;
  setFrameRange:    (range: FrameRange | null) => void;
  setFrameCursor:   (frameId: number | null) => void;
  setFrame:         (frame: LoadedFrame | null) => void;
  setCommandCursor: (index: number | null) => void;

  /** Clears all capture + UI state (the worker is told separately). */
  hardReset: () => void;
}

export type PanelStore = ConnectionSlice & CaptureSlice & UISlice & {
  actions: PanelActions;
};

// ─── Initial values ───────────────────────────────────────────────────────────

const INITIAL_CAPTURE: CaptureSlice = {
  frameCount:       0,
  bufferHasWrapped: false,
  recordingStatus:  'idle',
  interrupted:      false,
  updates:          0,
  warnings:         [],
};

const INITIAL_UI: UISlice = {
  canvases:      [],
  canvasId:      null,
  frameRange:    null,
  frameCursor:   null,
  frame:         null,
  commandCursor: null,
};

// ─── Store ────────────────────────────────────────────────────────────────────

export const usePanelStore = create<PanelStore>()((set) => ({
  status:       'connecting',
  errorMessage: null,
  ...INITIAL_CAPTURE,
  ...INITIAL_UI,

  actions: {
    setConnected:    () => set({ status: 'connected', errorMessage: null }),
    setDisconnected: () => set({ status: 'disconnected' }),
    setConnError:    (msg) => set({ status: 'error', errorMessage: msg }),

    applySnapshot: (payload) => set((s) => ({ ...payload, updates: s.updates + 1 })),
    applyCount:    (payload) => set((s) => ({ ...payload, updates: s.updates + 1 })),
    setRecordingStatus: (recordingStatus) => set({ recordingStatus }),
    setWarnings:        (warnings) => set({ warnings }),

    // Every update re-lists the canvases; keep the old array when nothing changed, so subscribers don't re-render.
    setCanvases: (canvases) => set((s) => ({
      canvases: JSON.stringify(canvases) === JSON.stringify(s.canvases) ? s.canvases : canvases,
      canvasId: s.canvasId ?? canvases[0]?.canvasId ?? null,
    })),
    selectCanvas: (canvasId) => set({ canvasId, frameRange: null, frameCursor: null, frame: null, commandCursor: null }),
    setFrameRange:    (frameRange) => set({ frameRange }),
    setFrameCursor:   (frameCursor) => set({ frameCursor, commandCursor: null }),
    setFrame:         (frame) => set({ frame }),
    // Selecting a command pins its frame, so live mode can't swap the frame under the selection.
    setCommandCursor: (commandCursor) => set((s) => ({
      commandCursor,
      frameCursor: s.frameCursor ?? (commandCursor === null ? null : s.frame?.frame.id ?? null),
    })),

    hardReset: () => set((s) => ({ ...INITIAL_CAPTURE, ...INITIAL_UI, updates: s.updates + 1 })),
  },
}));

export const selectActions = (s: PanelStore) => s.actions;
