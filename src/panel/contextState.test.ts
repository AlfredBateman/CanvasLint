import { describe, expect, it } from 'vitest';
import { NA, decompose, diffState, readState, type StateSnapshot } from './contextState';

const base: StateSnapshot = {
  fillStyle: '#000000', lineWidth: '1', lineDash: '[]', transform: '1, 0, 0, 1, 0, 0', saveDepth: '0',
};

describe('diffState', () => {
  it('lists changed rows first with their previous value, then the unchanged ones, each in snapshot order', () => {
    const now = { ...base, fillStyle: '#ff0000', transform: '1, 0, 0, 1, 10, 20', saveDepth: '1' };
    const rows = diffState(base, now);

    expect(rows.map((r) => [r.key, r.changed])).toEqual([
      ['fillStyle', true], ['transform', true], ['saveDepth', true], ['lineWidth', false], ['lineDash', false],
    ]);
    expect(rows[0]).toEqual({ key: 'fillStyle', value: '#ff0000', before: '#000000', changed: true });
    expect(rows[3]).toEqual({ key: 'lineWidth', value: '1', before: null, changed: false });
  });

  it('flags a property that was n/a before, and treats everything as unchanged without a previous snapshot', () => {
    expect(diffState({ ...base, lineDash: NA }, base).find((r) => r.changed)).toMatchObject({ key: 'lineDash', before: NA });
    expect(diffState(null, base).every((r) => !r.changed)).toBe(true);
  });
});

describe('readState', () => {
  it('shows n/a for a property that is missing or throws, and does not throw', () => {
    const ctx = {
      fillStyle: '#123456',
      lineWidth: 3,
      imageSmoothingEnabled: false,
      get filter(): string { throw new Error('unsupported'); },
      getLineDash: () => [5, 3],
      // no getTransform, no direction
    } as unknown as CanvasRenderingContext2D;

    const s = readState(ctx, 2);
    expect(s).toMatchObject({
      fillStyle: '#123456', lineWidth: '3', imageSmoothingEnabled: 'false', lineDash: '[5, 3]', saveDepth: '2',
      filter: NA, direction: NA, transform: NA, font: NA,
    });
  });

  it('rounds the matrix so rotate() noise does not show', () => {
    const m = { a: 6.123233995736766e-17, b: 1, c: -1, d: 6.123233995736766e-17, e: 10, f: 20 };
    const ctx = { getLineDash: () => [], getTransform: () => m } as unknown as CanvasRenderingContext2D;
    expect(readState(ctx, 0).transform).toBe('0, 1, -1, 0, 10, 20');
  });
});

describe('decompose', () => {
  it('splits a matrix into translate, scale and rotate', () => {
    expect(decompose('1, 0, 0, 1, 10, 20')).toBe('translate(10, 20) scale(1, 1) rotate(0°)');
    expect(decompose('0, 2, -2, 0, 0, 0')).toBe('translate(0, 0) scale(2, 2) rotate(90°)'); // rotate(90°) then scale(2)
    expect(decompose(NA)).toBeNull();
  });
});
