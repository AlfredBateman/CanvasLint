/**
 * Bounded capture history of one tab.
 *
 * Frames are kept in arrival order and evicted whole, oldest first, once the
 * tab holds more than `maxFrames` frames or more than `maxBytes` approximate
 * bytes. Adding a command is O(1) amortised: nothing copies the history (S6).
 *
 * Refs are interned: one entry per refId holds the ref and its `data` (an image
 * src can be a multi-MB data: URL), counted once; commands point at a shared
 * stub without `data`. An entry is dropped when the last command using it is
 * evicted.
 *
 * Bytes are an estimate of the retained heap, not a measurement: 2 per string
 * char, 8 per number, boolean or ref pointer, 16 per object or array plus 8 per
 * member.
 */

import type { CanvasCommand, CapturedCommand, SerializedRef } from '../types/canvas-commands';
import type { Frame } from '../types/messages';

export const MAX_FRAMES = 10_000;
export const MAX_BYTES  = 32 * 1024 * 1024;

/** Array FIFO with O(1) amortised shift: the dead prefix is dropped once it is half the array. */
export class Queue<T> {
  private items: (T | undefined)[] = [];
  private head = 0;

  get length(): number { return this.items.length - this.head; }

  push(item: T): void { this.items.push(item); }

  at(i: number): T | undefined {
    return i >= 0 && i < this.length ? this.items[this.head + i] : undefined;
  }

  shift(): T | undefined {
    if (this.length === 0) return undefined;
    const item = this.items[this.head];
    this.items[this.head++] = undefined;
    if (this.head * 2 >= this.items.length) {
      this.items = this.items.slice(this.head);
      this.head = 0;
    }
    return item;
  }
}

interface StoredFrame extends Frame {
  readonly commands: CanvasCommand[];
  /** The inject script's flush number: batches with the same number belong to one frame. */
  readonly seq: number;
  /** This frame's commands plus the refs it interned first; only used for the per-frame cap. */
  bytes: number;
  truncated?: true;
}

interface RefEntry {
  readonly stub: SerializedRef;
  readonly data: string | undefined;
  readonly bytes: number;
  uses: number;
}

const isRef = (v: unknown): v is SerializedRef =>
  typeof v === 'object' && v !== null && (v as SerializedRef).__type === 'SerializedRef';

/** Approximate bytes of a value; a ref counts as a pointer (its contents are interned). */
export function approxBytes(v: unknown): number {
  if (typeof v === 'string') return 16 + 2 * v.length;
  if (typeof v !== 'object' || v === null || isRef(v)) return 8;
  let n = 16;
  for (const x of Object.values(v)) n += 8 + approxBytes(x);
  return n;
}

/** Visits the top-level slots of a command that can hold a ref (serializeArgs only makes refs there). */
function eachRefSlot(cmd: { args?: unknown[]; value?: unknown }, fn: (v: unknown) => unknown): void {
  if (cmd.args) for (let i = 0; i < cmd.args.length; i++) cmd.args[i] = fn(cmd.args[i]);
  if ('value' in cmd) cmd.value = fn(cmd.value);
}

export class History {
  /** Approximate bytes held: commands plus interned refs. */
  bytes = 0;
  /** True once a frame has been evicted. */
  evicted = false;

  private readonly order = new Queue<StoredFrame>();
  private readonly canvases = new Map<number, { frames: Queue<StoredFrame>; nextId: number }>();
  private readonly refs = new Map<string, RefEntry>();

  constructor(
    private readonly maxFrames = MAX_FRAMES,
    private readonly maxBytes  = MAX_BYTES,
  ) {}

  get frameCount(): number { return this.order.length; }

  /** Adds one command to its canvas's frame for flush `seq`, opening a new frame when the flush changed. */
  push(seq: number, captured: CapturedCommand): void {
    const { canvasId, timestamp, ...command } = captured;
    let canvas = this.canvases.get(canvasId);
    if (!canvas) this.canvases.set(canvasId, canvas = { frames: new Queue(), nextId: 0 });

    let frame = canvas.frames.at(canvas.frames.length - 1);
    if (!frame || frame.seq !== seq) {
      frame = { id: canvas.nextId++, canvasId, timestamp, commands: [], seq, bytes: 0 };
      canvas.frames.push(frame);
      this.order.push(frame);
    }
    // ponytail: a frame over the byte cap keeps its first commands only; split frames if that bites.
    if (frame.bytes >= this.maxBytes) { frame.truncated = true; return; }

    let size = approxBytes(command);
    eachRefSlot(command as { args?: unknown[]; value?: unknown }, (v) => {
      if (!isRef(v)) return v;
      let entry = this.refs.get(v.refId);
      if (!entry) {
        const stub: SerializedRef = { __type: 'SerializedRef', refId: v.refId, originalType: v.originalType };
        entry = { stub, data: v.data, bytes: approxBytes(Object.values(v)), uses: 0 };
        this.refs.set(v.refId, entry);
        size += entry.bytes;
      }
      entry.uses++;
      return entry.stub;
    });
    frame.commands.push(command as CanvasCommand);
    frame.bytes += size;
    this.bytes  += size;

    // The newest frame stays even when over the cap, so a frame is never lost while it is being built.
    while ((this.order.length > this.maxFrames || this.bytes > this.maxBytes) && this.order.length > 1) {
      this.evictOldest();
    }
  }

  private evictOldest(): void {
    const frame = this.order.shift()!;
    this.canvases.get(frame.canvasId)!.frames.shift(); // the oldest frame overall is also its canvas's oldest
    this.evicted = true;
    for (const command of frame.commands) {
      this.bytes -= approxBytes(command);
      eachRefSlot(command as { args?: unknown[]; value?: unknown }, (v) => {
        if (!isRef(v)) return v;
        const entry = this.refs.get(v.refId)!;
        if (--entry.uses === 0) {
          this.refs.delete(v.refId);
          this.bytes -= entry.bytes;
        }
        return v;
      });
    }
  }

  listFrames(canvasId: number): { firstId: number; lastId: number } | null {
    const frames = this.canvases.get(canvasId)?.frames;
    if (!frames?.length) return null;
    return { firstId: frames.at(0)!.id, lastId: frames.at(frames.length - 1)!.id };
  }

  getFrame(canvasId: number, frameId: number): { frame: Frame; assets: Record<string, string> } | null {
    const frames = this.canvases.get(canvasId)?.frames;
    const first = frames?.at(0);
    const stored = first && frames!.at(frameId - first.id);
    if (!stored) return null;

    const assets: Record<string, string> = {};
    for (const command of stored.commands) {
      eachRefSlot(command as { args?: unknown[]; value?: unknown }, (v) => {
        const data = isRef(v) ? this.refs.get(v.refId)?.data : undefined;
        if (data !== undefined) assets[(v as SerializedRef).refId] = data;
        return v;
      });
    }
    const { id, timestamp, commands, truncated } = stored;
    return { frame: { id, canvasId, timestamp, commands, ...(truncated && { truncated }) }, assets };
  }
}
