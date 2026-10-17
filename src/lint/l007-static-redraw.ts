import type { Rule } from './types';
import { found } from './util';

/** Frames shorter than this are too cheap for caching to matter. A starting point, not measured. */
const MIN_COMMANDS = 50;

const DOCS = 'https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas';

/** Deep equality of decoded commands (numbers, strings, arrays, ref stubs); stops at the first difference. */
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length
    && ka.every((k) => equal((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

export const l007: Rule = {
  id: 'L007',
  severity: 'info',
  title: 'static-redraw (heuristic)',
  check(frame, _meta, prev) {
    if (!prev || frame.truncated || prev.truncated) return [];
    const n = frame.commands.length;
    if (n < MIN_COMMANDS || n !== prev.commands.length) return [];
    // Same calls and arguments, nothing more: the pixels of a drawImage source or a gradient can differ.
    if (!frame.commands.every((c, i) => equal(c, prev.commands[i]))) return [];
    return [found(frame, this.id, DOCS, [0],
      `Heuristic: all ${n} commands are identical to the previous frame's. If the scene did not change, draw it once to a layered or offscreen canvas and reuse it.`)];
  },
};
