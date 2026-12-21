import type { Rect } from '@gameboard/shared';
import type { Guide } from '../store.ts';

export interface SnapResult { dx: number; dy: number; guides: Guide[] }
type Axis = 'x' | 'y';
const S = { x: { p: 'x', s: 'w', cp: 'y', cs: 'h' }, y: { p: 'y', s: 'h', cp: 'x', cs: 'w' } } as const;

const stops = (r: Rect, a: Axis) => { const { p, s } = S[a]; return [r[p], r[p] + r[s] / 2, r[p] + r[s]]; };

/** Offsets that would give the moving rect the same gap as its row/column neighbours already have. */
function spacing(m: Rect, others: Rect[], a: Axis, tol: number): { d: number; gaps: [number, number][]; cross: number } | null {
  const { p, s, cp, cs } = S[a];
  const row = others.filter((o) => o[cp] < m[cp] + m[cs] && o[cp] + o[cs] > m[cp]).sort((x, y) => x[p] - y[p]);
  const end = (r: Rect) => r[p] + r[s];
  const before = row.filter((o) => end(o) <= m[p] + tol), after = row.filter((o) => o[p] >= m[p] + m[s] - tol);
  const L = before.sort((x, y) => end(y) - end(x))[0], R = after[0];
  const cross = m[cp] + m[cs] / 2;
  const options: { d: number; gaps: [number, number][] }[] = [];
  if (L && R) {
    const g = (R[p] - end(L) - m[s]) / 2;
    if (g > 0) options.push({ d: end(L) + g - m[p], gaps: [[end(L), end(L) + g], [R[p] - g, R[p]]] });
  }
  if (L) {
    const LL = row.filter((o) => o !== L && end(o) <= L[p]).sort((x, y) => end(y) - end(x))[0];
    if (LL) { const g = L[p] - end(LL); if (g > 0) options.push({ d: end(L) + g - m[p], gaps: [[end(LL), L[p]], [end(L), end(L) + g]] }); }
  }
  if (R) {
    const RR = row.find((o) => o !== R && o[p] >= end(R));
    if (RR) { const g = RR[p] - end(R); if (g > 0) options.push({ d: R[p] - g - m[s] - m[p], gaps: [[R[p] - g, R[p]], [end(R), RR[p]]] }); }
  }
  const best = options.filter((o) => Math.abs(o.d) <= tol).sort((x, y) => Math.abs(x.d) - Math.abs(y.d))[0];
  return best ? { ...best, cross } : null;
}

/** Magnetic snapping while moving: edges and centres first, equal spacing when nothing lines up closer. */
export function snapMove(m: Rect, others: Rect[], tol: number): SnapResult {
  const delta = { x: 0, y: 0 };
  const equal: Partial<Record<Axis, NonNullable<ReturnType<typeof spacing>>>> = {};
  for (const a of ['x', 'y'] as const) {
    let best: number | null = null;
    for (const o of others) for (const t of stops(o, a)) for (const v of stops(m, a)) {
      const d = t - v;
      if (Math.abs(d) <= tol && (best === null || Math.abs(d) < Math.abs(best))) best = d;
    }
    const eq = spacing(m, others, a, tol);
    if (eq && (best === null || Math.abs(eq.d) < Math.abs(best) - 0.01)) { delta[a] = eq.d; equal[a] = eq; }
    else if (best !== null) { delta[a] = best; if (eq && Math.abs(eq.d - best) < 0.6) equal[a] = eq; }
  }
  const at = { ...m, x: m.x + delta.x, y: m.y + delta.y };
  const guides = alignmentGuides(at, others, ['x', 'y'], stops);
  for (const a of ['x', 'y'] as const) for (const [from, to] of equal[a]?.gaps ?? []) {
    guides.push({ axis: a === 'x' ? 'y' : 'x', at: a === 'x' ? at.y + at.h / 2 : at.x + at.w / 2, from, to, gap: true });
  }
  return { dx: delta.x, dy: delta.y, guides };
}

/** Hairlines for every stop that now coincides, each spanning all rects that share it. */
export function alignmentGuides(m: Rect, others: Rect[], axes: Axis[], stopsOf: (r: Rect, a: Axis) => number[]): Guide[] {
  const out: Guide[] = [];
  for (const a of axes) for (const v of stopsOf(m, a)) {
    const hit = others.filter((o) => stops(o, a).some((t) => Math.abs(t - v) < 0.5));
    if (!hit.length || out.some((g) => g.axis === a && Math.abs(g.at - v) < 0.5)) continue;
    const { cp, cs } = S[a];
    out.push({ axis: a, at: v, from: Math.min(...[m, ...hit].map((r) => r[cp])), to: Math.max(...[m, ...hit].map((r) => r[cp] + r[cs])) });
  }
  return out;
}

/** Nearest stop for one moving edge while resizing. */
export function snapEdge(v: number, others: Rect[], a: Axis, tol: number): number {
  let best = v, dist = tol;
  for (const o of others) for (const t of stops(o, a)) if (Math.abs(t - v) <= dist) { dist = Math.abs(t - v); best = t; }
  return best;
}
