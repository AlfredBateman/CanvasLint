/**
 * Recording files: one canvas's frames as a gzip'd JSON file (docs/RECORDING_FORMAT.md).
 *
 * Reading a file is a trust boundary: it was written by someone else. Everything
 * the panel will replay is checked here, so nothing downstream re-checks it:
 *   - the decompressed size is capped while it is being decompressed,
 *   - every command is checked against the signature of its method (no extra
 *     keys, argument kinds, finite numbers),
 *   - an asset (image URL) is kept only if it is an inline image; the replay
 *     engine sets `img.src` to whatever it is given, so a remote URL would make
 *     the panel fetch it when the file is opened.
 */

import type { CanvasCommand } from './canvas-commands';
import type { CanvasMeta, Frame } from './messages';

export const SCHEMA_VERSION = 1;
/** Decompressed bytes; also the cap on an uncompressed file. The history itself holds at most 32 MiB (estimated). */
export const MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_SIDE = 16_384;
const MAX_PIXELS = 2 ** 25;

export type RecordedFrame = Omit<Frame, 'canvasId'>;

export interface Recording {
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly exportedAt: string;
  readonly canvas: CanvasMeta;
  /** refId → image URL, once per ref (not per frame). */
  readonly assets: Record<string, string>;
  /** Consecutive ids, oldest first. */
  readonly frames: RecordedFrame[];
}

/** A message that can be shown to the user as it is. */
export class RecordingError extends Error {}

// ─── Export ──────────────────────────────────────────────────────────────────

export function buildRecording(canvas: CanvasMeta, frames: Frame[], assets: Record<string, string>): Recording {
  return {
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    canvas,
    assets,
    frames: frames.map(({ canvasId: _, ...rest }) => rest),
  };
}

export async function encodeRecording(rec: Recording): Promise<Blob> {
  const gz = new Blob([JSON.stringify(rec)]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(gz).blob();
}

/** `canvaslint-canvas3-20261018T120000Z.json.gz` (no colons: Windows). */
export const recordingFileName = (canvasId: number, now = new Date()): string =>
  `canvaslint-canvas${canvasId}-${now.toISOString().replace(/[-:]|\.\d+/g, '')}.json.gz`;

// ─── Import ──────────────────────────────────────────────────────────────────

/** Gzip, or plain JSON (hand-written fixtures); either way at most MAX_DECOMPRESSED_BYTES. */
async function decodeText(file: Blob): Promise<string> {
  const tooBig = new RecordingError(`The recording is larger than ${MAX_DECOMPRESSED_BYTES / 2 ** 20} MiB uncompressed, which is the most CanvasLint opens.`);
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  const gzip = head[0] === 0x1f && head[1] === 0x8b;
  if (!gzip && file.size > MAX_DECOMPRESSED_BYTES) throw tooBig;

  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = (gzip ? file.stream().pipeThrough(new DecompressionStream('gzip')) : file.stream()).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_DECOMPRESSED_BYTES) { await reader.cancel(); throw tooBig; }
      chunks.push(value);
    }
  } catch (err) {
    if (err instanceof RecordingError) throw err;
    throw new RecordingError('The file is not a valid gzip file (it may be truncated or damaged).');
  }
  return new TextDecoder().decode(await new Blob(chunks as BlobPart[]).arrayBuffer());
}

/** Reads and validates a recording file. `droppedAssets`: image URLs that were not kept (see isInlineImage). */
export async function readRecording(file: Blob): Promise<{ recording: Recording; droppedAssets: number }> {
  let raw: unknown;
  try { raw = JSON.parse(await decodeText(file)); } catch (err) {
    if (err instanceof RecordingError) throw err;
    throw new RecordingError('The file is not a CanvasLint recording (the content is not JSON).');
  }
  return validateRecording(raw);
}

// ─── Validation ──────────────────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const keysAre = (o: Record<string, unknown>, ...allowed: string[]) => Object.keys(o).every((k) => allowed.includes(k));

/** Asset rule: an inline image. Remote, `blob:`, `file:` and `chrome-extension:` URLs are not loaded. */
export const isInlineImage = (v: unknown): v is string =>
  typeof v === 'string' && /^data:image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml)[;,]/i.test(v);

function isRef(v: unknown): boolean {
  return isObj(v) && keysAre(v, '__type', 'refId', 'originalType') && v.__type === 'SerializedRef'
    && typeof v.refId === 'string' && v.refId.length > 0 && v.refId.length <= 64
    && typeof v.originalType === 'string' && v.originalType.length > 0 && v.originalType.length <= 64;
}

