/**
 * CanvasLint Injection Script — MAIN world
 *
 * Manifest content script, "world": "MAIN", "run_at": "document_start", so the
 * prototypes are wrapped before any page script runs. Wraps every method and
 * setter of CanvasRenderingContext2D and OffscreenCanvasRenderingContext2D, plus
 * getContext('2d'), the Path2D constructor and its path methods (list:
 * docs/DECISIONS.md).
 *
 * ── Batching strategy ────────────────────────────────────────────────────────
 * Canvas apps routinely issue thousands of draw calls per second. Naive
 * per-call postMessage would saturate the structured-clone pipeline and cause
 * jank in the host page (violating the PRD ≤15% frame-time budget).
 *
 * Instead, we collect intercepted commands into a micro-queue and drain it
 * exactly once per animation frame via requestAnimationFrame. At 60 fps the
 * content script receives at most 60 postMessage events/s regardless of call
 * volume — O(frames) not O(calls).
 *
 * Guard rails
 *   MAX_BATCH_SIZE (4096) — if the queue fills before rAF fires (e.g. a
 *     synchronous burst during page load) we flush eagerly to prevent unbounded
 *     memory growth.
 *   isCapturing flag — postMessage cost is zero while paused/idle.
 *
 * Each batch carries `frame`, the number of rAF flushes so far. An eager flush
 * keeps the number, so the worker joins it with the rest of that frame.
 *
 * Batches are compact (src/types/batch.ts): a call appends a header and its
 * number arguments to one array and any other argument to a second one. No
 * object per call, no timestamp per call (one per frame), and the canvas is
 * looked up once per batch, not per call.
 *
 * ── Data flow ────────────────────────────────────────────────────────────────
 *   Prototype intercept → record() into nums[]/other[] → rAF drain → postMessage(batch)
 *   → content/index.ts → Port.postMessage → background/index.ts → History (frames)
 */

import {
  PAGE_MESSAGE_SENTINEL,
  type CanvasMeta,
  type PageCanvasMetaMessage,
  type PageCommandBatchMessage,
} from '../types/messages';
import type { SerializedRef } from '../types/canvas-commands';
import { ARGC_SPAN, MAX_ARGS, METHOD_SPAN } from '../types/batch';

// ─── Capture Flag ────────────────────────────────────────────────────────────

/**
 * Capture is ON by default so commands are recorded from the very first
 * canvas call (before DevTools even opens). The panel can send PAUSE_RECORDING
 * via the background → content → inject custom event to flip this flag.
 */
let isCapturing = true;

// Expose a tiny control surface that the content script can reach via a
// CustomEvent dispatched on the window (the only safe cross-world channel
// besides postMessage). The content script fires:
//   window.dispatchEvent(new CustomEvent('__canvasLint:control', { detail: { cmd: 'pause' } }))
window.addEventListener('__canvasLint:control', (e: Event) => {
  const detail = (e as CustomEvent<{ cmd: string }>).detail;
  if (detail?.cmd === 'pause')  isCapturing = false;
  if (detail?.cmd === 'resume') isCapturing = true;
  if (detail?.cmd === 'reset')  isCapturing = true;
});

// ─── Identity Tracking ───────────────────────────────────────────────────────

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;

let nextCanvasId = 0;
const canvasIds = new WeakMap<AnyCanvas, number>();
/** Effective 2D context attributes, filled in by the getContext wrapper. */
const contextAttrs = new WeakMap<AnyCanvas, CanvasMeta['contextAttributes']>();

/**
 * Stable per-page id of a canvas. The first time a canvas is recorded its
 * metadata is posted once, as CANVAS_META, ahead of its first batch. Size is
 * read then, not at getContext, so the usual "getContext, then resize for DPR"
 * setup is already done.
 */
function getCanvasId(canvas: AnyCanvas): number {
  let id = canvasIds.get(canvas);
  if (id === undefined) {
    id = nextCanvasId++;
    canvasIds.set(canvas, id);
    const attached = canvas instanceof HTMLCanvasElement && canvas.isConnected;
    const msg: PageCanvasMetaMessage = {
      [PAGE_MESSAGE_SENTINEL]: true,
      type: 'CANVAS_META',
      payload: {
        canvasId:          id,
        kind:              canvas instanceof HTMLCanvasElement ? 'HTMLCanvasElement' : 'OffscreenCanvas',
        width:             canvas.width,
        height:            canvas.height,
        clientWidth:       attached ? canvas.clientWidth : null,
        clientHeight:      attached ? canvas.clientHeight : null,
        devicePixelRatio:  window.devicePixelRatio,
        contextAttributes: contextAttrs.get(canvas) ?? null,
      },
    };
    window.postMessage(msg, '*');
  }
  return id;
}

// ─── Path2D ──────────────────────────────────────────────────────────────────

/**
 * How each Path2D was built, as ops replay runs on a new Path2D: [method, ...args].
 * The string form is ['svg', d], always first; a copy, or addPath, inlines the
 * other path's ops as they were at that moment. Kept whether or not capture is
 * on: a path built while paused can be drawn later. Ops only grow, so their
 * count is the path's version.
 */
