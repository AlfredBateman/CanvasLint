import type { Rule } from './types';
import { found, methodOf } from './util';

/** save() calls still open when the frame ends before it is reported. */
const MAX_OPEN_AT_END = 0;

const DOCS = 'https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/save';

export const l003: Rule = {
  id: 'L003',
  severity: 'error',
  title: 'unbalanced-save-restore',
  check(frame) {
    const open: number[] = []; // indices of save() calls not yet restored
    const stray: number[] = []; // restore() at depth 0: it does nothing
    frame.commands.forEach((c, i) => {
      const m = methodOf(c);
      if (m === 'save') open.push(i);
      else if (m === 'restore') { if (open.pop() === undefined) stray.push(i); }
      else if (m === 'reset') open.length = 0; // reset() empties the state stack
    });

    const out = [];
    if (stray.length) {
      out.push(found(frame, this.id, DOCS, stray,
        `restore() at depth 0, ${stray.length}× in this frame: nothing was saved, so it does nothing.`));
    }
    // A truncated frame is cut at the history's byte cap, so its end says nothing about the page.
    if (open.length > MAX_OPEN_AT_END && !frame.truncated) {
      out.push(found(frame, this.id, DOCS, open,
        `${open.length} save() call${open.length > 1 ? 's' : ''} never restored: the frame ends with them still on the state stack, which grows every frame.`));
    }
    return out;
  },
};
