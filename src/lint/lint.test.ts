import { describe, it, expect } from 'vitest';
import type { CanvasCommand } from '../types/canvas-commands';
import type { CanvasMeta, Frame } from '../types/messages';
import { RULES, lintFrame, skippedRules } from './index';
import { l001 } from './l001-bitmap-dpr-mismatch';
import { l002 } from './l002-redundant-state-set';
import { l003 } from './l003-unbalanced-save-restore';
import { l004 } from './l004-readback-without-hint';
import { l005 } from './l005-shadow-in-hot-path';
import { l006 } from './l006-fractional-drawimage';
import { l007 } from './l007-static-redraw';

const call = (method: string, ...args: unknown[]) => ({ method, args }) as unknown as CanvasCommand;
const set = (prop: string, value: unknown) => ({ method: `set:${prop}`, value }) as unknown as CanvasCommand;
const frame = (commands: CanvasCommand[], id = 1): Frame => ({ id, canvasId: 0, timestamp: 0, commands });
const rect = call('fillRect', 0, 0, 1, 1);

const meta = (over: Partial<CanvasMeta> = {}): CanvasMeta => ({
  canvasId: 0, kind: 'HTMLCanvasElement', width: 300, height: 150, clientWidth: 300, clientHeight: 150,
  devicePixelRatio: 1, contextAttributes: { alpha: true, willReadFrequently: false, desynchronized: false, colorSpace: 'srgb' },
  ...over,
});

const MDN = /^https:\/\/developer\.mozilla\.org\//;

describe('L001 bitmap-dpr-mismatch', () => {
  it('flags a 1x bitmap on a 2x display, not a matching one', () => {
    const [f] = l001.check(frame([rect]), meta({ devicePixelRatio: 2 }));
    expect(f).toMatchObject({ ruleId: 'L001', canvasId: 0, frameId: 1, commandIndices: [] });
    expect(f.message).toContain('likely blurry');
    expect(f.docsUrl).toMatch(MDN);

    expect(l001.check(frame([rect]), meta({ devicePixelRatio: 2, width: 600, height: 300 }))).toEqual([]);
    expect(l001.check(frame([rect]), meta({ clientWidth: null, clientHeight: null, devicePixelRatio: 2 }))).toEqual([]);
  });
});

describe('L002 redundant-state-set', () => {
  it('flags the same value set again with no draw between, not after a draw', () => {
    const [f] = l002.check(frame([set('fillStyle', 'red'), set('fillStyle', 'red'), rect]), meta());
    expect(f).toMatchObject({ ruleId: 'L002', commandIndices: [1] });
    expect(f.docsUrl).toMatch(MDN);

    expect(l002.check(frame([set('fillStyle', 'red'), rect, set('fillStyle', 'red')]), meta())).toEqual([]);
    expect(l002.check(frame([set('fillStyle', 'red'), set('fillStyle', 'blue'), set('lineWidth', 1)]), meta())).toEqual([]);
  });
});

describe('L003 unbalanced-save-restore', () => {
  it('flags a restore at depth 0 and a save left open, not a balanced pair', () => {
    const [stray] = l003.check(frame([call('restore'), call('save'), call('restore')]), meta());
    expect(stray).toMatchObject({ ruleId: 'L003', commandIndices: [0] });
    expect(stray.docsUrl).toMatch(MDN);

    const [leak] = l003.check(frame([call('save'), rect, call('save'), call('restore')]), meta());
    expect(leak).toMatchObject({ ruleId: 'L003', commandIndices: [0] });
    expect(leak.message).toContain('1 save()');

    expect(l003.check(frame([call('save'), call('save'), call('restore'), call('restore')]), meta())).toEqual([]);
  });
});

