/**
 * CanvasLint Background Service Worker
 *
 * Owns two long-lived Port families:
 *
 *   'content-relay'  — one per tab (top frame only), opened by the content
 *                      script on its first batch. Carries RELAY_COMMAND_BATCH /
 *                      PAGE_NAVIGATED in, and CONTROL (pause/resume/reset) out.
 *
 *   'devtools'       — one per open DevTools panel. DEVTOOLS_INIT subscribes
 *                      the port to ONE tab; it only ever receives that tab's
 *                      WORKER_SNAPSHOT / WORKER_COUNT / RECORDING_STATUS.
 *
 * All capture state is keyed by tabId, taken from port.sender.tab.id.
 *
 * ── Live count updates ───────────────────────────────────────────────────────
 * A batch marks its tab dirty; dirty tabs are flushed to their panels at most
 * every 250 ms (~4 Hz) as WORKER_COUNT, so a 60 fps page doesn't trigger 60
 * React renders per second. No timer runs while nothing is drawing.
 */

import {
  CONTENT_RELAY_PORT_NAME,
  type ContentToWorkerMessage,
  type ContentControlMessage,
  type CanvasMeta,
  type PanelToWorkerMessage,
  type WorkerToPanelMessage,
} from '../types/messages';
import {
  createCircularBuffer,
  pushToBuffer,
  drainBuffer,
  type CircularBuffer,
} from '../types/circular-buffer';
import type { CanvasCommand } from '../types/canvas-commands';
import type { RecordingStatus } from '../types/app-state';

// ─── Per-tab state ───────────────────────────────────────────────────────────

const buffers    = new Map<number, CircularBuffer<CanvasCommand>>();
const pausedTabs = new Set<number>();
const canvases   = new Map<number, CanvasMeta[]>();
/** tabId → content-relay Port */
const relayPorts = new Map<number, chrome.runtime.Port>();
/** DevTools panel Port → the tabId it inspects */
const panels     = new Map<chrome.runtime.Port, number>();

const statusOf = (tabId: number): RecordingStatus => (pausedTabs.has(tabId) ? 'paused' : 'recording');

function snapshotOf(tabId: number): WorkerToPanelMessage {
  const buffer = buffers.get(tabId);
  return {
    type: 'WORKER_SNAPSHOT',
    payload: {
      renderBlocks:     [], // no block parser yet (ledger B2)
      commandCount:     buffer?.length ?? 0,
      bufferHasWrapped: buffer?.hasWrapped ?? false,
      recordingStatus:  statusOf(tabId),
      canvases:         canvases.get(tabId) ?? [],
    },
  };
}

function post(port: chrome.runtime.Port, msg: WorkerToPanelMessage | ContentControlMessage): void {
  try { port.postMessage(msg); } catch { /* port already gone */ }
}

function postToPanels(tabId: number, msg: WorkerToPanelMessage): void {
  for (const [port, id] of panels) if (id === tabId) post(port, msg);
}

function sendControl(tabId: number, cmd: ContentControlMessage['payload']['cmd']): void {
  const port = relayPorts.get(tabId);
  if (port) post(port, { type: 'CONTROL', payload: { cmd } });
}

// ─── Throttled count updates to panels (~4 Hz) ───────────────────────────────

const COUNT_FLUSH_INTERVAL_MS = 250;
const dirtyTabs = new Set<number>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;

function markDirty(tabId: number): void {
  dirtyTabs.add(tabId);
  flushTimer ??= setTimeout(() => {
    flushTimer = undefined;
    for (const id of dirtyTabs) {
      const buffer = buffers.get(id);
      if (!buffer) continue;
      postToPanels(id, {
        type: 'WORKER_COUNT',
        payload: { commandCount: buffer.length, bufferHasWrapped: buffer.hasWrapped },
      });
    }
    dirtyTabs.clear();
  }, COUNT_FLUSH_INTERVAL_MS);
}

// ─── Ports ───────────────────────────────────────────────────────────────────

chrome.runtime.onConnect.addListener((port) => {

  // ── Content script relay ───────────────────────────────────────────────
  if (port.name === CONTENT_RELAY_PORT_NAME) {
    const tabId = port.sender?.tab?.id;
    if (tabId === undefined) { port.disconnect(); return; }

    relayPorts.set(tabId, port);
    // The page's inject script starts capturing; bring it in line with the tab.
    if (pausedTabs.has(tabId)) sendControl(tabId, 'pause');

    port.onMessage.addListener((message: ContentToWorkerMessage) => {
      if (message.type === 'PAGE_NAVIGATED') {
        // Old page's commands are meaningless on the new page — this tab only.
        buffers.delete(tabId);
        canvases.delete(tabId);
        dirtyTabs.delete(tabId);
        postToPanels(tabId, snapshotOf(tabId));
        return;
      }

      if (message.type === 'RELAY_CANVAS_META') {
        // Sent once per canvas; kept while paused and across HARD_RESET (the canvas still exists).
        canvases.set(tabId, [...(canvases.get(tabId) ?? []), message.payload]);
        return;
      }

      // Batches already in flight when Pause was clicked
      if (pausedTabs.has(tabId)) return;

      let buffer = buffers.get(tabId) ?? createCircularBuffer();
      for (const cmd of message.payload) buffer = pushToBuffer(buffer, cmd);
      buffers.set(tabId, buffer);
      markDirty(tabId);
    });

    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (relayPorts.get(tabId) === port) relayPorts.delete(tabId);
    });
    return;
  }

  // ── DevTools panel ───────────────────────────────────────────────────────
  if (port.name === 'devtools') {
    port.onMessage.addListener((message: PanelToWorkerMessage) => {
      if (message.type === 'DEVTOOLS_INIT') {
        panels.set(port, message.payload.tabId);
        post(port, snapshotOf(message.payload.tabId));
        return;
      }

      const tabId = panels.get(port);
      if (tabId === undefined) return; // not subscribed yet

      switch (message.type) {
        case 'REQUEST_COMMAND_SLICE': {
          const { startLogical, endLogical } = message.payload;
          const buffer = buffers.get(tabId);
          const commands = buffer ? drainBuffer(buffer).slice(startLogical, endLogical + 1) : [];
          post(port, { type: 'COMMAND_SLICE', payload: { commands, startLogical, endLogical } });
          break;
        }

        case 'START_RECORDING':
          pausedTabs.delete(tabId);
          postToPanels(tabId, { type: 'RECORDING_STATUS', payload: { status: 'recording' } });
          sendControl(tabId, 'resume');
          break;

        case 'PAUSE_RECORDING':
          pausedTabs.add(tabId);
          postToPanels(tabId, { type: 'RECORDING_STATUS', payload: { status: 'paused' } });
          sendControl(tabId, 'pause');
          break;

        case 'HARD_RESET':
          // Clears and keeps (or resumes) capturing: reset is not a stop.
          buffers.delete(tabId);
          dirtyTabs.delete(tabId);
          pausedTabs.delete(tabId);
          postToPanels(tabId, snapshotOf(tabId));
          sendControl(tabId, 'reset');
          break;
      }
    });

    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      panels.delete(port);
    });
  }
});
