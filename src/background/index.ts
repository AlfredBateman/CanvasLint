/**
 * CanvasLint Background Service Worker
 *
 * Owns two long-lived Port families:
 *
 *   'content-relay'  — one per tab (top frame only), opened by the content
 *                      script on its first batch, or when asked (CONNECT, sent
 *                      as a one-off message when a panel subscribes to a tab
 *                      without one). Carries PAGE_HELLO / RELAY_COMMAND_BATCH /
 *                      PAGE_NAVIGATED in, and CONTROL (pause/resume/reset) out.
 *
 *   'devtools'       — one per open DevTools panel. DEVTOOLS_INIT subscribes
 *                      the port to ONE tab; it only ever receives that tab's
 *                      WORKER_SNAPSHOT / WORKER_COUNT / RECORDING_STATUS, and
 *                      REPLYs to its LIST_CANVASES / LIST_FRAMES / GET_FRAME.
 *
 * All capture state is keyed by tabId, taken from port.sender.tab.id. Each tab's
 * frames live in a bounded History (./history.ts).
 *
 * ── Live count updates ───────────────────────────────────────────────────────
 * A batch marks its tab dirty; dirty tabs are flushed to their panels at most
 * every 250 ms (~4 Hz) as WORKER_COUNT, so a 60 fps page doesn't trigger 60
 * React renders per second. No timer runs while nothing is drawing.
 *
 * ── Worker restarts ──────────────────────────────────────────────────────────
 * History lives only in this worker's memory (docs/DECISIONS.md). The ids of
 * tabs that have history, and every tab's CanvasMeta (sent once per canvas, so
 * a new worker would never see it again), are mirrored to chrome.storage.session,
 * which outlives the worker. A restarted worker reads them back and reports
 * those tabs as `interrupted` until they are reset or navigate.
 *
 * Canvases are kept per tab for one page load (PAGE_HELLO's `pageId`). A port
 * that opens with another pageId is a new page: the tab is cleared, even when
 * the worker restarted in between and never got the old page's PAGE_NAVIGATED.
 */

import {
  CONTENT_RELAY_PORT_NAME,
  type ContentToWorkerMessage,
  type ContentConnectMessage,
  type ContentControlMessage,
  type CanvasMeta,
  type PanelToWorkerMessage,
  type RequestMessage,
  type WorkerToPanelMessage,
} from '../types/messages';
import { History } from './history';
import { checkBatch } from '../types/batch';
import { metaOf } from '../types/recording';
import type { RecordingStatus } from '../types/app-state';

// ─── Per-tab state ───────────────────────────────────────────────────────────

const histories  = new Map<number, History>();
const pausedTabs = new Set<number>();
/** tabId → the page load being captured and its canvases, one entry per canvasId */
const pages      = new Map<number, { pageId: string; canvases: CanvasMeta[] }>();
/** Tabs whose history a previous worker instance held and lost. */
const interrupted = new Set<number>();
/** tabId → content-relay Port */
const relayPorts = new Map<number, chrome.runtime.Port>();
/** DevTools panel Port → the tabId it inspects */
const panels     = new Map<chrome.runtime.Port, number>();

/** tabId → invalid commands, batches and canvas descriptions dropped (S5) */
const dropped    = new Map<number, number>();
const drop = (tabId: number, n = 1) => dropped.set(tabId, (dropped.get(tabId) ?? 0) + n);

// ─── What a page may send (S5) ───────────────────────────────────────────────

/**
 * Method names the inject script records: the 2D context prototypes' methods and
 * `set:` setters. The worker has the OffscreenCanvas context's prototype (the same
 * names as in the page, checked in Chromium 156); drawFocusIfNeeded is the one
 * name only the HTML canvas context has.
 * ponytail: a method a later Chrome adds to the HTML context only is dropped; add it here.
 */
const KNOWN_METHODS: ReadonlySet<string> = (() => {
  const names = new Set(['drawFocusIfNeeded']);
  const proto = globalThis.OffscreenCanvasRenderingContext2D?.prototype ?? {};
  for (const name of Object.getOwnPropertyNames(proto)) {
    const d = Object.getOwnPropertyDescriptor(proto, name)!;
    if (typeof d.value === 'function' && name !== 'constructor') names.add(name);
    else if (d.set) names.add(`set:${name}`);
  }
  return names;
})();

