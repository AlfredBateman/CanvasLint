/**
 * Lint engine types. Rules are pure functions of recorded data: no DOM, no
 * chrome.* APIs, no state kept between calls.
 */

import type { CanvasMeta, Frame } from '../types/messages';

export type Severity = 'error' | 'warning' | 'info';

export interface Finding {
  readonly ruleId: string;
  readonly canvasId: number;
  readonly frameId: number;
  /** Frame-relative; the first one is what the panel selects. Empty when the finding is about the canvas, not a command. */
  readonly commandIndices: number[];
  readonly message: string;
  readonly docsUrl: string;
}

export interface Rule {
  readonly id: string;
  readonly severity: Severity;
  /** Short kebab-case name; shown next to the id. */
  readonly title: string;
  /** `prevFrame` is the same canvas's frame before `frame`, when the history still has it. */
  check(frame: Frame, canvasMeta: CanvasMeta, prevFrame?: Frame): Finding[];
}
