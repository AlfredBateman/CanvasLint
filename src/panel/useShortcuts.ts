/**
 * useShortcuts.ts
 *
 * Panel-wide keys (listed in the footer hint of PanelApp):
 *   ←/→            one command back / forward in the loaded frame
 *   Shift+←/→      one frame back / forward (onto the newest frame = live)
 *   Home/End       oldest frame / live edge
 *   Space          pause / resume capture
 *
 * A key is left alone when whatever has focus uses it itself: text entry and
 * <select> (all keys), buttons, links and <summary> (Space), the command slider
 * (Home/End), and anything whose own handler already called preventDefault
 * (splitters, tabs, the command list's ↑/↓). Modified keys (Ctrl/Alt/Meta) are
 * never taken. A focused range input is taken over on purpose: native arrows
 * would step by a different unit than the footer says.
 */

import { useEffect, useRef } from 'react';
import { usePanelStore } from './usePanelStore';

const TYPING = 'input:not([type=range], [type=checkbox], [type=radio], [type=button], [type=file]), textarea, select, [contenteditable]';
const OWNS_SPACE = 'button, summary, a[href], [role=tab]';

/** Moves the command cursor by `dir` within the loaded frame (a number from the start: the last command is selected, not "whole frame"). */
export function stepCommand(dir: 1 | -1): void {
  const { frame, commandCursor, actions } = usePanelStore.getState();
  const n = frame?.frame.commands.length ?? 0;
  if (n === 0) return;
  actions.setCommandCursor(Math.min(Math.max((commandCursor ?? n - 1) + dir, 0), n - 1));
}

function stepFrame(dir: 1 | -1): void {
  const { frameRange: r, frameCursor, actions } = usePanelStore.getState();
  if (!r) return;
  const next = Math.min(Math.max((frameCursor ?? r.lastId) + dir, r.firstId), r.lastId);
  actions.setFrameCursor(next >= r.lastId ? null : next);
}

function jumpFrame(end: boolean): void {
  const { frameRange: r, actions } = usePanelStore.getState();
  if (r) actions.setFrameCursor(end || r.firstId >= r.lastId ? null : r.firstId);
}

export function useShortcuts(toggleRecording: () => void): void {
  const toggle = useRef(toggleRecording);
  useEffect(() => { toggle.current = toggleRecording; });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest(TYPING)) return;
      switch (e.key) {
        case ' ':
          if (e.repeat || t?.closest(OWNS_SPACE)) return;
          toggle.current();
          break;
        case 'ArrowLeft':
        case 'ArrowRight': {
          const dir = e.key === 'ArrowRight' ? 1 : -1;
          if (e.shiftKey) stepFrame(dir); else stepCommand(dir);
          break;
        }
        case 'Home':
        case 'End':
          if (t?.closest('[data-command-slider]')) return; // its native Home/End are first/last command
          jumpFrame(e.key === 'End');
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
