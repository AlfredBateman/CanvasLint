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

import { RULES, type Finding, type Severity } from '../lint';
import type { StateSnapshot } from './contextState';
import type { ConnectionStatus, RecordingStatus } from '../types/app-state';
import type { ReplayIssue } from './replayEngine';
import type { CanvasMeta, Requests } from '../types/messages';
import { OFFLINE_ID } from './offline';

export type LoadedFrame = NonNullable<Requests['GET_FRAME']['res']>;
export type FrameRange  = NonNullable<Requests['LIST_FRAMES']['res']>;

/** What linting a frame found: how many findings, and the most severe one (the timeline marker's colour). */
export interface FrameLint { count: number; worst: Severity }

const SEVERITY_RANK: Record<Severity, number> = { info: 0, warning: 1, error: 2 };
const RULE_SEVERITY = new Map(RULES.map((r) => [r.id, r.severity]));
const worstOf = (findings: Finding[]): Severity =>
  findings.reduce<Severity>((worst, f) => {
    const s = RULE_SEVERITY.get(f.ruleId) ?? 'info';
    return SEVERITY_RANK[s] > SEVERITY_RANK[worst] ? s : worst;
  }, 'info');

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
  /** Bumped by every snapshot and reset: frame ids may restart after one. */
  epoch:            number;
  /** Issues from the latest replay. */
  warnings:         ReplayIssue[];
}

export interface UISlice {
  canvases:      CanvasMeta[];
  canvasId:      number | null;
  frameRange:    FrameRange | null;
  frameCursor:   number | null;
  frame:         LoadedFrame | null;
  commandCursor: number | null;
  /** Lint findings of the loaded frame. */
  findings:      Finding[];
  /** Findings per frame id, for the frames of this canvas linted so far (the timeline markers). */
  lintedFrames:  Record<number, FrameLint>;
  /** Context state after the selected command (`index`) and the one before it; set by the replay. */
  inspected:     { index: number; state: StateSnapshot; prev: StateSnapshot | null } | null;
}

/** The imported recording, if any (its data is in ./offline.ts). Not reset by hardReset: Reset is for live capture. */
export interface OfflineSlice {
  offline: { name: string; droppedAssets: number } | null;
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
  setWarnings:        (w: ReplayIssue[]) => void;

  /** Also selects the first canvas when none is selected. */
  setCanvases:      (canvases: CanvasMeta[]) => void;
  selectCanvas:     (canvasId: number) => void;
  /** Shows the imported recording's canvas, or (null) goes back to the live canvases. */
  setOffline:       (offline: OfflineSlice['offline']) => void;
  setFrameRange:    (range: FrameRange | null) => void;
  setFrameCursor:   (frameId: number | null) => void;
  setFrame:         (frame: LoadedFrame | null) => void;
  setCommandCursor: (index: number | null) => void;
  /** `frameId` null: no frame is loaded. */
  setFindings:      (frameId: number | null, findings: Finding[]) => void;
  setInspected:     (inspected: UISlice['inspected']) => void;

  /** Clears all capture + UI state (the worker is told separately). */
  hardReset: () => void;
}

export type PanelStore = ConnectionSlice & CaptureSlice & UISlice & OfflineSlice & {
  actions: PanelActions;
};

// ─── Initial values ───────────────────────────────────────────────────────────

const INITIAL_CAPTURE: CaptureSlice = {
  frameCount:       0,
  bufferHasWrapped: false,
  recordingStatus:  'idle',
  interrupted:      false,
  updates:          0,
  epoch:            0,
  warnings:         [],
};

const INITIAL_UI: UISlice = {
  canvases:      [],
  canvasId:      null,
  frameRange:    null,
  frameCursor:   null,
  frame:         null,
  commandCursor: null,
  findings:      [],
  lintedFrames:  {},
  inspected:     null,
};

/** What changing the selected canvas clears. */
const NO_FRAME = (): Partial<UISlice> => ({ frameRange: null, frameCursor: null, frame: null, commandCursor: null, findings: [], lintedFrames: {}, inspected: null });

// ─── Store ────────────────────────────────────────────────────────────────────

export const usePanelStore = create<PanelStore>()((set) => ({
  status:       'connecting',
  errorMessage: null,
  offline:      null,
  ...INITIAL_CAPTURE,
  ...INITIAL_UI,

  actions: {
    setConnected:    () => set({ status: 'connected', errorMessage: null }),
    setDisconnected: () => set({ status: 'disconnected' }),
    setConnError:    (msg) => set({ status: 'error', errorMessage: msg }),

    applySnapshot: (payload) => set((s) => ({ ...payload, updates: s.updates + 1, epoch: s.epoch + 1 })),
    applyCount:    (payload) => set((s) => ({ ...payload, updates: s.updates + 1 })),
    setRecordingStatus: (recordingStatus) => set({ recordingStatus }),
    setWarnings:        (warnings) => set({ warnings }),

    // Every update re-lists the canvases; keep the old array when nothing changed, so subscribers don't re-render.
    setCanvases: (canvases) => set((s) => ({
      canvases: JSON.stringify(canvases) === JSON.stringify(s.canvases) ? s.canvases : canvases,
      canvasId: s.canvasId ?? canvases[0]?.canvasId ?? null,
    })),
    selectCanvas: (canvasId) => set({ canvasId, ...NO_FRAME() }),
    // canvasId null: the next canvas list selects the first live canvas.
    setOffline:   (offline) => set({ offline, canvasId: offline ? OFFLINE_ID : null, ...NO_FRAME() }),
    setFrameRange:    (frameRange) => set({ frameRange }),
    setFrameCursor:   (frameCursor) => set({ frameCursor, commandCursor: null }),
    setFrame:         (frame) => set({ frame }),
    // Selecting a command pins its frame, so live mode can't swap the frame under the selection.
    setCommandCursor: (commandCursor) => set((s) => ({
      commandCursor,
      frameCursor: s.frameCursor ?? (commandCursor === null ? null : s.frame?.frame.id ?? null),
    })),

    // The live frame is re-linted on every update: keep the old objects when nothing changed, so subscribers don't re-render.
    setFindings: (frameId, findings) => set((s) => {
      const same = findings.length === s.findings.length
        && findings.every((f, i) => f.ruleId === s.findings[i].ruleId && f.frameId === s.findings[i].frameId
          && f.message === s.findings[i].message && f.commandIndices.length === s.findings[i].commandIndices.length);
      const counted = frameId === null || s.lintedFrames[frameId]?.count === findings.length;
      if (same && counted) return s;
      return {
        findings: same ? s.findings : findings,
        lintedFrames: counted || frameId === null ? s.lintedFrames : { ...s.lintedFrames, [frameId]: { count: findings.length, worst: worstOf(findings) } },
      };
    }),

    // The replay returns the same snapshot objects while nothing moved (live updates): keep the state, so the inspector doesn't re-render.
    setInspected: (inspected) => set((s) => {
      const o = s.inspected;
      return o && inspected && o.index === inspected.index && o.state === inspected.state && o.prev === inspected.prev ? s : { inspected };
    }),

    hardReset: () => set((s) => ({ ...INITIAL_CAPTURE, ...INITIAL_UI, updates: s.updates + 1, epoch: s.epoch + 1 })),
  },
}));

export const selectActions = (s: PanelStore) => s.actions;
