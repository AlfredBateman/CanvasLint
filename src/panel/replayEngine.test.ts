import { describe, expect, it } from 'vitest';
import { createReplayer } from './replayEngine';
import type { CanvasCommand } from '../types/canvas-commands';

/** A 2D context stand-in that counts method calls; setters are plain properties. */
function fakeContext() {
  const calls: Record<string, number> = {};
  const canvas = { width: 10, height: 10 };
  const ctx = new Proxy({ canvas } as Record<string, unknown>, {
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
    expect([calls.fillRect, calls.resetTransform]).toEqual([5, 1]);

    expect(replay(ctx, commands, 7, assets).executed).toBe(8); // totals since command 0
    expect([calls.fillRect, calls.resetTransform]).toEqual([8, 1]); // 3 more, no reset
  });

  it('replays from 0 going backward, on another frame, or after a resize', () => {
    const { ctx, calls, canvas } = fakeContext();
    const replay = createReplayer();
    const commands = rects(10);
    replay(ctx, commands, 7, assets);

    replay(ctx, commands, 2, assets);      // backward
    expect([calls.fillRect, calls.resetTransform]).toEqual([8 + 3, 2]);

    replay(ctx, rects(10), 2, assets);      // another (or refetched) frame
    expect([calls.fillRect, calls.resetTransform]).toEqual([11 + 3, 3]);

    canvas.width = 20;                     // bitmap resized, so cleared
    replay(ctx, commands, 2, assets);
    expect(calls.resetTransform).toBe(4);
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
