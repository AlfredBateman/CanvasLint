import { describe, it, expect } from 'vitest';
import {
  MAX_DECOMPRESSED_BYTES, RecordingError, buildRecording, commandError, encodeRecording,
  readRecording, recordingFileName, validateRecording,
} from './recording';
import type { CanvasMeta, Frame } from './messages';
import type { CanvasCommand } from './canvas-commands';

const meta: CanvasMeta = {
  canvasId: 3, kind: 'HTMLCanvasElement', width: 200, height: 100, clientWidth: 200, clientHeight: 100,
  devicePixelRatio: 1, contextAttributes: { alpha: true, willReadFrequently: false, desynchronized: false, colorSpace: 'srgb' },
};
const ref = { __type: 'SerializedRef', refId: 'abc', originalType: 'HTMLImageElement' } as const;
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

const commands = [
  { method: 'set:fillStyle', value: '#f00' },
  { method: 'fillRect', args: [0, 0, 10, 10] },
  { method: 'drawImage:3', args: [ref, 1, 2] },
  { method: 'arc', args: [5, 5, 3, 0, 6.28, null] },
  { method: 'setLineDash', args: [[4, 2]] },
  { method: 'roundRect', args: [0, 0, 5, 5, [1, 2]] }, // replay does not know it; capture records it
] as CanvasCommand[];
const frames: Frame[] = [
  { id: 7, canvasId: 3, timestamp: 1.5, commands },
  { id: 8, canvasId: 3, timestamp: 2.5, commands: [], truncated: true },
];

/** The recording with one field replaced, as a parsed file. */
const file = (patch: Record<string, unknown> = {}) =>
  ({ ...JSON.parse(JSON.stringify(buildRecording(meta, frames, { abc: PNG }))), ...patch });
const rejects = (raw: unknown, message: RegExp) => expect(() => validateRecording(raw)).toThrow(message);

describe('recording file', () => {
  it('round-trips through gzip unchanged', async () => {
    const rec = buildRecording(meta, frames, { abc: PNG });
    const blob = await encodeRecording(rec);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b]);
    const { recording, droppedAssets } = await readRecording(blob);
    expect(droppedAssets).toBe(0);
    expect(JSON.parse(JSON.stringify(recording))).toEqual(JSON.parse(JSON.stringify(rec)));
    expect(recording.frames.map((f) => f.id)).toEqual([7, 8]);
  });

  it('names the file after the canvas and the time, without characters Windows rejects', () => {
    expect(recordingFileName(3, new Date('2026-10-18T12:34:56.789Z'))).toBe('canvaslint-canvas3-20261018T123456Z.json.gz');
  });

  it('rejects a file over the decompressed cap without reading it all', async () => {
    const zeros = new Blob([new Uint8Array(MAX_DECOMPRESSED_BYTES + 1)]).stream().pipeThrough(new CompressionStream('gzip'));
    const bomb = await new Response(zeros).blob();
    expect(bomb.size).toBeLessThan(1_000_000); // a small file that expands past the cap
    await expect(readRecording(bomb)).rejects.toThrow(/larger than 64 MiB/);
  });

  it('gives readable errors for garbage and truncated gzip', async () => {
    await expect(readRecording(new Blob(['hello']))).rejects.toThrow(/not JSON/);
    const gz = new Uint8Array(await (await encodeRecording(buildRecording(meta, frames, {}))).arrayBuffer());
    await expect(readRecording(new Blob([gz.slice(0, gz.length - 20)]))).rejects.toThrow(/not a valid gzip/);
  });
});

