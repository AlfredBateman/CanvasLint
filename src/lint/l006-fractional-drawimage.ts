import type { Rule } from './types';
import { argsOf, found, methodOf } from './util';

/** How far from a whole number a destination coordinate may be and still count as an integer. */
const EPSILON = 1e-6;

const DOCS = 'https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas';

/** Index of dx in each drawImage overload's args (dy follows). */
const DEST_AT: Record<string, number> = { 'drawImage:3': 1, 'drawImage:5': 1, 'drawImage:9': 5 };

const fractional = (v: unknown): boolean => typeof v === 'number' && Math.abs(v - Math.round(v)) > EPSILON;

export const l006: Rule = {
  id: 'L006',
  severity: 'info',
  title: 'fractional-drawimage',
  check(frame) {
    const hits: number[] = [];
    frame.commands.forEach((c, i) => {
      const at = DEST_AT[methodOf(c)];
      if (at === undefined) return;
      const args = argsOf(c);
      if (fractional(args[at]) || fractional(args[at + 1])) hits.push(i);
    });
    if (!hits.length) return [];
    return [found(frame, this.id, DOCS, hits,
      `${hits.length} drawImage call${hits.length > 1 ? 's' : ''} with a non-integer destination x or y: the browser resamples the image to draw it between pixels. Round the coordinates if the motion does not need sub-pixel precision.`)];
  },
};
