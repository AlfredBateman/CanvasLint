/**
 * Bounded capture history of one tab.
 *
 * Frames are kept in arrival order and evicted whole, oldest first, once the
 * tab holds more than `maxFrames` frames or more than `maxBytes` approximate
 * bytes. Adding a batch is O(its size) and O(1) amortised in the history:
 * nothing copies the history (S6).
 *
 * Frames hold the compact chunks they arrived in (../types/batch.ts): a batch
 * for one canvas is kept as the very arrays the port delivered, not copied.
 * Commands are decoded to objects only for GET_FRAME, one frame at a time.
 *
 * Refs are interned: one entry per refId holds the ref and its `data` (an image
 * src can be a multi-MB data: URL), counted once; chunks point at a shared
 * stub without `data`. An entry is dropped when the last chunk slot using it is
 * evicted.
 *
 * Bytes are an estimate of the retained heap, not a measurement: 2 per string
 * char, 8 per number, boolean or ref pointer, 16 per object or array plus 8 per
 * member.
 */

import type { SerializedRef } from '../types/canvas-commands';
import type { Frame } from '../types/messages';
import { decode, type CheckedBatch, type Chunk } from '../types/batch';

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

/** A chunk and the method names its headers index (each batch sends its own list). */
type StoredChunk = Chunk & { methods: readonly string[] };

interface StoredFrame extends Omit<Frame, 'commands'> {
  readonly chunks: StoredChunk[];
  /** The inject script's flush number: batches with the same number belong to one frame. */
  readonly seq: number;
  /** This frame's chunks plus the refs it interned first; only used for the per-frame cap. */
  bytes: number;
  /** This frame's chunks alone: what evicting it frees (a ref is freed with its last user). */
  chunkBytes: number;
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

  /** The last batch's method names. The inject script sends the same list with every batch, so chunks share one array. */
  private methods: readonly string[] = [];

  /**
   * Adds a checked batch: each canvas's part goes to that canvas's frame for flush `batch.frame`.
   * Each chunk keeps its own method list, so a batch with another list (forged by the page) can't relabel stored frames.
   */
  push(batch: CheckedBatch): void {
    const m = batch.methods;
    if (m.length !== this.methods.length || m.some((name, i) => name !== this.methods[i])) this.methods = m;
    for (const [canvasId, chunk] of batch.chunks) {
      // Set on the chunk object checkBatch made, not a copy: one object per chunk matters to GC at 100k frames (push-cost test).
      const stored = chunk as StoredChunk;
      stored.methods = this.methods;
      this.pushChunk(batch.frame, batch.time, canvasId, stored);
    }
  }

  private pushChunk(seq: number, timestamp: number, canvasId: number, chunk: StoredChunk): void {
    let canvas = this.canvases.get(canvasId);
    if (!canvas) this.canvases.set(canvasId, canvas = { frames: new Queue(), nextId: 0 });

    let frame = canvas.frames.at(canvas.frames.length - 1);
    if (!frame || frame.seq !== seq) {
      frame = { id: canvas.nextId++, canvasId, timestamp, chunks: [], seq, bytes: 0, chunkBytes: 0 };
      canvas.frames.push(frame);
      this.order.push(frame);
    }
    // ponytail: a frame over the byte cap keeps its first batches only; split frames if that bites.
    if (frame.bytes >= this.maxBytes) { frame.truncated = true; return; }

    const chunkBytes = 16 + 8 * chunk.nums.length + approxBytes(chunk.other);
    let size = chunkBytes;
    const { other } = chunk;
    for (let i = 0; i < other.length; i++) {
      const v = other[i];
      if (!isRef(v)) continue;
      let entry = this.refs.get(v.refId);
      if (!entry) {
        const stub: SerializedRef = { __type: 'SerializedRef', refId: v.refId, originalType: v.originalType };
        entry = { stub, data: v.data, bytes: approxBytes(Object.values(v)), uses: 0 };
        this.refs.set(v.refId, entry);
        size += entry.bytes;
      }
      entry.uses++;
      other[i] = entry.stub;
    }
    frame.chunks.push(chunk);
    frame.chunkBytes += chunkBytes;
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
    this.bytes -= frame.chunkBytes;
    for (const { other } of frame.chunks) {
      for (const v of other) {
        if (!isRef(v)) continue;
        const entry = this.refs.get(v.refId)!;
        if (--entry.uses === 0) {
          this.refs.delete(v.refId);
          this.bytes -= entry.bytes;
        }
      }
    }
  }

  listFrames(canvasId: number): { firstId: number; lastId: number } | null {
    const frames = this.canvases.get(canvasId)?.frames;
    if (!frames?.length) return null;
    return { firstId: frames.at(0)!.id, lastId: frames.at(frames.length - 1)!.id };
  }

  getRecording(canvasId: number): { frames: Frame[]; assets: Record<string, string> } | null {
    const range = this.listFrames(canvasId);
    if (!range) return null;
    const frames: Frame[] = [];
    const assets: Record<string, string> = {};
    for (let id = range.firstId; id <= range.lastId; id++) {
      const got = this.getFrame(canvasId, id)!;
      frames.push(got.frame);
      Object.assign(assets, got.assets);
    }
    return { frames, assets };
  }

  getFrame(canvasId: number, frameId: number): { frame: Frame; assets: Record<string, string> } | null {
    const frames = this.canvases.get(canvasId)?.frames;
    const first = frames?.at(0);
    const stored = first && frames!.at(frameId - first.id);
    if (!stored) return null;

    const assets: Record<string, string> = {};
    for (const { other } of stored.chunks) {
      for (const v of other) {
        const data = isRef(v) ? this.refs.get(v.refId)?.data : undefined;
        if (data !== undefined) assets[(v as SerializedRef).refId] = data;
      }
    }
    const { id, timestamp, truncated } = stored;
    const commands = stored.chunks.flatMap((chunk) => decode([chunk], chunk.methods));
    return { frame: { id, canvasId, timestamp, commands, ...(truncated && { truncated }) }, assets };
  }
}
