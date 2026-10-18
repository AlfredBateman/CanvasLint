import { describe, expect, it } from 'vitest';
import { createReplayer } from './replayEngine';
import type { CanvasCommand } from '../types/canvas-commands';

/** A 2D context stand-in that counts method calls; setters are plain properties. reset() (a replay from 0) is counted too and restores lineWidth. */
function fakeContext() {
  const calls: Record<string, number> = {};
  const canvas = { width: 10, height: 10 };
  const target: Record<string, unknown> = { canvas, reset: () => { calls.reset = (calls.reset ?? 0) + 1; target.lineWidth = 1; } };
  const ctx = new Proxy(target, {
    get: (target, key: string) => key in target ? target[key] : (() => { calls[key] = (calls[key] ?? 0) + 1; }),
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, canvas };
}

const assets = {};
const rects = (n: number): CanvasCommand[] =>
  Array.from({ length: n }, (_, i) => ({ method: 'fillRect', args: [i, 0, 1, 1] }));

describe('createReplayer', () => {
  it('runs only the new commands when scrubbing forward in the same frame', () => {
    const { ctx, calls } = fakeContext();
    const replay = createReplayer();
    const commands = rects(10);

    expect(replay(ctx, commands, 4, assets).executed).toBe(5);
    expect([calls.fillRect, calls.reset]).toEqual([5, 1]);

    expect(replay(ctx, commands, 7, assets).executed).toBe(8); // totals since command 0
    expect([calls.fillRect, calls.reset]).toEqual([8, 1]); // 3 more, no reset
  });

  it('replays from 0 going backward, on another frame, or after a resize', () => {
    const { ctx, calls, canvas } = fakeContext();
    const replay = createReplayer();
    const commands = rects(10);
    replay(ctx, commands, 7, assets);

    replay(ctx, commands, 2, assets);      // backward
    expect([calls.fillRect, calls.reset]).toEqual([8 + 3, 2]);

    replay(ctx, rects(10), 2, assets);      // another (or refetched) frame
    expect([calls.fillRect, calls.reset]).toEqual([11 + 3, 3]);

    canvas.width = 20;                     // bitmap resized, so cleared
    replay(ctx, commands, 2, assets);
    expect(calls.reset).toBe(4);
  });

  it('reports the state after the selected command and the one before it, and the save() depth', () => {
    const { ctx, calls } = fakeContext();
    const replay = createReplayer();
    const commands: CanvasCommand[] = [
      { method: 'save', args: [] },
      { method: 'set:lineWidth', value: 3 },
      { method: 'save', args: [] },
      { method: 'restore', args: [] },
      { method: 'restore', args: [] },
      { method: 'restore', args: [] }, // empty stack: no-op, depth stays 0
    ];

    let r = replay(ctx, commands, 1, assets);
    expect([r.index, r.prev?.saveDepth, r.state.saveDepth]).toEqual([1, '1', '1']);
    expect([r.prev?.lineWidth, r.state.lineWidth]).toEqual(['1', '3']);

    r = replay(ctx, commands, 2, assets); // one step forward: the old state becomes `prev`, no reset
    expect([r.prev?.lineWidth, r.state.saveDepth, calls.reset]).toEqual(['3', '2', 1]);

    r = replay(ctx, commands, 5, assets);  // several steps: prev is the state after command 4
    expect([r.prev?.saveDepth, r.state.saveDepth, calls.reset]).toEqual(['0', '0', 1]);

    r = replay(ctx, commands, 0, assets); // backward: replays from 0; prev is the initial state
    expect([r.prev?.saveDepth, r.state.saveDepth, r.prev?.lineWidth, calls.reset]).toEqual(['0', '1', '1', 2]);

    expect(replay(ctx, [], -1, assets)).toMatchObject({ index: -1, prev: null }); // empty frame
  });

  it('warns that drawImage from a canvas is not replayed', () => {
    const { ctx, calls } = fakeContext();
    const replay = createReplayer();
    const ref = (originalType: string) => ({ __type: 'SerializedRef' as const, refId: originalType, originalType });
    const commands: CanvasCommand[] = [
      { method: 'drawImage:3', args: [ref('HTMLCanvasElement'), 0, 0] },
      { method: 'drawImage:5', args: [ref('OffscreenCanvas'), 0, 0, 1, 1] },
      { method: 'drawImage:3', args: [ref('ImageBitmap'), 0, 0] },
    ];
    const { issues, skipped } = replay(ctx, commands, 2, assets);
    expect(issues.map((i) => [i.atIndex, i.message])).toEqual([
      [0, 'drawImage from a canvas is not replayed'],
      [1, 'drawImage from a canvas is not replayed'],
      [2, 'Cannot restore ImageBitmap (refId: ImageBit…)'],
    ]);
    expect([skipped, calls.drawImage]).toEqual([3, undefined]);
  });

  it('loads only http(s) and data:image sources, and a bad command does not stop the replay', () => {
    const { ctx, calls } = fakeContext();
    const replay = createReplayer();
    const ref = (refId: string, originalType: string) => ({ __type: 'SerializedRef' as const, refId, originalType });
    const commands: CanvasCommand[] = [
      { method: 'drawImage:3', args: [ref('file', 'HTMLImageElement'), 0, 0] },
      { method: 'fill', args: [ref('path', 'Path2D')] },
      ...rects(1),
    ];
    const r = replay(ctx, commands, 2, { file: 'file:///C:/Windows/win.ini', path: '{not json' });
    expect(r.issues.map((i) => [i.atIndex, i.message.slice(0, 30)])).toEqual([
      [0, 'Image not loaded: only http(s)'],
      [1, 'fill threw during replay and w'],
    ]);
    expect([r.executed, r.skipped, calls.fillRect]).toEqual([1, 2, 1]);
  });

  it('keeps the warnings of the commands already run', () => {
    const { ctx } = fakeContext();
    const replay = createReplayer();
    const commands: CanvasCommand[] = [
      { method: 'unknownThing', args: [] } as unknown as CanvasCommand,
      ...rects(3),
    ];
    expect(replay(ctx, commands, 0, assets).issues).toHaveLength(1);
    expect(replay(ctx, commands, 3, assets).issues).toHaveLength(1);
  });
});