// null passes everywhere: JSON turns undefined and NaN into null, and the page may pass either.
const KINDS: Record<string, (v: unknown) => boolean> = {
  n: (v) => typeof v === 'number' && Number.isFinite(v), // 1e999 parses to Infinity
  s: (v) => typeof v === 'string',
  b: (v) => typeof v === 'boolean',
  a: (v) => Array.isArray(v) && v.every(KINDS.n),
  r: isRef,
  x: (v) => typeof v === 'string' || isRef(v),    // fill rule or Path2D ref
  y: (v) => typeof v === 'string' || isRef(v),    // color string or gradient/pattern ref
  any: (v) => KINDS.n(v) || KINDS.s(v) || KINDS.b(v) || KINDS.a(v) || isRef(v), // everything the inject script sends
};

/** Methods replay knows: one letter per argument (KINDS), `?` = optional. */
const SIGNATURES: Record<string, string> = {
  beginPath: '', closePath: '', save: '', restore: '', resetTransform: '',
  moveTo: 'nn', lineTo: 'nn', bezierCurveTo: 'nnnnnn', quadraticCurveTo: 'nnnn',
  arc: 'nnnnnb?', arcTo: 'nnnnn', ellipse: 'nnnnnnnb?', rect: 'nnnn',
  fill: 'x?x?', clip: 'x?x?', stroke: 'r?',
  fillRect: 'nnnn', strokeRect: 'nnnn', clearRect: 'nnnn',
  fillText: 'snnn?', strokeText: 'snnn?',
  'drawImage:3': 'rnn', 'drawImage:5': 'rnnnn', 'drawImage:9': 'rnnnnnnnn',
  putImageData: 'rnnn?n?n?n?',
  translate: 'nn', rotate: 'n', scale: 'nn', transform: 'nnnnnn', setTransform: 'nnnnnn', setLineDash: 'a',
};

const SETTERS: Record<string, string> = {
  fillStyle: 'y', strokeStyle: 'y',
  globalAlpha: 'n', lineWidth: 'n', miterLimit: 'n', lineDashOffset: 'n',
  shadowBlur: 'n', shadowOffsetX: 'n', shadowOffsetY: 'n', imageSmoothingEnabled: 'b',
  lineCap: 's', lineJoin: 's', shadowColor: 's', font: 's', textAlign: 's', textBaseline: 's',
  globalCompositeOperation: 's', imageSmoothingQuality: 's', direction: 's', filter: 's',
};

/** Why `args` does not fit `sig`, or null. */
function badArgs(args: unknown[], sig: string): string | null {
  const kinds = [...sig.matchAll(/([a-z])(\??)/g)];
  const required = kinds.filter((k) => !k[2]).length;
  if (args.length < required || args.length > kinds.length) return `${args.length} arguments, expected ${required === kinds.length ? required : `${required}–${kinds.length}`}`;
  const i = args.findIndex((v, at) => v !== null && !KINDS[kinds[at][1]](v));
  return i < 0 ? null : `argument ${i} has the wrong type`;
}

/** Why `c` is not a command this version of CanvasLint can replay or list, or null. */
export function commandError(c: unknown): string | null {
  if (!isObj(c) || typeof c.method !== 'string') return 'not an object with a method';
  const { method } = c;
  if (!/^[A-Za-z][A-Za-z0-9]*(:[A-Za-z0-9]+)?$/.test(method)) return 'invalid method name';
  if (method.startsWith('set:')) {
    if (!keysAre(c, 'method', 'value') || !('value' in c)) return `${method}: expected only method and value`;
    return c.value === null || KINDS[SETTERS[method.slice(4)] ?? 'any'](c.value) ? null : `${method}: the value has the wrong type`;
  }
  if (!keysAre(c, 'method', 'args') || !Array.isArray(c.args)) return `${method}: expected only method and args`;
  const sig = SIGNATURES[method];
  if (sig !== undefined) { const err = badArgs(c.args, sig); return err && `${method}: ${err}`; }
  // A method replay does not know (roundRect, reset, …) is recorded and listed as is; its arguments must still be plain data.
  return c.args.length <= 24 && c.args.every((v) => v === null || KINDS.any(v)) ? null : `${method}: invalid arguments`;
}

