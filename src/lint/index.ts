/**
 * The lint engine: pure functions over a recorded frame. It runs in the panel,
 * on the frame being looked at; the worker and the page never call it.
 */

import type { CanvasMeta, Frame } from '../types/messages';
import { l001 } from './l001-bitmap-dpr-mismatch';
import { l002 } from './l002-redundant-state-set';
import { l003 } from './l003-unbalanced-save-restore';
import { l004 } from './l004-readback-without-hint';
import { l005 } from './l005-shadow-in-hot-path';
import { l006 } from './l006-fractional-drawimage';
import { l007 } from './l007-static-redraw';
import type { Finding, Rule } from './types';

export type { Finding, Rule, Severity } from './types';

export const RULES: readonly Rule[] = [l001, l002, l003, l004, l005, l006, l007];

export function lintFrame(frame: Frame, canvasMeta: CanvasMeta, prevFrame?: Frame): Finding[] {
  return RULES.flatMap((rule) => rule.check(frame, canvasMeta, prevFrame));
}

/** Rules that cannot judge this frame (they return nothing), with the reason; the panel says so. */
export function skippedRules(canvasMeta: CanvasMeta, hasPrevFrame: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  if (!canvasMeta.clientWidth || !canvasMeta.clientHeight) out[l001.id] = 'the canvas has no CSS size';
  if (!canvasMeta.contextAttributes) out[l004.id] = 'the context attributes are unknown';
  if (!hasPrevFrame) out[l007.id] = 'there is no previous frame';
  return out;
}
