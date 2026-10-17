/**
 * useFindings.ts
 *
 * Lints the loaded frame in the panel (never in the worker or the page) and
 * puts the findings in the store. Lazy in what it fetches: the previous frame,
 * which only L007 reads, is requested once and kept until the frame after it
 * is a different one. Only the selected frame is linted, so the timeline
 * markers cover the frames that have been selected (or followed live) so far.
 */

import { useEffect, useRef } from 'react';
import { lintFrame } from '../lint';
import type { CanvasMeta, Frame } from '../types/messages';
import { usePanelStore, selectActions } from './usePanelStore';
import type { Request } from './useWorkerPort';

/** While following the newest frame, lint at most this often: each lint also fetches the previous frame. */
const LIVE_LINT_MS = 1000;

export function useFindings(request: Request): void {
  const actions = usePanelStore(selectActions);
  const loaded  = usePanelStore((s) => s.frame);
  const meta    = usePanelStore((s) => s.canvases.find((c) => c.canvasId === s.canvasId));
  const firstId = usePanelStore((s) => s.frameRange?.firstId ?? null);
  const epoch   = usePanelStore((s) => s.epoch);
  const live    = usePanelStore((s) => s.frameCursor === null);
  const tabId   = chrome.devtools.inspectedWindow.tabId;
  // A frame is final once the next one exists, so the previous frame never changes; `epoch` guards restarted ids.
  const prevCache = useRef<{ epoch: number; frame: Frame } | null>(null);
  // What was linted last: a live update that refetched an unchanged frame is not linted again.
  const linted = useRef<{ epoch: number; meta: CanvasMeta; canvasId: number; id: number; length: number } | null>(null);

  const lastRun = useRef(0);

  useEffect(() => {
    if (!loaded || !meta) { linted.current = null; actions.setFindings(null, []); return; }
    const { frame } = loaded;
    const l = linted.current;
    if (l && l.epoch === epoch && l.meta === meta && l.canvasId === frame.canvasId && l.id === frame.id && l.length === frame.commands.length) return;
    let stale = false;
    // A pinned frame is linted at once. A live one waits out the rest of the interval; the next update re-checks, and the last one fires the timer.
    const wait = live ? Math.max(0, lastRun.current + LIVE_LINT_MS - Date.now()) : 0;
    const timer = setTimeout(() => (async () => {
      lastRun.current = Date.now();
      let prev: Frame | undefined;
      if (firstId !== null && frame.id > firstId) {
        const cached = prevCache.current;
        if (cached && cached.epoch === epoch && cached.frame.canvasId === frame.canvasId && cached.frame.id === frame.id - 1) {
          prev = cached.frame;
        } else {
          prev = (await request('GET_FRAME', { tabId, canvasId: frame.canvasId, frameId: frame.id - 1 }))?.frame;
          prevCache.current = prev ? { epoch, frame: prev } : null;
        }
      }
      if (stale) return;
      linted.current = { epoch, meta, canvasId: frame.canvasId, id: frame.id, length: frame.commands.length };
      actions.setFindings(frame.id, lintFrame(frame, meta, prev));
    })().catch(() => { /* port dropped; the reconnect snapshot reloads the frame */ }), wait);
    return () => { stale = true; clearTimeout(timer); };
  }, [loaded, meta, firstId, epoch, live, tabId, request, actions]);
}