/** Checks a canvas description (also the worker's check of a live CANVAS_META). Throws RecordingError. */
export function metaOf(v: unknown): CanvasMeta {
  const bad = (why: string) => new RecordingError(`Invalid canvas description in the recording: ${why}.`);
  if (!isObj(v)) throw bad('missing');
  if (!isInt(v.canvasId, 0, 2 ** 31)) throw bad('canvasId');
  if (v.kind !== 'HTMLCanvasElement' && v.kind !== 'OffscreenCanvas') throw bad('kind');
  if (!isInt(v.width, 1, MAX_SIDE) || !isInt(v.height, 1, MAX_SIDE) || v.width * v.height > MAX_PIXELS) {
    throw bad(`size ${String(v.width)}×${String(v.height)} (at most ${MAX_SIDE} per side and ${MAX_PIXELS / 2 ** 20} Mpx)`);
  }
  const dim = (x: unknown) => x === null || (typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= MAX_SIDE);
  if (!dim(v.clientWidth) || !dim(v.clientHeight)) throw bad('client size');
  if (typeof v.devicePixelRatio !== 'number' || !(v.devicePixelRatio > 0 && v.devicePixelRatio <= 16)) throw bad('devicePixelRatio');
  let contextAttributes: CanvasMeta['contextAttributes'] = null;
  if (v.contextAttributes !== null) {
    const a = v.contextAttributes;
    if (!isObj(a) || !keysAre(a, 'alpha', 'willReadFrequently', 'desynchronized', 'colorSpace')
      || ['alpha', 'willReadFrequently', 'desynchronized'].some((k) => k in a && typeof a[k] !== 'boolean')
      || ('colorSpace' in a && a.colorSpace !== 'srgb' && a.colorSpace !== 'display-p3')) throw bad('contextAttributes');
    contextAttributes = a as CanvasMeta['contextAttributes'];
  }
  return {
    canvasId: v.canvasId, kind: v.kind, width: v.width, height: v.height,
    clientWidth: v.clientWidth as number | null, clientHeight: v.clientHeight as number | null,
    devicePixelRatio: v.devicePixelRatio, contextAttributes,
  };
}

/** Checks a parsed file and returns it rebuilt from the fields this version knows. Throws RecordingError. */
export function validateRecording(raw: unknown): { recording: Recording; droppedAssets: number } {
  if (!isObj(raw) || !('schemaVersion' in raw)) throw new RecordingError('This is not a CanvasLint recording (it has no schemaVersion).');
  if (raw.schemaVersion !== SCHEMA_VERSION) {
    throw new RecordingError(`This recording has schemaVersion ${String(raw.schemaVersion)}; this CanvasLint opens version ${SCHEMA_VERSION} only. Update CanvasLint, or export the recording again with a matching version.`);
  }
  const canvas = metaOf(raw.canvas);

  if (!isObj(raw.assets)) throw new RecordingError('Invalid recording: assets must be an object.');
  const assets: Record<string, string> = Object.create(null);
  let droppedAssets = 0;
  for (const [refId, url] of Object.entries(raw.assets)) {
    if (refId.length > 64) throw new RecordingError('Invalid recording: an asset id is too long.');
    if (isInlineImage(url)) assets[refId] = url; else droppedAssets++;
  }

  if (!Array.isArray(raw.frames) || raw.frames.length === 0) throw new RecordingError('The recording has no frames.');
  const frames: RecordedFrame[] = raw.frames.map((f: unknown, i: number) => {
    const at = `frame ${i}`;
    if (!isObj(f) || !keysAre(f, 'id', 'timestamp', 'commands', 'truncated') || !Array.isArray(f.commands)) throw new RecordingError(`Invalid recording: ${at} is malformed.`);
    if (!isInt(f.id, 0, 2 ** 31) || typeof f.timestamp !== 'number' || !Number.isFinite(f.timestamp) || ('truncated' in f && f.truncated !== true)) {
      throw new RecordingError(`Invalid recording: ${at} has a bad id, timestamp or truncated flag.`);
    }
    f.commands.forEach((c: unknown, j: number) => {
      const err = commandError(c);
      if (err) throw new RecordingError(`Invalid recording: ${at}, command ${j}: ${err}.`);
    });
    return { id: f.id, timestamp: f.timestamp, commands: f.commands as CanvasCommand[], ...(f.truncated === true && { truncated: true as const }) };
  });
  frames.forEach((f, i) => {
    if (f.id !== frames[0].id + i) throw new RecordingError(`Invalid recording: frame ids must be consecutive (frame ${i} has id ${f.id}).`);
  });

  const exportedAt = typeof raw.exportedAt === 'string' ? raw.exportedAt.slice(0, 40) : '';
  return { recording: { schemaVersion: SCHEMA_VERSION, exportedAt, canvas, assets, frames }, droppedAssets };
}
