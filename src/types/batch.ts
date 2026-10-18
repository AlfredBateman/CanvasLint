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
 * The worker checks every batch with checkBatch (it comes from the page) and
 * stores it split by canvas.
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

// ─── Validation (the worker's trust boundary, S5) ────────────────────────────

/**
 * What a batch may hold. Any script on the page can post one with the public
 * sentinel, so the worker checks every batch against these before keeping it.
 * `commands` is the inject script's eager-flush size.
 */
export const LIMITS = {
  commands: 4096,
  /** A string argument (font, text, composite op, …), in chars. */
  string:   10_000,
  /** A number list (setLineDash). */
  list:     1_024,
  /** A ref's data (an image URL, which can be a data: URL, or a Path2D's ops), in chars. */
  refData:  8 * 2 ** 20,
} as const;

const REF_KEYS = new Set(['__type', 'refId', 'originalType', 'data']);

/** A non-number argument the inject script can send: null, boolean, string, number list, or a ref. */
function validOther(v: unknown): boolean {
  if (v === null || typeof v === 'boolean' || typeof v === 'number') return true;
  if (typeof v === 'string') return v.length <= LIMITS.string;
  if (Array.isArray(v)) return v.length <= LIMITS.list && v.every((x) => typeof x === 'number' || x === null);
  if (typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return r.__type === 'SerializedRef'
    && typeof r.refId === 'string' && r.refId.length > 0 && r.refId.length <= 64
    && typeof r.originalType === 'string' && r.originalType.length <= 64
    && (r.data === undefined || (typeof r.data === 'string' && r.data.length <= LIMITS.refData))
    && Object.keys(r).every((k) => REF_KEYS.has(k));
}

/** A batch that passed checkBatch, split by canvas: what History stores. */
export interface CheckedBatch {
  readonly frame: number;
  readonly time: number;
  readonly methods: readonly string[];
  /** canvasId → its commands. A batch for one canvas (the usual case) keeps the arrays it arrived in. */
  readonly chunks: Map<number, Chunk>;
  /** Invalid commands left out. */
  readonly dropped: number;
}

/**
 * Checks a batch from the page and splits it by canvas, in one walk (the walk
 * is most of the worker's cost per batch). Leaves out invalid commands (an
 * unknown method, an argument that is not plain data or over a limit, a command
 * before any canvas switch) and counts them; null when the batch is malformed
 * as a whole or over LIMITS.commands. `known`: the method names the inject
 * script records. Never throws.
 */
export function checkBatch(raw: unknown, known: ReadonlySet<string>): CheckedBatch | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { frame, time, methods, nums, other } = raw as Record<string, unknown>;
  if (!Number.isFinite(frame) || !Number.isFinite(time) || !Array.isArray(methods) || !Array.isArray(nums) || !Array.isArray(other)) return null;
  if (methods.length > METHOD_SPAN || nums.length > LIMITS.commands * (2 + MAX_ARGS) || other.length > LIMITS.commands * MAX_ARGS) return null;
  for (let i = 0; i < nums.length; i++) if (typeof nums[i] !== 'number' && nums[i] !== null) return null; // NaN/±Infinity arrive as null
  const knownAt = methods.map((m) => typeof m === 'string' && known.has(m));

  // Runs of valid commands on one canvas: [canvasId, numsFrom, numsTo, otherFrom, otherTo].
  const runs: [number, number, number, number, number][] = [];
  let run: [number, number, number, number, number] | undefined;
  let canvas = -1;
  let commands = 0;
  let dropped = 0;
  let o = 0;
  for (let i = 0; i < nums.length;) {
    const h = nums[i] as number;
    if (!Number.isSafeInteger(h)) return null;
    if (h < 0) { canvas = -1 - h; run = undefined; i++; continue; } // canvas switch
    // No `%`: headers can arrive as heap doubles, where it is an fmod call (measured: half this loop's time).
    const q = Math.floor(h / METHOD_SPAN);
    const mask = Math.floor(q / ARGC_SPAN);
    const argc = q - mask * ARGC_SPAN;
    if (argc > MAX_ARGS || mask >= 1 << argc) return null;
    let n = 0;
    for (let m = mask; m; m >>>= 1) n += m & 1;
    const k = argc - n;
    const end = i + 1 + n;
    if (end > nums.length || o + k > other.length || ++commands > LIMITS.commands) return null;
    let valid = canvas >= 0 && knownAt[h - q * METHOD_SPAN] === true;
    for (let j = o; valid && j < o + k; j++) valid = validOther(other[j]);
    if (!valid) { dropped++; run = undefined; }
    else if (run) { run[2] = end; run[4] = o + k; }
    else runs.push(run = [canvas, i, end, o, o + k]);
    i = end;
    o += k;
  }
  if (o !== other.length) return null;

  const chunks = new Map<number, Chunk>();
  const [only] = runs;
  if (runs.length === 1 && only[1] === 1 && only[2] === nums.length && only[3] === 0 && only[4] === other.length) {
    chunks.set(only[0], { nums: nums as number[], other }); // the very arrays: decode skips the canvas switch
  } else {
    for (const [id, nf, nt, of, ot] of runs) {
      const prev = chunks.get(id);
      const chunk = { nums: nums.slice(nf, nt) as number[], other: other.slice(of, ot) };
      chunks.set(id, prev ? { nums: prev.nums.concat(chunk.nums), other: prev.other.concat(chunk.other) } : chunk);
    }
  }
  return { frame: frame as number, time: time as number, methods: methods as string[], chunks, dropped };
}