/** Batches per tab per second. A page sends one per animation frame, plus one per 4,096 commands. */
const MAX_BATCHES_PER_S = 1000;
const rates = new Map<number, { second: number; batches: number }>();

function overRate(tabId: number): boolean {
  const second = Math.floor(Date.now() / 1000);
  const r = rates.get(tabId);
  if (!r || r.second !== second) { rates.set(tabId, { second, batches: 1 }); return false; }
  return ++r.batches > MAX_BATCHES_PER_S;
}

const statusOf = (tabId: number): RecordingStatus => (pausedTabs.has(tabId) ? 'paused' : 'recording');

// ─── Restart detection (chrome.storage.session) ──────────────────────────────

const STATE_KEY = 'capture';

interface Persisted {
  /** Tabs with history, or with history a previous worker lost. */
  tabs:  number[];
  pages: [tabId: number, page: { pageId: string; canvases: CanvasMeta[] }][];
}

/** Message handling waits for this, so a snapshot never reports a lost tab as fine. */
const booted: Promise<void> = chrome.storage.session.get(STATE_KEY)
  .then((stored) => {
    const saved = stored[STATE_KEY] as Persisted | undefined;
    for (const id of saved?.tabs ?? []) interrupted.add(id);
    for (const [id, page] of saved?.pages ?? []) pages.set(id, page);
  })
  .catch(() => { /* nothing saved: nothing to report */ });

/**
 * Called when a tab gains or loses history, or a canvas appears; not per batch.
 * ponytail: one write per new canvas; coalesce if a page creating canvases every frame shows up.
 */
function persist(): void {
  const value: Persisted = {
    tabs:  [...new Set([...histories.keys(), ...interrupted])],
    pages: [...pages],
  };
  chrome.storage.session.set({ [STATE_KEY]: value }).catch(() => { /* best effort */ });
}

/** Drops a tab's history (reset). `forget` also drops its canvases (navigation, tab closed). */
function clearTab(tabId: number, forget = false): void {
  histories.delete(tabId);
  interrupted.delete(tabId);
  dirtyTabs.delete(tabId);
  dropped.delete(tabId);
  if (forget) pages.delete(tabId);
  persist();
}

function snapshotOf(tabId: number): WorkerToPanelMessage {
  const history = histories.get(tabId);
  return {
    type: 'WORKER_SNAPSHOT',
    payload: {
      frameCount:       history?.frameCount ?? 0,
      bufferHasWrapped: history?.evicted ?? false,
      recordingStatus:  statusOf(tabId),
      interrupted:      interrupted.has(tabId),
      dropped:          dropped.get(tabId) ?? 0,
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

function answer(msg: RequestMessage): unknown {
  const { tabId } = msg.payload;
  switch (msg.type) {
    case 'LIST_CANVASES': return pages.get(tabId)?.canvases ?? [];
    case 'LIST_FRAMES':   return histories.get(tabId)?.listFrames(msg.payload.canvasId) ?? null;
    case 'GET_FRAME':     return histories.get(tabId)?.getFrame(msg.payload.canvasId, msg.payload.frameId) ?? null;
    case 'GET_RECORDING': return histories.get(tabId)?.getRecording(msg.payload.canvasId) ?? null;
  }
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
      const history = histories.get(id);
      if (!history) continue;
      postToPanels(id, {
        type: 'WORKER_COUNT',
        payload: { frameCount: history.frameCount, bufferHasWrapped: history.evicted },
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

    port.onMessage.addListener((message: ContentToWorkerMessage) => void booted.then(() => {
      try { onRelayMessage(tabId, message); } catch (err) { drop(tabId); console.warn('[CanvasLint] dropped a relay message', err); }
    }));

    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (relayPorts.get(tabId) === port) relayPorts.delete(tabId);
    });
    return;
  }

  // ── DevTools panel ───────────────────────────────────────────────────────
  if (port.name === 'devtools') {
    port.onMessage.addListener((message: PanelToWorkerMessage) => void booted.then(() => onPanelMessage(port, message)));

    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      panels.delete(port);
    });
  }
});

