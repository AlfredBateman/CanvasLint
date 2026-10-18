/**
 * replayEngine.ts
 *
 * Pure (non-React) replay executor — the deterministic command player.
 *
 * ── What "deterministic replay" means here ───────────────────────────────────
 * To show one frame at step N, we:
 *   1. ctx.reset(): pixels, state stack, clip, current path and every property
 *      back to a freshly-created canvas's.
 *   2. Execute the frame's commands 0 … N in emission order.
 * State set in earlier frames (transform, styles) is not carried over.
 * Moving forward within the same frame skips 1 and runs only the new commands
 * (createReplayer). There are no pixel checkpoints: the context state a step
 * needs (transform, styles, clip, the current path) can't be read back from pixels.
 *
 * This correctly reconstructs the pixel output at any point because Canvas 2D
 * is an immediate-mode API with no retained scene graph — every visible pixel
 * is the product of the command stream that produced it.
 *
 * ── Asset resolution ─────────────────────────────────────────────────────────
 * drawImage commands carry a SerializedRef; the frame's `assets` map its refId
 * to the image src URL (captured from HTMLImageElement.src at intercept time).
 * We maintain an in-memory image cache (URL → HTMLImageElement) and resolve
 * each ref before executing. On cache miss we start a load and skip the draw
 * with a warning, so replay is never blocked.
 *
 * ── Performance ──────────────────────────────────────────────────────────────
 * Executing N commands is O(N), and N is one frame's commands; a forward step
 * within the frame is O(steps moved).
 * - We execute on the calling microtask (no workers, no setTimeout) so jank
 *   appears as a blocked frame rather than a visual glitch between frames.
 * - A dedicated OffscreenCanvas path is a future optimisation (requires the
 *   background worker to hold the canvas, which conflicts with the buffer model).
 *
 * ── SerializedRef handling ───────────────────────────────────────────────────
 * Objects cross the port boundary as refs. A ref's `data` (in the frame's
 * assets) rebuilds it where it can: an image URL becomes an HTMLImageElement
 * via the async cache, a Path2D's recorded ops a new Path2D. Gradients,
 * patterns and ImageData have no data: the command is skipped with a warning
 * (a style falls back to transparent).
 *
 * This file exports:
 *   createReplayer()   → replayCommands(ctx, commands, endIndex, assets)
 */

import { READ_ONLY_METHODS, type CanvasCommand, type SerializedRef } from '../types/canvas-commands';
import { readState, type StateSnapshot } from './contextState';

/** refId → data (image src) for the refs of the frame being replayed. */
type Assets = Record<string, string>;

// ─── Warning output ───────────────────────────────────────────────────────────

export type ReplayWarningKind =
  | 'unresolved-ref'   // Object ref can't be restored (gradient, pattern, path2D)
  | 'async-asset'      // Image URL not yet loaded; draw skipped
  | 'state-stack-drift'// save/restore mismatch detected
  | 'unknown-command'; // Method not handled (future-proofing)

export interface ReplayIssue {
  kind:    ReplayWarningKind;
  message: string;
  atIndex: number;
}

// ─── Image cache ─────────────────────────────────────────────────────────────

/** URL → loaded HTMLImageElement (or null while loading) */
const imageCache = new Map<string, HTMLImageElement | null>();
const loadListeners = new Set<() => void>();

/** Calls `cb` whenever an image finishes loading: a replay that skipped it must run again from the start. */
export function onImageLoaded(cb: () => void): () => void {
  loadListeners.add(cb);
  return () => { loadListeners.delete(cb); };
}

function loadImage(url: string): HTMLImageElement | null {
  if (imageCache.has(url)) return imageCache.get(url) ?? null;

  // Start loading; return null for this replay pass
  imageCache.set(url, null);
  const img = new Image();
  img.onload  = () => { imageCache.set(url, img); loadListeners.forEach((cb) => cb()); };
  img.onerror = () => imageCache.delete(url); // retry next replay
  img.crossOrigin = 'anonymous';
  img.src = url;
  return null;
}

// ─── Ref resolution ──────────────────────────────────────────────────────────

const CANVAS_SOURCES: ReadonlySet<string> = new Set(['HTMLCanvasElement', 'OffscreenCanvas']);

/**
 * Attempts to resolve a SerializedRef to a usable value for the replay ctx.
 * Returns the resolved value, or null if it cannot be resolved (caller skips).
 */