describe('L004 readback-without-hint', () => {
  const reads = frame([call('getImageData', 0, 0, 1, 1), rect, call('getImageData', 0, 0, 1, 1)]);

  it('flags repeated getImageData without willReadFrequently, not with it, once, or when unknown', () => {
    const [f] = l004.check(reads, meta());
    expect(f).toMatchObject({ ruleId: 'L004', commandIndices: [0, 2] });
    expect(f.docsUrl).toMatch(MDN);

    const hinted = { alpha: true, willReadFrequently: true, desynchronized: false, colorSpace: 'srgb' } as const;
    expect(l004.check(reads, meta({ contextAttributes: hinted }))).toEqual([]);
    expect(l004.check(frame([call('getImageData', 0, 0, 1, 1)]), meta())).toEqual([]);
    expect(l004.check(reads, meta({ contextAttributes: null }))).toEqual([]);
  });
});

describe('L005 shadow-in-hot-path', () => {
  const draws = (n: number) => Array.from({ length: n }, () => rect);

  it('flags 100 draws under shadowBlur > 0, not 99, not after restore, not with blur 0', () => {
    const [f] = l005.check(frame([set('shadowBlur', 8), ...draws(100)]), meta());
    expect(f).toMatchObject({ ruleId: 'L005' });
    expect(f.commandIndices).toHaveLength(100);
    expect(f.commandIndices[0]).toBe(1);
    expect(f.docsUrl).toMatch(MDN);

    expect(l005.check(frame([set('shadowBlur', 8), ...draws(99)]), meta())).toEqual([]);
    expect(l005.check(frame([call('save'), set('shadowBlur', 8), call('restore'), ...draws(100)]), meta())).toEqual([]);
    expect(l005.check(frame([set('shadowBlur', 0), ...draws(100)]), meta())).toEqual([]);
  });
});

describe('L006 fractional-drawimage', () => {
  const img = { __type: 'SerializedRef', refId: 'a', originalType: 'HTMLImageElement' };

  it('flags non-integer destination x/y in every overload, not integers or fractional source/size', () => {
    const f = l006.check(frame([
      call('drawImage:3', img, 10.5, 20),
      call('drawImage:5', img, 10, 20.25, 5, 5),
      call('drawImage:9', img, 0, 0, 4, 4, 3, 7.5, 4, 4),
    ]), meta());
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ ruleId: 'L006', commandIndices: [0, 1, 2] });
    expect(f[0].docsUrl).toMatch(MDN);

    expect(l006.check(frame([
      call('drawImage:3', img, 10, 20),
      call('drawImage:5', img, 10, 20, 5.5, 5.5),
      call('drawImage:9', img, 0.5, 0.5, 4.5, 4.5, 3, 7, 4, 4),
    ]), meta())).toEqual([]);
  });
});

describe('L007 static-redraw', () => {
  const scene = (x = 0) => Array.from({ length: 50 }, (_, i) => call('fillRect', i + x, 0, 1, 1));

  it('flags a frame identical to the previous one, not a changed, short or first one', () => {
    const [f] = l007.check(frame(scene(), 2), meta(), frame(scene(), 1));
    expect(f).toMatchObject({ ruleId: 'L007', frameId: 2, commandIndices: [0] });
    expect(f.message).toContain('Heuristic');
    expect(f.docsUrl).toMatch(MDN);

    expect(l007.check(frame(scene(1), 2), meta(), frame(scene(), 1))).toEqual([]);
    expect(l007.check(frame(scene().slice(1), 2), meta(), frame(scene().slice(1), 1))).toEqual([]);
    expect(l007.check(frame(scene(), 2), meta())).toEqual([]);
  });
});

describe('engine', () => {
  it('runs exactly L001–L007 and names the rules that could not judge a frame', () => {
    expect(RULES.map((r) => r.id)).toEqual(['L001', 'L002', 'L003', 'L004', 'L005', 'L006', 'L007']);
    expect(lintFrame(frame([call('save'), rect]), meta()).map((f) => f.ruleId)).toEqual(['L003']);
    expect(skippedRules(meta(), true)).toEqual({});
    expect(Object.keys(skippedRules(meta({ clientWidth: null, contextAttributes: null }), false))).toEqual(['L001', 'L004', 'L007']);
  });
});