/**
 * PAGE_HELLO comes from the content script. Batches and CANVAS_META come from the
 * page through it, and any script on the page can post them: they are checked here.
 */
function onRelayMessage(tabId: number, message: ContentToWorkerMessage): void {
  if (message.type === 'PAGE_HELLO') {
    const { pageId, paused } = message.payload;
    // The page is the source of truth for its capture state; a page never told yet takes the tab's.
    if (paused === null) {
      if (pausedTabs.has(tabId)) sendControl(tabId, 'pause');
    } else if (paused !== pausedTabs.has(tabId)) {
      if (paused) pausedTabs.add(tabId); else pausedTabs.delete(tabId);
      postToPanels(tabId, { type: 'RECORDING_STATUS', payload: { status: statusOf(tabId) } });
    }
    if (pages.get(tabId)?.pageId === pageId) return; // the same page, reconnecting
    clearTab(tabId, true); // also drops `interrupted`: nothing of this page was lost
    pages.set(tabId, { pageId, canvases: [] });
    persist();
    postToPanels(tabId, snapshotOf(tabId));
    return;
  }

  if (message.type === 'PAGE_NAVIGATED') {
    // Old page's commands are meaningless on the new page — this tab only.
    clearTab(tabId, true);
    postToPanels(tabId, snapshotOf(tabId));
    return;
  }

  if (message.type === 'RELAY_CANVAS_META') {
    // Sent once per canvas; kept while paused and across HARD_RESET (the canvas still exists).
    const page = pages.get(tabId);
    if (!page) return; // PAGE_HELLO comes first on every port
    let meta: CanvasMeta;
    try { meta = metaOf(message.payload); } catch { drop(tabId); return; } // e.g. a forged 10⁹-pixel canvas
    page.canvases = [...page.canvases.filter((c) => c.canvasId !== meta.canvasId), meta];
    persist();
    return;
  }

  // Batches already in flight when Pause was clicked
  if (pausedTabs.has(tabId)) return;

  const batch = overRate(tabId) ? null : checkBatch(message.payload, KNOWN_METHODS);
  if (!batch) { drop(tabId); return; }
  if (batch.dropped) drop(tabId, batch.dropped);
  if (batch.chunks.size === 0) return;

  let history = histories.get(tabId);
  if (!history) {
    histories.set(tabId, history = new History());
    persist();
  }
  history.push(batch);
  markDirty(tabId);
}

function onPanelMessage(port: chrome.runtime.Port, message: PanelToWorkerMessage): void {
  if (message.type === 'DEVTOOLS_INIT') {
    const { tabId } = message.payload;
    panels.set(port, tabId);
    post(port, snapshotOf(tabId));
    // No port to the page (e.g. a paused page after a restart): ask it to dial, so it reports its state and CONTROL can reach it.
    if (!relayPorts.has(tabId)) {
      chrome.tabs.sendMessage(tabId, { type: 'CONNECT' } satisfies ContentConnectMessage).catch(() => { /* no content script there */ });
    }
    return;
  }

  const tabId = panels.get(port);
  if (tabId === undefined) return; // not subscribed yet

  switch (message.type) {
    case 'PING':
      break; // arriving at all is the point: it resets the idle timer

    case 'LIST_CANVASES':
    case 'LIST_FRAMES':
    case 'GET_FRAME':
    case 'GET_RECORDING':
      post(port, { type: 'REPLY', id: message.id, payload: answer(message) });
      break;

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
      clearTab(tabId);
      pausedTabs.delete(tabId);
      postToPanels(tabId, snapshotOf(tabId));
      sendControl(tabId, 'reset');
      break;
  }
}

// Closed tabs never navigate, so their history would otherwise stay until the worker stops.
chrome.tabs.onRemoved.addListener((tabId) => void booted.then(() => {
  clearTab(tabId, true);
  pausedTabs.delete(tabId);
  rates.delete(tabId);
}));
