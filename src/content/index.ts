/**
 * CanvasLint Content Script — ISOLATED world
 *
 * Role (PRD §6): Pure passthrough relay between the MAIN-world inject script
 * and the background service worker. Both are manifest content scripts at
 * document_start (this one first), so the listener exists before any page
 * script can draw.
 *
 * ── Batching contract ────────────────────────────────────────────────────────
 * The inject script sends one CANVAS_COMMAND_BATCH per animation frame (one per
 * display refresh, so above 60/s on faster displays), plus one per 4,096 commands.
 * This script forwards each batch to the background over a long-lived Port
 * ('content-relay') using port.postMessage — a cheap zero-handshake write.
 * CANVAS_META (once per canvas, just before its first batch) goes the same way.
 *
 * Why Port and not chrome.runtime.sendMessage?
 *   sendMessage opens a new IPC channel, waits for a response handshake, then
 *   tears it down — roughly 0.5–2 ms overhead per call. At 60 batches/s that
 *   adds 30–120 ms of pure IPC overhead per second, and the response callback
 *   holds a JS execution slot open the entire time.
 *   A Port.postMessage is fire-and-forget on an already-open pipe: effectively
 *   zero overhead beyond structured-clone of the payload.
 *
 * ── Port lifecycle ───────────────────────────────────────────────────────────
 *   1. No port is opened until the first batch arrives, so pages that never
 *      touch a 2D canvas never wake or hold the service worker.
 *   2. If the port drops (worker idle-killed), the next batch re-dials.
 *      connect() is synchronous and queues messages, so nothing is buffered here.
 *      Every new port starts with PAGE_HELLO: this page load's id and its
 *      capture state, which the worker adopts. A paused page sends no batch,
 *      so a restarted worker asks it to dial (CONNECT) when a panel subscribes.
 *   3. After an extension reload this script is orphaned (chrome.runtime.id is
 *      gone, connect() throws): it unhooks itself and stays silent.
 *
 * ── Control surface ──────────────────────────────────────────────────────────
 * The worker sends CONTROL (pause/resume/reset) back over the relay port. It is
 * forwarded as a CustomEvent on window to toggle isCapturing inside the
 * MAIN-world inject script (the only safe cross-world channel).
 */

import {
  CONTENT_RELAY_PORT_NAME,
  isPageMessage,
  type ContentConnectMessage,
  type ContentControlMessage,
  type ContentToWorkerMessage,
} from '../types/messages';

// ─── Port Management ─────────────────────────────────────────────────────────

let relayPort: chrome.runtime.Port | null = null;

/** This page load's id (not crypto.randomUUID: that needs a secure context). */
const PAGE_ID = `${performance.timeOrigin}-${Math.random()}`;

/** The inject script's capture state as last set through here (CONTROL is its only switch); null before the first. */
let paused: boolean | null = null;

function openRelayPort(): chrome.runtime.Port {
  const port = chrome.runtime.connect({ name: CONTENT_RELAY_PORT_NAME });
  port.postMessage({ type: 'PAGE_HELLO', payload: { pageId: PAGE_ID, paused } } satisfies ContentToWorkerMessage);
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError; // Suppress unchecked lastError warnings
    relayPort = null;
  });
  port.onMessage.addListener((msg: ContentControlMessage) => {
    paused = msg.payload.cmd === 'pause';
    window.dispatchEvent(new CustomEvent('__canvasLint:control', { detail: { cmd: msg.payload.cmd } }));
  });
  return port;
}

/** Posts to the worker (or, without `msg`, just opens the port), opening it on first use. Returns false once orphaned. */
function send(msg?: ContentToWorkerMessage): boolean {
  try {
    relayPort ??= openRelayPort();
    if (msg) relayPort.postMessage(msg);
    return true;
  } catch {
    // Port died between onDisconnect and here: drop it, the next batch re-dials.
    relayPort = null;
    // Orphaned by an extension reload: stop for good.
    return chrome.runtime?.id !== undefined;
  }
}

// ─── Window Message Listener ─────────────────────────────────────────────────

function onPageMessage(event: MessageEvent): void {
  // Security: only accept messages from our own frame
  if (event.source !== window) return;

  const data = event.data as unknown;
  if (!isPageMessage(data)) return;

  const msg: ContentToWorkerMessage = data.type === 'CANVAS_META'
    ? { type: 'RELAY_CANVAS_META', payload: data.payload }
    : { type: 'RELAY_COMMAND_BATCH', payload: data.payload };
  if (!send(msg)) {
    window.removeEventListener('message', onPageMessage);
  }
}

window.addEventListener('message', onPageMessage);

// The worker asks for a port when a panel subscribes and this page has none.
chrome.runtime.onMessage.addListener((msg: ContentConnectMessage) => {
  if (msg?.type === 'CONNECT') send();
});

// ─── Navigation Detection ─────────────────────────────────────────────────────

// When the page navigates the inject script is destroyed, so the new page
// gets a fresh intercept. Tell the background to clear this tab's buffer —
// only if we ever sent it anything.
window.addEventListener('beforeunload', () => {
  if (!relayPort) return;
  try {
    relayPort.postMessage({ type: 'PAGE_NAVIGATED' } satisfies ContentToWorkerMessage); // the worker uses sender.tab.id
  } catch { /* port may already be gone */ }
});
