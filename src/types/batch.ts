/**
 * Compact command batches: how captured commands travel from the inject script
 * through the content script to the worker, and how the worker stores them.
 *
 * No object per command. `nums` holds, per command, a header and then its
 * number arguments; every other argument (string, ref, number array, boolean,
 * null/undefined) goes to `other`, in order.
 *
 *   header = method + METHOD_SPAN * (argc + ARGC_SPAN * numberMask)
 *            method: index into `methods`; numberMask bit i: argument i is in `nums`
 *   A negative header, -1 - canvasId, switches the canvas for the commands after it.
 *
 * Plain arrays, not typed arrays: the content → worker port serializes JSON
 * (measured: a Float64Array arrives as {"0": …}), and a JSON number array
 * parses back into a packed double array. NaN/±Infinity arrive as null, as
 * they did inside the old per-command objects.
 */

import type { CanvasCommand } from './canvas-commands';

export const METHOD_SPAN = 4096;
export const ARGC_SPAN   = 32;
/** Arguments recorded per call; no 2D method takes more than 9. */
export const MAX_ARGS    = 24;

export interface CommandBatch {
  /** Animation-frame flush number; an eager flush keeps it, so batches of one frame share it. */
  readonly frame: number;
  /** performance.now() at the frame's first recorded command. */
  readonly time: number;
  /** method index → name (`fillRect`, `set:fillStyle`, `drawImage`, …). */
  readonly methods: string[];
  readonly nums: number[];
  readonly other: unknown[];
}

/** One canvas's part of a batch (or a whole single-canvas batch: the same arrays, not a copy). */
export interface Chunk {
  readonly nums: number[];
  readonly other: unknown[];
}

const popcount = (mask: number): number => {
  let n = 0;
  for (; mask; mask = Math.floor(mask / 2)) n += mask % 2;
  return n;
};

/** Number of nums slots and other slots the command with this header takes after the header. */
function argSlots(header: number): [nums: number, other: number] {
  const argc = Math.floor(header / METHOD_SPAN) % ARGC_SPAN;
  const inNums = popcount(Math.floor(header / (METHOD_SPAN * ARGC_SPAN)));
  return [inNums, argc - inNums];
}

/**
 * Splits a batch by canvas. A batch for one canvas (the usual case) is returned
 * as-is; only multi-canvas batches are copied into per-canvas chunks.
 */
export function splitByCanvas(batch: CommandBatch): Map<number, Chunk> {
  const { nums, other } = batch;
  const ranges: [canvasId: number, numsFrom: number, numsTo: number, otherFrom: number, otherTo: number][] = [];
  let o = 0;
  for (let i = 0; i < nums.length;) {
    const h = nums[i];
    if (h < 0) {
      ranges.push([-1 - h, i + 1, i + 1, o, o]);
      i++;
      continue;
    }
    const [n, k] = argSlots(h);
    i += 1 + n;
    o += k;
    const r = ranges[ranges.length - 1];
    if (!r) continue; // commands before any canvas switch: not from our inject script
    r[2] = i;
    r[4] = o;
  }
  const out = new Map<number, Chunk>();
  if (ranges.length === 1 && ranges[0][1] === 1) {
    out.set(ranges[0][0], { nums, other }); // the very arrays: decode skips the canvas switch
    return out;
  }
  for (const [id, nf, nt, of, ot] of ranges) {
    const prev = out.get(id);
    const chunk = { nums: nums.slice(nf, nt), other: other.slice(of, ot) };
    out.set(id, prev ? { nums: prev.nums.concat(chunk.nums), other: prev.other.concat(chunk.other) } : chunk);
  }
  return out;
}

/** The commands of one canvas's chunks, as CanvasCommand objects. */
export function decode(chunks: readonly Chunk[], methods: readonly string[]): CanvasCommand[] {
  const out: CanvasCommand[] = [];
  for (const { nums, other } of chunks) {
    let o = 0;
    for (let i = 0; i < nums.length;) {
      const h = nums[i++];
      if (h < 0) continue;
      let method = String(methods[h % METHOD_SPAN]);
      const argc = Math.floor(h / METHOD_SPAN) % ARGC_SPAN;
      let mask = Math.floor(h / (METHOD_SPAN * ARGC_SPAN));
      const args: unknown[] = new Array(argc);
      for (let a = 0; a < argc; a++, mask = Math.floor(mask / 2)) args[a] = mask % 2 ? nums[i++] : other[o++];
      if (method.startsWith('set:')) {
        out.push({ method, value: args[0] } as CanvasCommand);
        continue;
      }
      if (method === 'drawImage') method = argc >= 9 ? 'drawImage:9' : argc >= 5 ? 'drawImage:5' : 'drawImage:3';
      out.push({ method, args } as CanvasCommand);
    }
  }
  return out;
}