type PathOp = [string, ...unknown[]];
const pathOps = new WeakMap<Path2D, PathOp[]>();
const pathJson = new WeakMap<Path2D, { length: number; json: string }>();
const NativePath2D = Path2D;

window.Path2D = new Proxy(NativePath2D, {
  construct(target, args, newTarget) {
    const path = Reflect.construct(target, args, newTarget) as Path2D;
    const [src] = args;
    pathOps.set(path, src === undefined ? [] : src instanceof NativePath2D ? [...(pathOps.get(src) ?? [])] : [['svg', String(src)]]);
    return path;
  },
});

const PATH_METHODS = ['moveTo', 'lineTo', 'arc', 'arcTo', 'rect', 'roundRect', 'ellipse', 'bezierCurveTo', 'quadraticCurveTo', 'closePath', 'addPath'] as const;
for (const name of PATH_METHODS) {
  const proto = NativePath2D.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  const original = proto[name];
  proto[name] = function (this: Path2D, ...args: unknown[]) {
    const result = original.apply(this, args); // a throw (bad arguments) records nothing
    const ops = pathOps.get(this);
    // The browser ignores a call with a non-finite number; so does the record.
    if (ops && !args.some((v) => typeof v === 'number' && !Number.isFinite(v))) {
      ops.push(name === 'addPath' ? ['addPath', [...(pathOps.get(args[0] as Path2D) ?? [])], args[1]] : [name, ...args]);
    }
    return result;
  };
}

/** A path's ops as JSON, re-encoded only when it has grown. */
function pathData(path: Path2D): string | undefined {
  const ops = pathOps.get(path);
  if (!ops) return undefined;
  let cached = pathJson.get(path);
  if (!cached || cached.length !== ops.length) pathJson.set(path, cached = { length: ops.length, json: JSON.stringify(ops) });
  return cached.json;
}

// ─── Serialized References ───────────────────────────────────────────────────

/** object → its ref id and the data that id was issued for. */
const refRegistry = new WeakMap<object, { refId: string; data: string | undefined }>();
/** Ref ids: unique in this page load. Not crypto.randomUUID(): it only exists in a secure context, and a throw here would reach the page. */
const REF_PREFIX = Math.random().toString(36).slice(2, 10);
let nextRef = 0;

function getSerializedRef(obj: object): SerializedRef {
  const originalType = Object.prototype.toString.call(obj).slice(8, -1);

  // What replay needs to rebuild the object: an image's URL, a path's ops.
  let data: string | undefined;
  if (obj instanceof HTMLImageElement && obj.src) {
    data = obj.src;
  } else if (obj instanceof HTMLVideoElement && obj.currentSrc) {
    data = obj.currentSrc;
  } else if (obj instanceof NativePath2D) {
    data = pathData(obj);
  }

  // The worker keeps one data per refId, so an image whose src changed, or a path that grew, gets a new id.
  let entry = refRegistry.get(obj);
  if (!entry || entry.data !== data) {
    entry = { refId: `${REF_PREFIX}-${nextRef++}`, data };
    refRegistry.set(obj, entry);
  }

  return { __type: 'SerializedRef', refId: entry.refId, originalType, data };
}

/** A non-number argument as it is sent: primitives as-is, objects become opaque SerializedRef tokens. */
function serializeOther(arg: unknown): unknown {
  if (arg === null || (typeof arg !== 'object' && typeof arg !== 'function')) return arg;
  // Number arrays (e.g. setLineDash([4, 2])) structured-clone fine on
  // their own; wrapping them as a ref breaks replay, which needs a real
  // iterable array back.
  if (Array.isArray(arg) && arg.every((item) => typeof item === 'number')) return arg;
  return getSerializedRef(arg);
}

// ─── Micro-queue & rAF batching ──────────────────────────────────────────────

/**
 * Maximum commands buffered before forcing an eager flush.
 * Protects against synchronous bursts (e.g. procedural map generation) that
 * could fill memory before the next rAF callback fires. 4096, not 500: a
 * compact batch that size is ~30k numbers, and fewer messages per frame
 * measured faster (docs/PERF.md).
 */
const MAX_BATCH_SIZE = 4096;

/** method index → name, sent with every batch (see CommandBatch). */
const METHODS: string[] = [];

let nums: number[] = [];
let other: unknown[] = [];
let queued = 0;
let rafPending = false;
/** rAF flushes so far: the frame number of the commands now queued. */
let frameSeq = 0;
/** performance.now() at the first command of the frame now being recorded. */
let frameTime = 0;
/** Context of the previous recorded call in this batch; cleared per flush, so no canvas is kept alive. */
let lastCtx: Ctx2D | null = null;

