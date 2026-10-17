/**
 * CanvasLint Injection Script — MAIN world
 *
 * Manifest content script, "world": "MAIN", "run_at": "document_start", so the
 * prototypes are wrapped before any page script runs. Wraps every method and
 * setter of CanvasRenderingContext2D and OffscreenCanvasRenderingContext2D, plus
 * getContext('2d') (list: docs/DECISIONS.md).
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
 *   MAX_BATCH_SIZE (500) — if the queue fills before rAF fires (e.g. a
 *     synchronous burst during page load) we flush eagerly to prevent unbounded
 *     memory growth.
 *   isCapturing flag — postMessage cost is zero while paused/idle.
 *
 * ── Data flow ────────────────────────────────────────────────────────────────
 *   Prototype intercept → commandQueue[] → rAF drain → postMessage(batch)
 *   → content/index.ts → Port.postMessage → background/index.ts → CircularBuffer
 */

import {
  PAGE_MESSAGE_SENTINEL,
  type CanvasMeta,
  type PageCanvasMetaMessage,
  type PageCommandBatchMessage,
} from '../types/messages';
import type { CanvasCommand, CommandIndex, SerializedRef } from '../types/canvas-commands';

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
  if (detail?.cmd === 'reset') {
    isCapturing = true;
    logicalCommandIndex = 0;
  }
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

let logicalCommandIndex: CommandIndex = 0;
function nextIndex(): CommandIndex {
  return logicalCommandIndex++;
}

// ─── Serialized References ───────────────────────────────────────────────────

const refRegistry = new WeakMap<object, string>();

function getSerializedRef(obj: object): SerializedRef {
  let refId = refRegistry.get(obj);
  if (!refId) {
    refId = crypto.randomUUID();
    refRegistry.set(obj, refId);
  }

  const originalType = Object.prototype.toString.call(obj).slice(8, -1);

  // Capture asset URL for replay: if the replay engine can load this URL
  // it can reconstruct an HTMLImageElement and execute the draw correctly.
  let data: string | undefined;
  if (obj instanceof HTMLImageElement && obj.src) {
    data = obj.src;
  } else if (obj instanceof HTMLVideoElement && obj.currentSrc) {
    data = obj.currentSrc;
  }

  return { __type: 'SerializedRef', refId, originalType, data };
}

/** Primitive pass-through; objects become opaque SerializedRef tokens. */
function serializeArgs(args: any[]): any[] {
  return args.map((arg) => {
    if (arg === null || arg === undefined) return arg;
    // Number arrays (e.g. setLineDash([4, 2])) structured-clone fine on
    // their own; wrapping them as a ref breaks replay, which needs a real
    // iterable array back.
    if (Array.isArray(arg) && arg.every((item) => typeof item === 'number')) return arg;
    if (typeof arg === 'object' || typeof arg === 'function') return getSerializedRef(arg);
    return arg;
  });
}

// ─── Micro-queue & rAF batching ──────────────────────────────────────────────

/**
 * Maximum commands buffered before forcing an eager flush.
 * Protects against synchronous bursts (e.g. procedural map generation) that
 * could fill memory before the next rAF callback fires.
 */
const MAX_BATCH_SIZE = 500;

let commandQueue: CanvasCommand[] = [];
let rafPending = false;

/** Flush the accumulated queue in a single postMessage. */
function flushQueue(): void {
  rafPending = false;
  if (commandQueue.length === 0) return;

  const batch = commandQueue;
  commandQueue = [];

  const msg: PageCommandBatchMessage = {
    [PAGE_MESSAGE_SENTINEL]: true,
    type: 'CANVAS_COMMAND_BATCH',
    payload: batch,
  };

  // targetOrigin '*' is safe here: the content script validates the sentinel
  // and ONLY the isolated-world listener receives it — the host page cannot
  // intercept its own messages in a meaningful way because it already has full
  // DOM access. The data crossing this boundary contains no secrets.
  window.postMessage(msg, '*');
}

/** Enqueue a command; schedule a rAF drain if one isn't already pending. */
function enqueue(command: CanvasCommand): void {
  if (!isCapturing) return;

  commandQueue.push(command);

  // Eager flush on burst to prevent unbounded memory growth
  if (commandQueue.length >= MAX_BATCH_SIZE) {
    flushQueue();
    return;
  }

  if (!rafPending) {
    rafPending = true;
    requestAnimationFrame(flushQueue);
  }
}

// ─── Command Builder ─────────────────────────────────────────────────────────

