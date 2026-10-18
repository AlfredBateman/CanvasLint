import { describe, expect, it } from 'vitest';
import { ARGC_SPAN, LIMITS, METHOD_SPAN, checkBatch, decode, type CheckedBatch, type CommandBatch } from './batch';

const KNOWN = new Set(['fillRect', 'fillText', 'setLineDash', 'drawImage', 'set:font']);
/** Header of a command: method index, argc, and which arguments are numbers. */
const header = (method: number, argc: number, mask: number) => method + METHOD_SPAN * (argc + ARGC_SPAN * mask);
const batch = (methods: string[], nums: unknown[], other: unknown[]): CommandBatch =>
  ({ frame: 0, time: 0, methods, nums, other }) as unknown as CommandBatch;
const commandsOf = (b: CheckedBatch) => decode([...b.chunks.values()], b.methods);

describe('checkBatch', () => {
  it('keeps a valid one-canvas batch as the arrays it arrived in', () => {
    const b = batch(['fillRect', 'fillText'], [-1, header(0, 4, 0b1111), 0, 0, 1, 1, header(1, 3, 0b110), 5, 5], ['hi']);
    const checked = checkBatch(b, KNOWN)!;
    expect([checked.dropped, [...checked.chunks.keys()]]).toEqual([0, [0]]);
    expect(checked.chunks.get(0)!.nums).toBe(b.nums);
    expect(commandsOf(checked).map((c) => c.method)).toEqual(['fillRect', 'fillText']);
  });

  it('splits a batch by canvas', () => {
    const b = batch(['fillRect'], [-1, header(0, 0, 0), -2, header(0, 0, 0), -1, header(0, 0, 0)], []);
    const { chunks } = checkBatch(b, KNOWN)!;
    expect([...chunks].map(([id, c]) => [id, c.nums.length])).toEqual([[0, 2], [1, 1]]);
  });

  it('drops unknown methods and invalid arguments, keeps the rest, never throws', () => {
    const ref = { __type: 'SerializedRef', refId: 'r1', originalType: 'HTMLImageElement', data: 'https://x/y.png' };
    const b = batch(
      ['fillRect', 'totallyFake', 'setLineDash', 'set:font', 'drawImage'],
      [-1, header(1, 0, 0), header(0, 4, 0b1111), 1, 2, 3, 4, header(2, 1, 0), header(3, 1, 0), header(3, 1, 0), header(4, 3, 0b110), 0, 0],
      [new Array(LIMITS.list + 1).fill(1), { evil: 1 }, '12px serif', ref],
    );
    const checked = checkBatch(b, KNOWN)!;
    expect(checked.dropped).toBe(3); // totallyFake, the huge dash list, the object font
    expect(commandsOf(checked).map((c) => c.method)).toEqual(['fillRect', 'set:font', 'drawImage:3']);
    expect(commandsOf(checked)[1]).toEqual({ method: 'set:font', value: '12px serif' });
    const empty = checkBatch(batch(['totallyFake', 'fillRect'], [header(1, 0, 0), -1, header(0, 0, 0)], []), KNOWN)!; // before any canvas, unknown
    expect([empty.dropped, empty.chunks.size]).toEqual([2, 0]);
  });

  it('caps strings and ref data', () => {
    const long = 'x'.repeat(LIMITS.string + 1);
    const bigRef = { __type: 'SerializedRef', refId: 'r', originalType: 'HTMLImageElement', data: 'x'.repeat(LIMITS.refData + 1) };
    const b = batch(['fillText', 'drawImage'], [-1, header(0, 3, 0b110), 0, 0, header(1, 3, 0b110), 0, 0], [long, bigRef]);
    expect(checkBatch(b, KNOWN)!.dropped).toBe(2);
  });

  it('rejects a malformed or oversized batch as a whole', () => {
    const bad: unknown[] = [
      null, 'x', { frame: 0, time: 0, methods: [], nums: {}, other: [] },
      batch(['fillRect'], [-1, 'one'], []),                          // a non-number in nums
      batch(['fillRect'], [-1, header(0, 4, 0b1111), 1], []),        // arguments missing
      batch(['fillRect'], [-1, header(0, 1, 0)], []),                 // other too short
      batch(['fillRect'], [-1, header(0, 0, 0)], ['left over']),      // other too long
      batch(['fillRect'], [-1, header(0, 30, 0)], []),                // argc over MAX_ARGS
      batch(['fillRect'], new Array(LIMITS.commands * 26 + 1).fill(-1), []),
      batch(['fillRect'], [-1, ...new Array(LIMITS.commands + 1).fill(header(0, 0, 0))], []),
    ];
    for (const b of bad) expect(checkBatch(b, KNOWN)).toBeNull();
  });
});
