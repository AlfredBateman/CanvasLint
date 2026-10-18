import type { Rule } from './types';
import { PAINT, found, methodOf, valueOf } from './util';

/** Draw calls made with shadowBlur > 0 in one frame before it counts as a hot path. Not measured. */
const MIN_SHADOWED_DRAWS = 100;

const DOCS = 'https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas';

/** clearRect and putImageData ignore shadows. */
const SHADOWED = new Set([...PAINT].filter((m) => m !== 'clearRect' && m !== 'putImageData'));

export const l005: Rule = {
  id: 'L005',
  severity: 'warning',
  title: 'shadow-in-hot-path',
  check(frame) {
    let blur = 0;
    const saved: number[] = [];
    let enabledAt = -1;
    const draws: number[] = [];
    frame.commands.forEach((c, i) => {
      const m = methodOf(c);
      if (m === 'set:shadowBlur') {
        const v = valueOf(c);
        if (typeof v === 'number' && v >= 0) { // the browser ignores negative and NaN values
          if (v > 0 && blur === 0) enabledAt = i;
          blur = v;
        }
      } else if (m === 'save') saved.push(blur);
      else if (m === 'restore') blur = saved.pop() ?? blur;
      else if (m === 'reset') { blur = 0; saved.length = 0; }
      else if (blur > 0 && SHADOWED.has(m)) draws.push(i);
      // ponytail: shadowColor and the offsets are not checked (the default color is transparent); add if this over-reports.
    });
    if (draws.length < MIN_SHADOWED_DRAWS) return [];
    return [found(frame, this.id, DOCS, draws,
      `${draws.length} draw calls ran with shadowBlur > 0 (enabled at command #${enabledAt}). Blurred shadows are costly per draw call; draw the shadowed shapes once to an offscreen canvas, or drop the blur.`)];
  },
};
