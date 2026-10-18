/**
 * useWorkerPort.ts
 *
 * React hook that owns the lifetime of the chrome.runtime.Port connecting the
 * DevTools panel to the background service worker ('devtools' port, Channel C).
 *
 * ── Responsibilities ─────────────────────────────────────────────────────────
 * 1. Open the port when the panel mounts, announce with DEVTOOLS_INIT.
 * 2. Dispatch every incoming WorkerToPanelMessage to the Zustand store.
 * 3. Reconnect automatically on disconnect (worker stopped or restarted).
 * 4. Expose `sendToWorker` (start/pause/reset) and `request` (LIST_CANVASES,
 *    LIST_FRAMES, GET_FRAME), which resolves with the matching REPLY.
 * 5. Ping every 20 s. Each port message resets the worker's 30 s idle timer
 *    (Chrome 114+), so the worker and its history stay alive while the panel
 *    is open (docs/DECISIONS.md).
 *
 * ── Reconnect strategy ───────────────────────────────────────────────────────
 * When the port disconnects the hook schedules a reconnect attempt at
 * increasing intervals (250 ms → 500 → 1000 → … capped at 8 s; scheduleReconnect). On reconnect it
 * sends DEVTOOLS_INIT again so the background resends a full WORKER_SNAPSHOT.
 */

import { useEffect, useRef, useCallback } from 'react';
import { usePanelStore } from './usePanelStore';
import type { PanelToWorkerMessage, Requests, WorkerToPanelMessage } from '../types/messages';

const PING_INTERVAL_MS = 20_000;
const INITIAL_RECONNECT_DELAY_MS = 250;
const MAX_RECONNECT_DELAY_MS = 8_000;

export type Request = <K extends keyof Requests>(type: K, payload: Requests[K]['req']) => Promise<Requests[K]['res']>;

interface Pending { resolve: (payload: never) => void; reject: (err: Error) => void }

export function useWorkerPort(): {
  sendToWorker: (msg: PanelToWorkerMessage) => void;
  request: Request;
} {
  const portRef            = useRef<chrome.runtime.Port | null>(null);
  const isMountedRef       = useRef(true);
  const pendingRef         = useRef(new Map<number, Pending>());
  const nextIdRef          = useRef(0);
  const retryRef           = useRef<{ delay: number; timer: ReturnType<typeof setTimeout> | null }>({ delay: INITIAL_RECONNECT_DELAY_MS, timer: null });

  /** Dials after the current delay, then doubles it (capped); no-op while one is pending. */
  const scheduleReconnect = useCallback((dial: () => void) => {
    const retry = retryRef.current;
    if (retry.timer !== null) return;
    retry.timer = setTimeout(() => {
      retry.timer = null;
      retry.delay = Math.min(retry.delay * 2, MAX_RECONNECT_DELAY_MS);
      dial();
    }, retry.delay);
  }, []);

  const actions = usePanelStore((s) => s.actions);

  // ── Message dispatcher ────────────────────────────────────────────────────

  const handleWorkerMessage = useCallback((m: WorkerToPanelMessage) => {
    switch (m.type) {
      case 'WORKER_SNAPSHOT':
        actions.setConnected();
        actions.applySnapshot(m.payload);
        break;

      case 'WORKER_COUNT':
        actions.applyCount(m.payload);
        break;

      case 'RECORDING_STATUS':
        actions.setRecordingStatus(m.payload.status);
        break;

      case 'REPLY': {
        const pending = pendingRef.current.get(m.id);
        pendingRef.current.delete(m.id);
        pending?.resolve(m.payload as never);
        break;
      }

      default:
        // Exhaustiveness guard — log and ignore
        console.warn('[CanvasLint:Panel] Unknown worker message:', (m as { type: string }).type);
    }
  }, [actions]);

  /** In-flight requests die with the port; the reconnect snapshot triggers fresh ones. */
  const rejectPending = useCallback(() => {
    for (const p of pendingRef.current.values()) p.reject(new Error('port disconnected'));
    pendingRef.current.clear();
  }, []);

  // ── Port lifecycle ────────────────────────────────────────────────────────

  const openPort = useCallback(() => {
    if (!isMountedRef.current) return;

    try {
      const port = chrome.runtime.connect({ name: 'devtools' });
      portRef.current = port;
      retryRef.current.delay = INITIAL_RECONNECT_DELAY_MS; // reset back-off on success

      port.onMessage.addListener(handleWorkerMessage);

      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError; // Suppress unchecked lastError warnings
        portRef.current = null;
        rejectPending();
        actions.setDisconnected();

        if (isMountedRef.current) {
          scheduleReconnect(openPort);
        }
      });

      // Announce which tab we're inspecting
      port.postMessage({
        type:    'DEVTOOLS_INIT',
        payload: { tabId: chrome.devtools.inspectedWindow.tabId },
      } satisfies PanelToWorkerMessage);

      console.debug('[CanvasLint:Panel] Port opened, DEVTOOLS_INIT sent.');
    } catch (err) {
      actions.setConnError(`Failed to open port: ${(err as Error).message}`);
      scheduleReconnect(openPort);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handleWorkerMessage, actions, scheduleReconnect]);

  // ── Stable send helpers ───────────────────────────────────────────────────

  /**
   * Sends a message to the background worker.
   * Safe to call even if the port is temporarily disconnected — the message
   * is silently dropped and the reconnect brings a fresh WORKER_SNAPSHOT.
   */
  const sendToWorker = useCallback((msg: PanelToWorkerMessage) => {
    if (!portRef.current) {
      console.warn('[CanvasLint:Panel] sendToWorker called while disconnected:', msg.type);
      return;
    }
    try {
      portRef.current.postMessage(msg);
    } catch (err) {
      console.warn('[CanvasLint:Panel] postMessage failed:', err);
      portRef.current = null;
      rejectPending();
      actions.setDisconnected();
      scheduleReconnect(openPort);
    }
  }, [actions, openPort, scheduleReconnect, rejectPending]);

  const request = useCallback(<K extends keyof Requests>(type: K, payload: Requests[K]['req']) =>
    new Promise<Requests[K]['res']>((resolve, reject) => {
      if (!portRef.current) { reject(new Error('port disconnected')); return; }
      const id = nextIdRef.current++;
      pendingRef.current.set(id, { resolve: resolve as (p: never) => void, reject });
      sendToWorker({ type, id, payload } as PanelToWorkerMessage);
    }), [sendToWorker]) as Request;

  useEffect(() => {
    const retry = retryRef.current;
    isMountedRef.current = true;
    openPort();
    const ping = setInterval(() => {
      try { portRef.current?.postMessage({ type: 'PING' } satisfies PanelToWorkerMessage); } catch { /* reconnect handles it */ }
    }, PING_INTERVAL_MS);

    return () => {
      isMountedRef.current = false;
      clearInterval(ping);
      clearTimeout(retry.timer ?? undefined);
      retry.timer = null;
      rejectPending();
      portRef.current?.disconnect();
      portRef.current = null;
    };
  }, [openPort, rejectPending]);

  return { sendToWorker, request };
}
