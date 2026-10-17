/**
 * useFrames.ts
 *
 * Keeps the store's canvases, frame range and loaded frame in step with the
 * worker, one request at a time:
 *   snapshot / WORKER_COUNT → LIST_CANVASES, LIST_FRAMES(selected canvas)
 *   frame cursor (or the newest frame in live mode) → GET_FRAME, again on
 *   every update while it is the canvas's newest frame
 * Answers that arrive after a newer request was started are dropped.
 */

import { useEffect } from 'react';
import { usePanelStore, selectActions } from './usePanelStore';
import type { Request } from './useWorkerPort';

export function useFrames(request: Request): void {
  const actions     = usePanelStore(selectActions);
  const updates     = usePanelStore((s) => s.updates);
  const canvasId    = usePanelStore((s) => s.canvasId);
  const frameCursor = usePanelStore((s) => s.frameCursor);
  const lastId      = usePanelStore((s) => s.frameRange?.lastId ?? null);
  const tabId       = chrome.devtools.inspectedWindow.tabId;

  useEffect(() => {
    let stale = false;
    (async () => {
      const canvases = await request('LIST_CANVASES', { tabId });
      if (stale) return;
      actions.setCanvases(canvases);
      const selected = usePanelStore.getState().canvasId;
      if (selected === null) return;
      const range = await request('LIST_FRAMES', { tabId, canvasId: selected });
      if (!stale) actions.setFrameRange(range);
    })().catch(() => { /* port dropped; the reconnect snapshot retries */ });
    return () => { stale = true; };
  }, [updates, canvasId, tabId, request, actions]);

  const frameId = frameCursor ?? lastId;
  // Only a canvas's newest frame can still grow (an eager flush sends part of it early): refetch it on every update.
  const refresh = frameId !== null && frameId === lastId ? updates : 0;
  useEffect(() => {
    if (canvasId === null || frameId === null) { actions.setFrame(null); return; }
    let stale = false;
    request('GET_FRAME', { tabId, canvasId, frameId })
      .then((frame) => { if (!stale) actions.setFrame(frame); })
      .catch(() => { /* as above */ });
    return () => { stale = true; };
  }, [canvasId, frameId, refresh, tabId, request, actions]);
}