describe('validateRecording', () => {
  it('accepts what the capture can produce', () => {
    expect(validateRecording(file()).recording.frames[0].commands).toHaveLength(commands.length);
  });

  it('says which schemaVersion it got', () => {
    rejects(file({ schemaVersion: 2 }), /schemaVersion 2; this CanvasLint opens version 1/);
    rejects({ frames: [] }, /no schemaVersion/);
    rejects(file({ schemaVersion: 'x' }), /schemaVersion x/);
  });

  it('rejects commands that do not fit their method, naming frame and command', () => {
    const bad = (cmd: unknown, message: RegExp) =>
      rejects(file({ frames: [{ id: 0, timestamp: 0, commands: [{ method: 'fillRect', args: [1, 2, 3, 4] }, cmd] }] }), message);
    bad({ method: 'moveTo', args: ['1', 2] }, /frame 0, command 1: moveTo: argument 0 has the wrong type/);
    bad({ method: 'moveTo', args: [1] }, /moveTo: 1 arguments, expected 2/);
    bad({ method: 'fillRect', args: [1, 2, 3, 4], extra: 1 }, /expected only method and args/);
    bad({ method: 'set:lineWidth', value: 'wide' }, /set:lineWidth: the value has the wrong type/);
    bad({ method: 'drawImage:3', args: [{ ...ref, data: 'http://x' }, 0, 0] }, /drawImage:3: argument 0/);
    bad({ method: 'drawImage:3', args: [{ ...ref, refId: 'x'.repeat(65) }, 0, 0] }, /drawImage:3: argument 0/);
    bad({ method: 'roundRect', args: [{ a: 1 }] }, /roundRect: invalid arguments/);
    bad({ method: '__proto__ x', args: [] }, /invalid method name/);
    bad({ method: 'fillRect', args: JSON.parse('[1e999, 0, 1, 1]') }, /argument 0/);
    bad(null, /not an object/);
  });

  it('rejects bad frames and canvases', () => {
    rejects(file({ frames: [] }), /no frames/);
    rejects(file({ frames: [{ id: 0, timestamp: 0, commands: [] }, { id: 2, timestamp: 0, commands: [] }] }), /consecutive/);
    rejects(file({ frames: [{ id: 0, timestamp: 0, commands: [], x: 1 }] }), /frame 0 is malformed/);
    rejects(file({ canvas: { ...meta, width: 16_384, height: 16_384 } }), /size 16384×16384/);
    rejects(file({ canvas: { ...meta, width: 0 } }), /size 0×100/);
    rejects(file({ canvas: { ...meta, devicePixelRatio: 0 } }), /devicePixelRatio/);
  });

  it('keeps inline images and drops every other asset URL, counting them', () => {
    const { recording, droppedAssets } = validateRecording(file({ assets: {
      ok: PNG,
      svg: 'data:image/svg+xml;utf8,<svg/>',
      remote: 'https://example.com/a.png',
      local: 'http://127.0.0.1:9/a.png',
      blob: 'blob:https://x/1',
      file: 'file:///C:/a.png',
      ext: 'chrome-extension://abc/icon.png',
      js: 'javascript:alert(1)',
      html: 'data:text/html,<script>1</script>',
      num: 5,
    } }));
    expect(Object.keys(recording.assets)).toEqual(['ok', 'svg']);
    expect(droppedAssets).toBe(8);
  });

  it('does not let a __proto__ key reach the assets object', () => {
    const { recording } = validateRecording(JSON.parse(JSON.stringify(file()).replace('"abc"', '"__proto__"')));
    expect(Object.getPrototypeOf(recording.assets)).toBeNull();
  });

  it('commandError covers every setter and method replay handles', () => {
    for (const c of [{ method: 'set:globalAlpha', value: 0.5 }, { method: 'set:font', value: '12px a' }, { method: 'set:imageSmoothingEnabled', value: false },
      { method: 'set:fillStyle', value: ref }, { method: 'fill', args: [ref, 'evenodd'] }, { method: 'clip', args: [] }, { method: 'stroke', args: [ref] },
      { method: 'putImageData', args: [ref, 0, 0] }, { method: 'fillText', args: ['hi', 1, 2] }, { method: 'set:fontKerning', value: 'auto' }]) {
      expect(commandError(c)).toBeNull();
    }
  });
});

// RecordingError is what the panel shows as is.
it('uses RecordingError for every user-facing failure', () => {
  expect(() => validateRecording(5)).toThrow(RecordingError);
});
