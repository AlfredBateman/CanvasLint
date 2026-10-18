import { describe, it, expect } from 'vitest';
import { History, approxBytes } from './history';
import { ARGC_SPAN, METHOD_SPAN, checkBatch, type CheckedBatch, type CommandBatch } from '../types/batch';
import type { SerializedRef } from '../types/canvas-commands';

type Call = readonly [canvasId: number, method: string, args: readonly unknown[]];

const METHODS = ['fillRect', 'drawImage', 'set:fillStyle'];

/** One batch, encoded as the inject script does (src/types/batch.ts). */
function raw(seq: number, calls: Call[]): CommandBatch {
  const nums: number[] = [];
  const other: unknown[] = [];
  let canvas = -1;
  for (const [canvasId, method, args] of calls) {
    if (canvasId !== canvas) nums.push(-1 - (canvas = canvasId));
    const at = nums.push(0) - 1;
    let mask = 0;
    args.forEach((v, i) => { if (typeof v === 'number') { nums.push(v); mask |= 1 << i; } else other.push(v); });
    nums[at] = METHODS.indexOf(method) + METHOD_SPAN * (args.length + ARGC_SPAN * mask);
  }
  return { frame: seq, time: 1, methods: METHODS, nums, other };
}

/** As the worker pushes it: checked and split by canvas. */
const check = (b: CommandBatch): CheckedBatch => checkBatch(b, new Set(b.methods))!;
const batch = (seq: number, calls: Call[]): CheckedBatch => check(raw(seq, calls));

const fillRect = (canvasId = 0, x = 0): Call => [canvasId, 'fillRect', [x, 0, 1, 1]];

/** Bytes of a one-fillRect batch: array + 6 numbers (canvas switch, header, 4 args) + empty `other`. */
const ONE_RECT = 16 + 8 * 6 + approxBytes([]);

const image = (refId: string, data: string): SerializedRef =>
  ({ __type: 'SerializedRef', refId, originalType: 'HTMLImageElement', data });

const drawImage = (ref: SerializedRef): Call => [0, 'drawImage', [ref, 0, 0]];

/** One frame per seq, `perFrame` one-command batches each. */
function fill(h: History, frames: number, perFrame = 1, firstSeq = 0): void {
  for (let seq = firstSeq; seq < firstSeq + frames; seq++) {
    for (let i = 0; i < perFrame; i++) h.push(batch(seq, [fillRect()]));
  }
}

describe('History frames', () => {
  it('decodes each batch with its own method list (another list cannot relabel stored frames)', () => {
    const h = new History();
    h.push(batch(0, [fillRect()]));
    h.push(check({ ...raw(0, [fillRect()]), methods: ['set:fillStyle'] })); // same frame, header 0 now means set:fillStyle
    h.push(batch(1, [fillRect()]));
    expect(h.getFrame(0, 0)!.frame.commands.map((c) => c.method)).toEqual(['fillRect', 'set:fillStyle']);
    expect(h.getFrame(0, 1)!.frame.commands.map((c) => c.method)).toEqual(['fillRect']);
  });

  it('joins one flush into one frame per canvas, with consecutive per-canvas ids', () => {
    const h = new History();
    h.push(batch(0, [fillRect(0), fillRect(1), fillRect(0)])); // one batch, two canvases
    h.push(batch(0, [fillRect(0)]));                            // eager flush, same seq
    h.push(batch(1, [fillRect(0)]));
    expect(h.frameCount).toBe(3);
    expect(h.listFrames(0)).toEqual({ firstId: 0, lastId: 1 });
    expect(h.listFrames(1)).toEqual({ firstId: 0, lastId: 0 });
    expect(h.getFrame(0, 0)!.frame.commands).toEqual([
      { method: 'fillRect', args: [0, 0, 1, 1] },
      { method: 'fillRect', args: [0, 0, 1, 1] },
      { method: 'fillRect', args: [0, 0, 1, 1] },
    ]);
    expect(h.getFrame(0, 2)).toBeNull();
    expect(h.listFrames(7)).toBeNull();
  });

  it('decodes setters, drawImage arities and non-number arguments', () => {
    const h = new History();
    const ref = image('img-1', 'a.png');
    h.push(batch(0, [
      [0, 'set:fillStyle', ['#f00']],
      [0, 'drawImage', [ref, 1, 2]],
      [0, 'drawImage', [ref, 1, 2, 3, 4, 5, 6, 7, 8]],
    ]));
    const stub = { __type: 'SerializedRef', refId: 'img-1', originalType: 'HTMLImageElement' };
    expect(h.getFrame(0, 0)!.frame.commands).toEqual([
      { method: 'set:fillStyle', value: '#f00' },
      { method: 'drawImage:3', args: [stub, 1, 2] },
      { method: 'drawImage:9', args: [stub, 1, 2, 3, 4, 5, 6, 7, 8] },
    ]);
  });

  it('keeps a single-canvas batch as the arrays it arrived in (no copy on push)', () => {
    const h = new History();
    const b = raw(0, [fillRect(0, 5)]);
    h.push(check(b));
    b.nums[2] = 42; // the stored command's first argument
    expect(h.getFrame(0, 0)!.frame.commands[0]).toEqual({ method: 'fillRect', args: [42, 0, 1, 1] });
  });
});

