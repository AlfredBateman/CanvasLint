/**
 * An imported recording, served through the same `request` the panel uses for
 * the worker: canvas id OFFLINE_ID answers LIST_FRAMES / GET_FRAME from memory,
 * LIST_CANVASES adds the recording after the live canvases, and every other
 * request goes to the worker. Live capture is untouched. One recording at a
 * time; importing another replaces it. Frames are built once, so a frame
 * fetched again is the same object and the replay does not restart.
 */

import type { Frame, Requests } from '../types/messages';
import type { Recording } from '../types/recording';
import type { Request } from './useWorkerPort';

/** Live canvas ids are page-assigned and never negative. */
export const OFFLINE_ID = -1;

type Loaded = NonNullable<Requests['GET_FRAME']['res']>;

let current: { recording: Recording; frames: Loaded[] } | null = null;

export function setOffline(recording: Recording | null): void {
  current = recording && {
    recording,
    frames: recording.frames.map((f): Loaded => ({ frame: { ...f, canvasId: OFFLINE_ID } as Frame, assets: recording.assets })),
  };
}

export const withOffline = (real: Request): Request => (async (type, payload) => {
  if (type === 'LIST_CANVASES') {
    const live = await real(type, payload as never) as Requests['LIST_CANVASES']['res'];
    return current ? [...live, { ...current.recording.canvas, canvasId: OFFLINE_ID }] : live;
  }
  if (!current || (payload as { canvasId: number }).canvasId !== OFFLINE_ID) return real(type, payload);
  const { frames } = current;
  const firstId = frames[0].frame.id;
  if (type === 'LIST_FRAMES') return { firstId, lastId: firstId + frames.length - 1 };
  if (type === 'GET_FRAME') return frames[(payload as { frameId: number }).frameId - firstId] ?? null;
  return null; // GET_RECORDING: an imported recording is already a file
}) as Request;