function resolveRef(
  ref: SerializedRef,
  issues: ReplayIssue[],
  cmdIndex: number,
  assets: Assets,
): HTMLImageElement | null {
  // Images/videos: the src URL captured at intercept time
  const data = assets[ref.refId];
  if (data && (ref.originalType === 'HTMLImageElement' || ref.originalType === 'HTMLVideoElement')) {
    // The URL comes from the page (or a forged message): load only web and inline images, never file:, chrome-extension:, …
    if (!/^(https?:|data:image\/)/i.test(data)) {
      issues.push({ kind: 'unresolved-ref', message: `Image not loaded: only http(s) and data:image URLs are (${data.slice(0, 40)})`, atIndex: cmdIndex });
      return null;
    }
    const img = loadImage(data);
    if (!img) {
      issues.push({
        kind:    'async-asset',
        message: `Image not yet loaded: ${data}`,
        atIndex: cmdIndex,
      });
      return null;
    }
    return img;
  }

  // Gradients, patterns, Path2D objects cannot be reconstructed; nor can another
  // canvas's pixels (its own frames are not replayed into it here).
  issues.push({
    kind:    'unresolved-ref',
    message: CANVAS_SOURCES.has(ref.originalType)
      ? 'drawImage from a canvas is not replayed'
      : `Cannot restore ${ref.originalType} (refId: ${ref.refId.slice(0, 8)}…)`,
    atIndex: cmdIndex,
  });
  return null;
}

// ─── Path2D ───────────────────────────────────────────────────────────────────

const isRef = (v: unknown): v is SerializedRef =>
  typeof v === 'object' && v !== null && (v as SerializedRef).__type === 'SerializedRef';

const PATH_METHODS: ReadonlySet<string> = new Set([
  'moveTo', 'lineTo', 'arc', 'arcTo', 'rect', 'roundRect', 'ellipse', 'bezierCurveTo', 'quadraticCurveTo', 'closePath',
]);

/** A new Path2D from the ops the inject script recorded (its `data`): ['svg', d] first, then [method, ...args]. */
function buildPath(ops: unknown): Path2D {
  if (!Array.isArray(ops)) throw new TypeError('path data is not a list');
  const [head] = ops;
  const path = Array.isArray(head) && head[0] === 'svg' && typeof head[1] === 'string' ? new Path2D(head[1]) : new Path2D();
  for (const op of ops) {
    if (!Array.isArray(op)) continue;
    const [method, ...args] = op;
    if (method === 'addPath') path.addPath(buildPath(args[0]), args[1] ?? undefined);
    else if (PATH_METHODS.has(method)) (path as unknown as Record<string, (...a: unknown[]) => void>)[method](...args);
  }
  return path;
}

/** The Path2D a fill/stroke/clip was given, or null (warned) when its ops did not arrive. */
function resolvePath(ref: SerializedRef, issues: ReplayIssue[], cmdIndex: number, assets: Assets): Path2D | null {
  const data = assets[ref.refId];
  if (ref.originalType === 'Path2D' && data) return buildPath(JSON.parse(data)); // a bad one throws: advance() skips the command
  issues.push({ kind: 'unresolved-ref', message: `Cannot restore ${ref.originalType} (refId: ${ref.refId.slice(0, 8)}…)`, atIndex: cmdIndex });
  return null;
}

/**
 * Convert a serialized style value back to something ctx can use.
 * Returns a CSS color string, or a fallback if the ref is unresolvable.
 */
function resolveStyle(
  val: string | SerializedRef,
  issues: ReplayIssue[],
  cmdIndex: number,
): string | CanvasGradient | CanvasPattern {
  if (typeof val === 'string') return val;
  // Gradient/pattern refs cannot be replayed — use transparent as fallback
  issues.push({
    kind:    'unresolved-ref',
    message: `Cannot restore ${val.originalType} gradient/pattern — using transparent`,
    atIndex: cmdIndex,
  });
  return 'transparent';
}

// ─── Command executor (the switch) ────────────────────────────────────────────

/**
 * Executes a single CanvasCommand against `ctx`.
 * Mutates `issues[]` on any warning condition.
 * Returns false if the command was skipped entirely.
 */