/** Flush the accumulated batch in a single postMessage; `endOfFrame` for the rAF flush. */
function flushQueue(endOfFrame: boolean): void {
  if (queued > 0) {
    const msg: PageCommandBatchMessage = {
      [PAGE_MESSAGE_SENTINEL]: true,
      type: 'CANVAS_COMMAND_BATCH',
      payload: { frame: frameSeq, time: frameTime, methods: METHODS, nums, other },
    };
    nums = [];
    other = [];
    queued = 0;
    lastCtx = null; // every batch starts with its canvas
    // targetOrigin '*' is safe here: the content script validates the sentinel
    // and ONLY the isolated-world listener receives it — the host page cannot
    // intercept its own messages in a meaningful way because it already has full
    // DOM access. The data crossing this boundary contains no secrets.
    window.postMessage(msg, '*');
  }
  // Even with an empty queue (an eager flush took it all), the frame ends here.
  if (endOfFrame) {
    rafPending = false;
    frameSeq++;
  }
}

/**
 * Appends one call to the batch and schedules the rAF drain. `args` is only
 * read, never kept. Called only while capturing.
 */
function record(ctx: Ctx2D, method: number, args: ArrayLike<unknown>): void {
  if (ctx !== lastCtx) {
    // Before the call's header, so CANVAS_META goes out ahead of a canvas's first recorded batch.
    nums.push(-1 - getCanvasId(ctx.canvas));
    lastCtx = ctx;
  }
  const argc = Math.min(args.length, MAX_ARGS);
  const at = nums.length;
  nums.push(0);
  let mask = 0;
  for (let i = 0; i < argc; i++) {
    const v = args[i];
    if (typeof v === 'number') { nums.push(v); mask |= 1 << i; }
    else other.push(serializeOther(v));
  }
  nums[at] = method + METHOD_SPAN * (argc + ARGC_SPAN * mask);

  if (!rafPending) {
    rafPending = true;
    frameTime = performance.now();
    requestAnimationFrame(() => flushQueue(true));
  }
  // Eager flush on burst to prevent unbounded memory growth; the frame stays open
  if (++queued >= MAX_BATCH_SIZE) flushQueue(false);
}

/** Index of a method name in METHODS (both prototypes share names). */
function methodId(name: string): number {
  const i = METHODS.indexOf(name);
  return i >= 0 ? i : METHODS.push(name) - 1;
}

// ─── getContext: 2d only ─────────────────────────────────────────────────────

const PROTOS: any[] = [CanvasRenderingContext2D.prototype, OffscreenCanvasRenderingContext2D.prototype];

// Native getContextAttributes per context prototype, taken before the loop below wraps it.
const nativeGetAttrs = new Map<object, () => CanvasRenderingContext2DSettings>(
  PROTOS.map((proto) => [proto, proto.getContextAttributes]),
);

for (const proto of [HTMLCanvasElement.prototype, OffscreenCanvas.prototype] as any[]) {
  const original = proto.getContext;
  proto.getContext = function (this: AnyCanvas, ...args: any[]) {
    const ctx = original.apply(this, args);
    // Only 2D contexts have an entry; webgl, webgpu, bitmaprenderer come back untouched.
    const getAttrs = ctx && nativeGetAttrs.get(Object.getPrototypeOf(ctx));
    if (getAttrs && !contextAttrs.has(this)) {
      const { alpha, willReadFrequently, desynchronized, colorSpace } = getAttrs.call(ctx);
      contextAttrs.set(this, { alpha, willReadFrequently, desynchronized, colorSpace });
    }
    return ctx;
  };
}

// ─── Every method and setter on both 2D context prototypes ───────────────────

/** A setter's value, passed to record() without allocating an array per call. */
const ONE: unknown[] = [undefined];

for (const proto of PROTOS) {
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (name === 'constructor') continue;
    const descriptor = Object.getOwnPropertyDescriptor(proto, name)!;

    if (typeof descriptor.value === 'function') {
      // Read-only methods (READ_ONLY_METHODS) are recorded too; replay skips them.
      // drawImage too: its arity variant (drawImage:3/5/9) is derived from argc when decoding.
      const original = descriptor.value;
      const id = methodId(name);
      proto[name] = function (this: Ctx2D, ...args: unknown[]) {
        // ❗ Execute original FIRST — always — even if capture is off.
        //    We never sacrifice correctness of the host page.
        const result = original.apply(this, args);
        if (isCapturing) try { record(this, id, args); } catch { /* a capture bug must never reach the page */ }
        return result;
      };
    } else if (descriptor.set) {
      // The getter-only `canvas` has no setter and is left alone.
      const originalSet = descriptor.set;
      const id = methodId(`set:${name}`);
      Object.defineProperty(proto, name, {
        ...descriptor,
        set(this: Ctx2D, val: unknown) {
          originalSet.call(this, val);
          if (!isCapturing) return;
          ONE[0] = val;
          try { record(this, id, ONE); } catch { /* as above */ }
          ONE[0] = undefined;
        },
      });
    }
  }
}

// ─── Init ────────────────────────────────────────────────────────────────────

console.debug('[CanvasLint:Inject] 2D context proxy active — rAF batching enabled.');