/** Stamps timestamp, index, canvasId onto a partial payload and enqueues it. */
function emitCommand(
  basePayload: Omit<CanvasCommand, 'timestamp' | 'index' | 'canvasId'>,
  canvas: AnyCanvas
): void {
  // Before getCanvasId, so CANVAS_META goes out with a canvas's first *recorded* command.
  if (!isCapturing) return;

  const command = {
    ...basePayload,
    timestamp: performance.now(),
    index:     nextIndex(),
    canvasId:  getCanvasId(canvas),
  } as CanvasCommand;

  enqueue(command);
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

/**
 * Methods that read without changing the context or its pixels. The call is
 * still recorded (for lint: readbacks, measureText in a loop) but flagged
 * readOnly so replay skips it. The page always gets the native return value.
 */
const READ_ONLY_METHODS = new Set([
  'createConicGradient', 'createImageData', 'createLinearGradient', 'createPattern',
  'createRadialGradient', 'getContextAttributes', 'getImageData', 'getLineDash',
  'getTransform', 'isContextLost', 'isPointInPath', 'isPointInStroke', 'measureText',
]);

/** Wrapped by hand below (drawImage arity variants, save-depth tracking). */
const EXPLICIT = new Set(['constructor', 'drawImage', 'save', 'restore']);

/**
 * Per-context save-depth counter.
 * save() pushes, restore() pops. If restore() is called at depth 0 the
 * context silently no-ops; we log the same phantom restore so the panel can
 * detect "stack drift" and emit a ReplayWarning (PRD §5).
 */
const saveDepths = new WeakMap<Ctx2D, number>();

function getSaveDepth(ctx: Ctx2D): number {
  return saveDepths.get(ctx) ?? 0;
}

for (const proto of PROTOS) {
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (EXPLICIT.has(name)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(proto, name)!;

    if (typeof descriptor.value === 'function') {
      const original = descriptor.value;
      const flags = READ_ONLY_METHODS.has(name) ? { readOnly: true } : {};
      proto[name] = function (this: Ctx2D, ...args: any[]) {
        // ❗ Execute original FIRST — always — even if capture is off.
        //    We never sacrifice correctness of the host page.
        const result = original.apply(this, args);
        if (name === 'reset') saveDepths.delete(this);
        emitCommand({ method: name, args: serializeArgs(args), ...flags } as any, this.canvas);
        return result;
      };
    } else if (descriptor.set) {
      // The getter-only `canvas` has no setter and is left alone.
      const originalSet = descriptor.set;
      Object.defineProperty(proto, name, {
        ...descriptor,
        set(this: Ctx2D, val: any) {
          originalSet.call(this, val);
          const serializedVal = (typeof val === 'object' && val !== null)
            ? getSerializedRef(val)
            : val;
          emitCommand({ method: `set:${name}`, value: serializedVal } as any, this.canvas);
        },
      });
    }
  }

  // ── drawImage (three arity overloads) ──────────────────────────────────
  const originalDrawImage = proto.drawImage;
  proto.drawImage = function (this: Ctx2D, ...args: any[]) {
    const result = originalDrawImage.apply(this, args);

    let variant: 'drawImage:3' | 'drawImage:5' | 'drawImage:9' = 'drawImage:3';
    if (args.length >= 9) variant = 'drawImage:9';
    else if (args.length >= 5) variant = 'drawImage:5';

    emitCommand({ method: variant, args: serializeArgs(args) } as any, this.canvas);
    return result;
  };

  // ── save / restore — explicit with save-depth tracking ─────────────────
  const originalSave = proto.save;
  proto.save = function (this: Ctx2D) {
    originalSave.call(this);
    saveDepths.set(this, getSaveDepth(this) + 1);
    emitCommand({ method: 'save', args: [], saveDepthAfter: getSaveDepth(this) } as any, this.canvas);
  };

  const originalRestore = proto.restore;
  proto.restore = function (this: Ctx2D) {
    const depthBefore = getSaveDepth(this);

    originalRestore.call(this);

    // Track the new depth (min 0 — native context enforces the floor)
    const depthAfter = Math.max(0, depthBefore - 1);
    saveDepths.set(this, depthAfter);

    emitCommand({
      method: 'restore',
      args: [],
      saveDepthAfter: depthAfter,
      // Flag stack drift so the background parser can emit a warning
      stackDrift: depthBefore === 0,
    } as any, this.canvas);
  };
}

// ─── Init ────────────────────────────────────────────────────────────────────

console.debug('[CanvasLint:Inject] 2D context proxy active — rAF batching enabled.');
