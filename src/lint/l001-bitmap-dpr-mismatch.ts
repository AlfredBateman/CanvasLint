import type { Rule } from './types';
import { found } from './util';

/**
 * Largest gap, in bitmap pixels, between the bitmap and clientSize × devicePixelRatio
 * that still counts as a match. clientWidth is rounded to whole CSS pixels, which
 * moves the product by up to half a CSS pixel × the ratio; 2 covers ratios up to 3
 * plus the usual floor() in resize code. Not measured.
 */
const TOLERANCE_PX = 2;

const DOCS = 'https://developer.mozilla.org/en-US/docs/Web/API/Window/devicePixelRatio';

export const l001: Rule = {
  id: 'L001',
  severity: 'warning',
  title: 'bitmap-dpr-mismatch',
  check(frame, meta) {
    // OffscreenCanvas, detached and display:none canvases have no CSS size to compare with.
    if (!meta.clientWidth || !meta.clientHeight) return [];
    const w = meta.clientWidth * meta.devicePixelRatio;
    const h = meta.clientHeight * meta.devicePixelRatio;
    if (Math.abs(meta.width - w) <= TOLERANCE_PX && Math.abs(meta.height - h) <= TOLERANCE_PX) return [];

    const shown = `${meta.clientWidth}×${meta.clientHeight} CSS px at ×${meta.devicePixelRatio}`;
    const effect = meta.width < w || meta.height < h
      ? 'the browser upscales it, so it is likely blurry'
      : 'it holds more pixels than the screen shows';
    // Size and ratio are those when the canvas was first drawn to; later resizes are not tracked.
    return [found(frame, this.id, DOCS, [],
      `Bitmap is ${meta.width}×${meta.height} but the canvas is shown at ${shown} (expected about ${Math.round(w)}×${Math.round(h)}): ${effect}.`)];
  },
};