function executeCommand(
  ctx:     CanvasRenderingContext2D,
  cmd:     CanvasCommand,
  issues:  ReplayIssue[],
  idx:     number,
  assets:  Assets,
): boolean {
  if (READ_ONLY_METHODS.has(cmd.method)) return true; // nothing to replay

  switch (cmd.method) {
    // ── Path construction ────────────────────────────────────────────────
    case 'beginPath':         ctx.beginPath(); break;
    case 'closePath':         ctx.closePath(); break;
    case 'moveTo':            ctx.moveTo(...cmd.args); break;
    case 'lineTo':            ctx.lineTo(...cmd.args); break;
    case 'bezierCurveTo':     ctx.bezierCurveTo(...cmd.args); break;
    case 'quadraticCurveTo':  ctx.quadraticCurveTo(...cmd.args); break;
    case 'arc':               ctx.arc(...cmd.args); break;
    case 'arcTo':             ctx.arcTo(...cmd.args); break;
    case 'ellipse':           ctx.ellipse(...cmd.args); break;
    case 'rect':              ctx.rect(...cmd.args); break;

    // ── Painting ────────────────────────────────────────────────────────
    case 'fillRect':          ctx.fillRect(...cmd.args); break;
    case 'strokeRect':        ctx.strokeRect(...cmd.args); break;
    case 'clearRect':         ctx.clearRect(...cmd.args); break;
    case 'fillText':          ctx.fillText(...cmd.args); break;
    case 'strokeText':        ctx.strokeText(...cmd.args); break;

    case 'fill': {
      const [first, rule] = cmd.args;
      if (!isRef(first)) { ctx.fill(...(cmd.args as [] | [CanvasFillRule])); break; }
      const path = resolvePath(first, issues, idx, assets);
      if (!path) return false;
      ctx.fill(path, rule);
      break;
    }

    case 'stroke': {
      const [first] = cmd.args;
      if (!isRef(first)) { ctx.stroke(); break; }
      const path = resolvePath(first, issues, idx, assets);
      if (!path) return false;
      ctx.stroke(path);
      break;
    }

    // ── drawImage (three arities) ────────────────────────────────────────
    case 'drawImage:3': {
      const [imgRef, dx, dy] = cmd.args;
      const img = resolveRef(imgRef, issues, idx, assets);
      if (!img) return false;
      ctx.drawImage(img, dx, dy);
      break;
    }
    case 'drawImage:5': {
      const [imgRef, dx, dy, dw, dh] = cmd.args;
      const img = resolveRef(imgRef, issues, idx, assets);
      if (!img) return false;
      ctx.drawImage(img, dx, dy, dw, dh);
      break;
    }
    case 'drawImage:9': {
      const [imgRef, sx, sy, sw, sh, dx, dy, dw, dh] = cmd.args;
      const img = resolveRef(imgRef, issues, idx, assets);
      if (!img) return false;
      ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
      break;
    }

    // ── putImageData ─────────────────────────────────────────────────────
    case 'putImageData': {
      // ImageData ref — cannot cross the port boundary, skip
      issues.push({
        kind:    'unresolved-ref',
        message: `putImageData: ImageData cannot be replayed (opaque ref at ${idx})`,
        atIndex: idx,
      });
      return false;
    }

    // ── State ────────────────────────────────────────────────────────────
    case 'save':    ctx.save(); break;
    case 'restore': ctx.restore(); break;

    case 'clip': {
      const [first, rule] = cmd.args;
      if (!isRef(first)) { ctx.clip(...(cmd.args as [] | [CanvasFillRule])); break; }
      const path = resolvePath(first, issues, idx, assets);
      if (!path) return false;
      ctx.clip(path, rule);
      break;
    }

    // ── Transform ────────────────────────────────────────────────────────
    case 'translate':     ctx.translate(...cmd.args); break;
    case 'rotate':        ctx.rotate(...cmd.args); break;
    case 'scale':         ctx.scale(...cmd.args); break;
    case 'transform':     ctx.transform(...cmd.args); break;
    case 'setTransform':  ctx.setTransform(...cmd.args); break;
    case 'resetTransform': ctx.resetTransform(); break;

    // ── setLineDash ──────────────────────────────────────────────────────
    case 'setLineDash': ctx.setLineDash(cmd.args[0]); break;

    // ── Property setters ─────────────────────────────────────────────────
    case 'set:fillStyle':   ctx.fillStyle   = resolveStyle(cmd.value, issues, idx); break;
    case 'set:strokeStyle': ctx.strokeStyle = resolveStyle(cmd.value, issues, idx); break;

    case 'set:globalAlpha':              ctx.globalAlpha              = cmd.value; break;
    case 'set:lineWidth':                ctx.lineWidth                = cmd.value; break;
    case 'set:lineCap':                  ctx.lineCap                  = cmd.value; break;
    case 'set:lineJoin':                 ctx.lineJoin                 = cmd.value; break;
    case 'set:miterLimit':               ctx.miterLimit               = cmd.value; break;
    case 'set:lineDashOffset':           ctx.lineDashOffset           = cmd.value; break;
    case 'set:shadowColor':              ctx.shadowColor              = cmd.value; break;
    case 'set:shadowBlur':               ctx.shadowBlur               = cmd.value; break;
    case 'set:shadowOffsetX':            ctx.shadowOffsetX            = cmd.value; break;
    case 'set:shadowOffsetY':            ctx.shadowOffsetY            = cmd.value; break;
    case 'set:font':                     ctx.font                     = cmd.value; break;
    case 'set:textAlign':                ctx.textAlign                = cmd.value; break;
    case 'set:textBaseline':             ctx.textBaseline             = cmd.value; break;
    case 'set:globalCompositeOperation': ctx.globalCompositeOperation = cmd.value; break;
    case 'set:imageSmoothingEnabled':    ctx.imageSmoothingEnabled    = cmd.value; break;
    case 'set:imageSmoothingQuality':    ctx.imageSmoothingQuality    = cmd.value; break;
    case 'set:direction':                ctx.direction                = cmd.value; break;
    case 'set:filter':                   ctx.filter                   = cmd.value; break;

    default:
      issues.push({
        kind:    'unknown-command',
        message: `Unknown command method: ${(cmd as any).method}`,
        atIndex: idx,
      });
      return false;
  }

  return true;
}

