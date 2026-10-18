import type { Rule } from './types';
import { found, methodOf } from './util';

/** getImageData calls in one frame before it counts as "repeatedly". */
const MIN_READBACKS = 2;

const DOCS = 'https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/getContext#willreadfrequently';

export const l004: Rule = {
  id: 'L004',
  severity: 'warning',
  title: 'readback-without-hint',
  check(frame, meta) {
    // Unknown attributes (a context created before the wrapper) cannot be judged.
    if (!meta.contextAttributes || meta.contextAttributes.willReadFrequently) return [];
    const reads: number[] = [];
    frame.commands.forEach((c, i) => { if (methodOf(c) === 'getImageData') reads.push(i); });
    if (reads.length < MIN_READBACKS) return [];
    return [found(frame, this.id, DOCS, reads,
      `getImageData is called ${reads.length}× in this frame, but the context was not created with willReadFrequently: true, so each read may copy pixels back from the GPU.`)];
  },
};