describe('History eviction', () => {
  it('evicts whole oldest frames past the frame cap', () => {
    const h = new History(3, Infinity);
    fill(h, 5, 4);
    expect(h.frameCount).toBe(3);
    expect(h.evicted).toBe(true);
    expect(h.listFrames(0)).toEqual({ firstId: 2, lastId: 4 });
    expect(h.getFrame(0, 1)).toBeNull();
    expect(h.getFrame(0, 2)!.frame.commands).toHaveLength(4); // whole frame, not a partial one
  });

  it('evicts oldest frames across canvases, in arrival order', () => {
    const h = new History(2, Infinity);
    h.push(batch(0, [fillRect(0), fillRect(1)])); h.push(batch(1, [fillRect(0)]));
    expect(h.listFrames(0)).toEqual({ firstId: 1, lastId: 1 });
    expect(h.listFrames(1)).toEqual({ firstId: 0, lastId: 0 });
  });

  it('evicts by bytes and keeps bytes equal to the live batches', () => {
    const h = new History(Infinity, 10 * ONE_RECT);
    fill(h, 25, 2);
    expect(h.bytes).toBeLessThanOrEqual(10 * ONE_RECT);
    expect(h.frameCount).toBe(5);
    expect(h.bytes).toBe(5 * 2 * ONE_RECT);
  });

  it('truncates a single frame larger than the byte cap instead of growing without bound', () => {
    const h = new History(Infinity, 10 * ONE_RECT);
    fill(h, 1, 1000);
    const { frame } = h.getFrame(0, 0)!;
    expect(frame.truncated).toBe(true);
    expect(frame.commands.length).toBe(10);
    expect(h.bytes).toBe(10 * ONE_RECT);
  });

  it('counts bytes from 0 again once everything is evicted', () => {
    const h = new History(1, Infinity);
    fill(h, 1, 3);
    h.push(batch(1, [fillRect()]));
    expect(h.bytes).toBe(ONE_RECT);
  });
});

describe('History ref interning', () => {
  const dataUrl = 'data:image/png;base64,' + 'A'.repeat(1_000_000);

  it("stores a ref's data once, however many frames draw it", () => {
    const h = new History();
    for (let seq = 0; seq < 100; seq++) h.push(batch(seq, [drawImage(image('img-1', dataUrl))]));
    // One copy of the 1 MB string (2 bytes/char), not 100.
    expect(h.bytes).toBeGreaterThan(2 * dataUrl.length);
    expect(h.bytes).toBeLessThan(3 * dataUrl.length);

    const { frame, assets } = h.getFrame(0, 42)!;
    expect(frame.commands[0]).toEqual({
      method: 'drawImage:3',
      args: [{ __type: 'SerializedRef', refId: 'img-1', originalType: 'HTMLImageElement' }, 0, 0],
    });
    expect(assets).toEqual({ 'img-1': dataUrl });
  });

  it('releases a ref when the last frame using it is evicted', () => {
    const h = new History(3, Infinity);
    h.push(batch(0, [drawImage(image('img-1', dataUrl))]));
    h.push(batch(1, [drawImage(image('img-1', dataUrl))]));
    fill(h, 2, 1, 2); // evicts seq 0: img-1 still used by seq 1
    expect(h.bytes).toBeGreaterThan(2 * dataUrl.length);
    fill(h, 1, 1, 4); // evicts seq 1: last user gone
    expect(h.bytes).toBe(3 * ONE_RECT);
  });
});

describe('History push cost', () => {
  /** Best-of-3 mean time per push once the history is full at `size` frames (each push evicts one). */
  function pushTimeAt(size: number): number {
    const h = new History(size, Infinity);
    fill(h, size);
    const pushes = 50_000;
    const batches = Array.from({ length: 3 * pushes }, (_, i) => batch(size + i, [fillRect()]));
    let best = Infinity;
    for (let run = 0; run < 3; run++) {
      const t0 = performance.now();
      for (let i = run * pushes; i < (run + 1) * pushes; i++) h.push(batches[i]);
      best = Math.min(best, (performance.now() - t0) / pushes);
    }
    return best;
  }

  it('does not grow between 1k and 100k frames (O(1), no copy of the history)', () => {
    pushTimeAt(1_000); // warm-up for the JIT, both sizes
    pushTimeAt(100_000);
    // Timing on a loaded machine is noisy (ratios of 1.4-2.2 measured, limit 3), so take the best of
    // up to 5 attempts. A copy per push (the old ring buffer's items.slice()) measured 321x here, in every attempt.
    let best = Infinity;
    for (let attempt = 0; attempt < 5 && best >= 3; attempt++) {
      best = Math.min(best, pushTimeAt(100_000) / pushTimeAt(1_000));
    }
    expect(best).toBeLessThan(3);
  });
});