// ─── Public API ───────────────────────────────────────────────────────────────

export interface ReplayResult {
  /** Commands successfully executed. */
  executed: number;
  /** Commands skipped (unresolvable refs, unknown methods). */
  skipped:  number;
  /** Wall-clock time of this call in milliseconds. */
  durationMs: number;
  /** Warnings generated. */
  issues: ReplayIssue[];
  /** Index of the last command run (-1: none). */
  index: number;
  /** Context state after that command. */
  state: StateSnapshot;
  /** Context state after the command before it (null when `index` is -1). */
  prev: StateSnapshot | null;
}

/** Where the previous replay left `ctx`: the frame, the last command run, and its totals so far. */
interface Cursor {
  ctx:      CanvasRenderingContext2D;
  commands: CanvasCommand[];
  assets:   Assets;
  width:    number;
  height:   number;
  end:      number;
  executed: number;
  skipped:  number;
  issues:   ReplayIssue[];
  /** save() calls not yet restored, as the context counts them (restore() on an empty stack does nothing). */
  depth:    number;
  /** State after command `end`, and after `end - 1`. */
  state:    StateSnapshot;
  prev:     StateSnapshot | null;
}

/**
 * Returns a replayer that draws `commands[0..endIndex]` onto `ctx`.
 *
 * Scrubbing forward within the same frame continues from the previous call's
 * cursor: only the new commands run. Going backward, another frame (or a
 * refetched one: a new array), another context, or a resized bitmap (which
 * clears it) resets the context and replays from command 0.
 * An image that was still loading stays skipped until such a full replay.
 */
export function createReplayer() {
  let cursor: Cursor | null = null;

  return function replayCommands(
    ctx:      CanvasRenderingContext2D,
    commands: CanvasCommand[],
    endIndex: number,
    assets:   Assets,
  ): ReplayResult {
    const t0    = performance.now();
    const limit = Math.min(endIndex, commands.length - 1);
    const { width, height } = ctx.canvas;

    const c = cursor;
    if (!c || c.ctx !== ctx || c.commands !== commands || c.assets !== assets
        || c.width !== width || c.height !== height || limit < c.end) {
      ctx.reset();
      cursor = { ctx, commands, assets, width, height, end: -1, executed: 0, skipped: 0, issues: [], depth: 0, state: readState(ctx, 0), prev: null };
    }
    const cur = cursor!;

    // Stop one short so the state before the selected command is read too; a forward step of one reuses it.
    if (limit - 1 > cur.end) advance(cur, limit - 1);
    if (limit > cur.end) advance(cur, limit);

    return {
      executed:   cur.executed,
      skipped:    cur.skipped,
      durationMs: performance.now() - t0,
      issues:     [...cur.issues],
      index:      cur.end,
      state:      cur.state,
      prev:       cur.prev,
    };
  };
}

/** Runs commands `cur.end + 1 … to`, then reads the state; the state before the run becomes `cur.prev`. */
function advance(cur: Cursor, to: number): void {
  const { ctx, commands } = cur;
  const before = cur.state;
  for (let i = cur.end + 1; i <= to; i++) {
    try {
      if (executeCommand(ctx, commands[i], cur.issues, i, cur.assets)) cur.executed++; else cur.skipped++;
      if (commands[i].method === 'save') cur.depth++;
      else if (commands[i].method === 'restore' && cur.depth > 0) cur.depth--;
    } catch (err) {
      console.warn(`[CanvasLint] replay: skipping command at ${i} (${commands[i].method})`, err);
      cur.issues.push({
        kind:    'unknown-command',
        message: `${commands[i].method} threw during replay and was skipped: ${err}`,
        atIndex: i,
      });
      cur.skipped++;
    }
  }
  cur.end   = to;
  cur.prev  = before;
  cur.state = readState(ctx, cur.depth);
}
