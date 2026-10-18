import type { Rule } from './types';
import { PAINT, found, methodOf, valueOf } from './util';

/** Redundant assignments of one property in a frame before it is reported. */
const MIN_REDUNDANT_SETS = 1;

const DOCS = 'https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas';

export const l002: Rule = {
  id: 'L002',
  severity: 'info',
  title: 'redundant-state-set',
  check(frame) {
    const last = new Map<string, string>(); // property → JSON of the value it was last set to
    const redundant = new Map<string, number[]>();
    frame.commands.forEach((c, i) => {
      const m = methodOf(c);
      if (m.startsWith('set:')) {
        const value = JSON.stringify(valueOf(c)); // refs are interned stubs: equal refId, equal JSON
        if (last.get(m) === value) {
          const hits = redundant.get(m);
          if (hits) hits.push(i); else redundant.set(m, [i]);
        }
        last.set(m, value);
      } else if (PAINT.has(m) || m === 'restore' || m === 'reset') {
        last.clear(); // a draw ends the comparison window; restore/reset change the values behind our back
      }
      // ponytail: '#f00' and 'red' count as different values; normalizing colors needs the DOM.
    });
    return [...redundant].filter(([, hits]) => hits.length >= MIN_REDUNDANT_SETS).map(([m, hits]) =>
      found(frame, this.id, DOCS, hits,
        `${m.slice(4)} is set to the value it already has ${hits.length}× with no draw in between.`));
  },
};
