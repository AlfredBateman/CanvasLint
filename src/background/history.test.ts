import { describe, it, expect } from 'vitest';
import { History, approxBytes } from './history';
import type { CapturedCommand, SerializedRef } from '../types/canvas-commands';

const fillRect = (canvasId = 0, x = 0): CapturedCommand =>
  ({ method: 'fillRect', args: [x, 0, 1, 1], canvasId, timestamp: 1 });

const image = (refId: string, data: string): SerializedRef =>
  ({ __type: 'SerializedRef', refId, originalType: 'HTMLImageElement', data });

const drawImage = (ref: SerializedRef): CapturedCommand =>
  ({ method: 'drawImage:3', args: [ref, 0, 0], canvasId: 0, timestamp: 1 });

/** One frame per seq, `perFrame` commands each. */
function fill(h: History, frames: number, perFrame = 1, firstSeq = 0): void {
  for (let seq = firstSeq; seq < firstSeq + frames; seq++) {
    for (let i = 0; i < perFrame; i++) h.push(seq, fillRect());
  }
}

describe('History frames', () => {
  it('joins one flush into one frame per canvas, with consecutive per-canvas ids', () => {
    const h = new History();
    h.push(0, fillRect(0)); h.push(0, fillRect(1)); h.push(0, fillRect(0)); // eager flush, same seq
    h.push(1, fillRect(0));
    expect(h.frameCount).toBe(3);
    expect(h.listFrames(0)).toEqual({ firstId: 0, lastId: 1 });
    expect(h.listFrames(1)).toEqual({ firstId: 0, lastId: 0 });
    expect(h.getFrame(0, 0)!.frame.commands).toEqual([
      { method: 'fillRect', args: [0, 0, 1, 1] },
      { method: 'fillRect', args: [0, 0, 1, 1] },
    ]);
    expect(h.getFrame(0, 2)).toBeNull();
    expect(h.listFrames(7)).toBeNull();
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
    h.push(0, fillRect(0)); h.push(0, fillRect(1)); h.push(1, fillRect(0));
    expect(h.listFrames(0)).toEqual({ firstId: 1, lastId: 1 });
    expect(h.listFrames(1)).toEqual({ firstId: 0, lastId: 0 });
  });

  it('evicts by bytes and keeps bytes equal to the live commands', () => {
    const perCommand = approxBytes({ method: 'fillRect', args: [0, 0, 1, 1] });
    const h = new History(Infinity, 10 * perCommand);
    fill(h, 25, 2);
    expect(h.bytes).toBeLessThanOrEqual(10 * perCommand);
    expect(h.frameCount).toBe(5);
    expect(h.bytes).toBe(5 * 2 * perCommand);
  });

  it('truncates a single frame larger than the byte cap instead of growing without bound', () => {
    const perCommand = approxBytes({ method: 'fillRect', args: [0, 0, 1, 1] });
    const h = new History(Infinity, 10 * perCommand);
    fill(h, 1, 1000);
    const { frame } = h.getFrame(0, 0)!;
    expect(frame.truncated).toBe(true);
    expect(frame.commands.length).toBe(10);
    expect(h.bytes).toBe(10 * perCommand);
  });

  it('counts bytes from 0 again once everything is evicted', () => {
    const h = new History(1, Infinity);
    fill(h, 1, 3);
    h.push(1, fillRect());
    expect(h.bytes).toBe(approxBytes({ method: 'fillRect', args: [0, 0, 1, 1] }));
  });
});

describe('History ref interning', () => {
  const dataUrl = 'data:image/png;base64,' + 'A'.repeat(1_000_000);

  it('stores a ref\'s data once, however many frames draw it', () => {
    const h = new History();
    for (let seq = 0; seq < 100; seq++) h.push(seq, drawImage(image('img-1', dataUrl)));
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
    h.push(0, drawImage(image('img-1', dataUrl)));
    h.push(1, drawImage(image('img-1', dataUrl)));
    fill(h, 2, 1, 2); // evicts seq 0: img-1 still used by seq 1
    expect(h.bytes).toBeGreaterThan(2 * dataUrl.length);
    fill(h, 1, 1, 4); // evicts seq 1: last user gone
    expect(h.bytes).toBe(3 * approxBytes({ method: 'fillRect', args: [0, 0, 1, 1] }));
  });
});

describe('History push cost', () => {
  /** Best-of-3 mean time per push once the history is full at `size` frames (each push evicts one). */
  function pushTimeAt(size: number): number {
    const h = new History(size, Infinity);
    fill(h, size);
    const pushes = 50_000;
    let best = Infinity;
    for (let run = 0; run < 3; run++) {
      const seq0 = size + run * pushes;
      const t0 = performance.now();
      for (let seq = seq0; seq < seq0 + pushes; seq++) h.push(seq, fillRect());
      best = Math.min(best, (performance.now() - t0) / pushes);
    }
    return best;
  }

  it('does not grow between 1k and 100k frames (O(1), no copy of the history)', () => {
    pushTimeAt(1_000); // warm-up for the JIT
    const small = pushTimeAt(1_000);
    const large = pushTimeAt(100_000);
    // A copy per push (the old ring buffer's items.slice()) measured 321x here.
    expect(large / small).toBeLessThan(3);
  });
});
