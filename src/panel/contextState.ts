/**
 * contextState.ts
 *
 * The State Inspector's data: a snapshot of a live 2D context (read after the
 * replay engine ran the frame up to a command), and the diff of two snapshots.
 * Values are text so snapshots compare and render without per-type code.
 */

/** Shown for a property this Chrome does not have or that throws when read. */
export const NA = 'n/a';

/** Property name → value as text; `NA` when it could not be read. */
export type StateSnapshot = Record<string, string>;

/** Read as `ctx[name]`, in display order. */
const PROPS = [
  'fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'miterLimit',
  'lineDashOffset', 'globalAlpha', 'globalCompositeOperation',
  'font', 'textAlign', 'textBaseline', 'direction',
  'shadowColor', 'shadowBlur', 'shadowOffsetX', 'shadowOffsetY',
  'filter', 'imageSmoothingEnabled',
] as const;

/** Properties whose value is a CSS color (the inspector draws a swatch). */
export const COLOR_PROPS: ReadonlySet<string> = new Set(['fillStyle', 'strokeStyle', 'shadowColor']);

function attempt(read: () => unknown): string {
  try {
    const v = read();
    return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : NA;
  } catch {
    return NA;
  }
}

/** `saveDepth` is tracked by the replay engine: the context cannot report its save() stack. */
export function readState(ctx: CanvasRenderingContext2D, saveDepth: number): StateSnapshot {
  const s: StateSnapshot = {};
  for (const p of PROPS) s[p] = attempt(() => (ctx as unknown as Record<string, unknown>)[p]);
  s.lineDash = attempt(() => `[${ctx.getLineDash().join(', ')}]`);
  // Rounded: rotate() leaves float noise such as 6.1e-17 in the matrix.
  s.transform = attempt(() => {
    const m = ctx.getTransform();
    return [m.a, m.b, m.c, m.d, m.e, m.f].map((n) => +n.toFixed(4)).join(', ');
  });
  s.saveDepth = String(saveDepth);
  return s;
}

export interface StateRow {
  key:     string;
  value:   string;
  /** The value in the previous snapshot; null when unchanged. */
  before:  string | null;
  changed: boolean;
}

/** One row per property of `now`, changed rows first (each group keeps snapshot order). With no `prev`, nothing counts as changed. */
export function diffState(prev: StateSnapshot | null, now: StateSnapshot): StateRow[] {
  const rows = Object.entries(now).map(([key, value]): StateRow => {
    const changed = prev !== null && prev[key] !== value;
    return { key, value, before: changed ? (prev?.[key] ?? NA) : null, changed };
  });
  return [...rows.filter((r) => r.changed), ...rows.filter((r) => !r.changed)];
}

/** `translate(10, 20) scale(2, 2) rotate(30°)` from the six matrix numbers; null for `n/a`. Skew is not shown. */
export function decompose(transform: string): string | null {
  const [a, b, c, d, e, f] = transform.split(',').map(Number);
  if (![a, b, c, d, e, f].every(Number.isFinite)) return null;
  const sx = Math.hypot(a, b);
  const sy = sx ? (a * d - b * c) / sx : 0;
  const round = (n: number) => +n.toFixed(3);
  return `translate(${round(e)}, ${round(f)}) scale(${round(sx)}, ${round(sy)}) rotate(${round(Math.atan2(b, a) * 180 / Math.PI)}°)`;
}
