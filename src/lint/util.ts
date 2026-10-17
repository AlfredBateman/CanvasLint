import type { CanvasCommand } from '../types/canvas-commands';
import type { Frame } from '../types/messages';
import type { Finding } from './types';

/**
 * Recorded methods are a superset of the CanvasCommand union (getImageData,
 * reset, …), so rules compare names as plain strings.
 */
export const methodOf = (c: CanvasCommand): string => c.method;

export const argsOf = (c: CanvasCommand): unknown[] => ('args' in c ? (c.args as unknown[]) : []);

export const valueOf = (c: CanvasCommand): unknown => ('value' in c ? c.value : undefined);

/** Everything that puts pixels on the canvas. */
export const PAINT: ReadonlySet<string> = new Set([
  'fill', 'stroke', 'fillRect', 'strokeRect', 'clearRect', 'fillText', 'strokeText',
  'drawImage:3', 'drawImage:5', 'drawImage:9', 'putImageData',
]);

export function found(frame: Frame, ruleId: string, docsUrl: string, commandIndices: number[], message: string): Finding {
  return { ruleId, canvasId: frame.canvasId, frameId: frame.id, commandIndices, message, docsUrl };
}
