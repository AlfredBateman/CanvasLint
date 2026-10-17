/**
 * CanvasLint Content Script — ISOLATED world
 *
 * Role (PRD §6): Pure passthrough relay between the MAIN-world inject script
 * and the background service worker.
 *
 * ── Batching contract ────────────────────────────────────────────────────────
 * The inject script sends one CANVAS_COMMAND_BATCH per animation frame (≤60/s).
 * This script forwards each batch to the background over a long-lived Port
 * ('content-relay') using port.postMessage — a cheap zero-handshake write.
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
  isPageCommandBatchMessage,
  type ContentControlMessage,
  type ContentToWorkerMessage,
} from '../types/messages';

// ─── Port Management ─────────────────────────────────────────────────────────

let relayPort: chrome.runtime.Port | null = null;

function openRelayPort(): chrome.runtime.Port {
  const port = chrome.runtime.connect({ name: CONTENT_RELAY_PORT_NAME });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError; // Suppress unchecked lastError warnings
    relayPort = null;
  });
  port.onMessage.addListener((msg: ContentControlMessage) => {
    window.dispatchEvent(new CustomEvent('__canvasLint:control', { detail: { cmd: msg.payload.cmd } }));
  });
  return port;
}

/** Posts to the worker, opening the port on first use. Returns false once orphaned. */
function send(msg: ContentToWorkerMessage): boolean {
  try {
    relayPort ??= openRelayPort();
    relayPort.postMessage(msg);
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
  if (!isPageCommandBatchMessage(data)) return;

  if (data.payload.length === 0) return; // nothing to relay

  if (!send({ type: 'RELAY_COMMAND_BATCH', payload: data.payload })) {
    window.removeEventListener('message', onPageMessage);
  }
}

window.addEventListener('message', onPageMessage);

// ─── Navigation Detection ─────────────────────────────────────────────────────

// When the page navigates the inject script is destroyed, so the new page
// gets a fresh intercept. Tell the background to clear this tab's buffer —
// only if we ever sent it anything.
window.addEventListener('beforeunload', () => {
  if (!relayPort) return;
  try {
    relayPort.postMessage({
      type: 'PAGE_NAVIGATED',
      payload: { tabId: 0, newUrl: location.href }, // background uses sender.tab.id
    } satisfies ContentToWorkerMessage);
  } catch { /* port may already be gone */ }
});

// ─── Proxy Injection ─────────────────────────────────────────────────────────

let hasInjected = false;

function injectProxyScript() {
  if (hasInjected) return;
  hasInjected = true;

  const script = document.createElement('script');
  script.src = chrome.runtime.getURL('inject/index.js');
  script.onload = () => script.remove();
  (document.head || document.documentElement).appendChild(script);
  console.debug('[CanvasLint:Content] Detected canvas element. Proxy injected.');
}

function checkForCanvas() {
  if (document.querySelector('canvas')) {
    injectProxyScript();
    return;
  }

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.addedNodes) {
        for (const n of Array.from(m.addedNodes)) {
          if (n.nodeName === 'CANVAS') {
            injectProxyScript();
            observer.disconnect();
            return;
          }
          if (n instanceof HTMLElement && n.querySelector('canvas')) {
            injectProxyScript();
            observer.disconnect();
            return;
          }
        }
      }
    }
  });

  observer.observe(document.documentElement, { childList: true, subtree: true });
}

// ─── Bootstrap ───────────────────────────────────────────────────────────────

checkForCanvas();
