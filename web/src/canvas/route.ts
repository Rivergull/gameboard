import type { ConnectorStyle, Rect, Side } from '@gameboard/shared';

export interface P { x: number; y: number }
export type End = { rect: Rect; side?: Side } | P;
export interface Route { d: string; mid: P; start: P; end: P; /** Direction of travel at each tip, radians. */ startAngle: number; endAngle: number }

const N: Record<Side, P> = { top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 } };
const center = (r: Rect): P => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
export const anchor = (r: Rect, s: Side): P => ({ x: r.x + (r.w * (1 + N[s].x)) / 2, y: r.y + (r.h * (1 + N[s].y)) / 2 });
const isRect = (e: End): e is { rect: Rect; side?: Side } => 'rect' in e;
const GAP = 6;

/** Side whose direction best faces the target, judged against the card's own proportions. */
function facing(r: Rect, to: P): Side {
  const c = center(r), dx = (to.x - c.x) / (r.w / 2 + 24), dy = (to.y - c.y) / (r.h / 2 + 24);
  return Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : dy >= 0 ? 'bottom' : 'top';
}
/** Where the ray from the card's centre towards `to` leaves the card, plus a small gap. */
function clip(r: Rect, to: P): P {
  const c = center(r), dx = to.x - c.x, dy = to.y - c.y;
  const len = Math.hypot(dx, dy);
  if (!len) return c;
  const t = Math.min(dx ? r.w / 2 / Math.abs(dx) : Infinity, dy ? r.h / 2 / Math.abs(dy) : Infinity);
  const k = Math.min(1, t + GAP / len);
  return { x: c.x + dx * k, y: c.y + dy * k };
}
const n = (v: number) => Math.round(v * 10) / 10;

export function route(from: End, to: End, style: ConnectorStyle): Route {
  const ac = isRect(from) ? (from.side ? anchor(from.rect, from.side) : center(from.rect)) : from;
  const bc = isRect(to) ? (to.side ? anchor(to.rect, to.side) : center(to.rect)) : to;
  const out = (r: Rect, s: Side): P => { const p = anchor(r, s); return { x: p.x + N[s].x * GAP, y: p.y + N[s].y * GAP }; };

  if (style === 'straight') {
    const a = isRect(from) ? (from.side ? out(from.rect, from.side) : clip(from.rect, bc)) : from;
    const b = isRect(to) ? (to.side ? out(to.rect, to.side) : clip(to.rect, ac)) : to;
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    return { d: `M${n(a.x)} ${n(a.y)}L${n(b.x)} ${n(b.y)}`, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, start: a, end: b, startAngle: ang, endAngle: ang };
  }

  const sa = isRect(from) ? from.side ?? facing(from.rect, bc) : null;
  const sb = isRect(to) ? to.side ?? facing(to.rect, ac) : null;
  const a = isRect(from) ? out(from.rect, sa!) : from, b = isRect(to) ? out(to.rect, sb!) : to;
  const horizontal = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
  const na = sa ? N[sa] : horizontal ? { x: Math.sign(b.x - a.x) || 1, y: 0 } : { x: 0, y: Math.sign(b.y - a.y) || 1 };
  const nb = sb ? N[sb] : horizontal ? { x: -Math.sign(b.x - a.x) || -1, y: 0 } : { x: 0, y: -Math.sign(b.y - a.y) || -1 };
  const startAngle = Math.atan2(na.y, na.x), endAngle = Math.atan2(-nb.y, -nb.x);

  if (style === 'curve') {
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const k = Math.max(Math.min(40, dist / 2), dist * 0.4);
    const c1 = { x: a.x + na.x * k, y: a.y + na.y * k }, c2 = { x: b.x + nb.x * k, y: b.y + nb.y * k };
    return {
      d: `M${n(a.x)} ${n(a.y)}C${n(c1.x)} ${n(c1.y)} ${n(c2.x)} ${n(c2.y)} ${n(b.x)} ${n(b.y)}`,
      mid: { x: (a.x + 3 * c1.x + 3 * c2.x + b.x) / 8, y: (a.y + 3 * c1.y + 3 * c2.y + b.y) / 8 }, start: a, end: b, startAngle, endAngle,
    };
  }

  const pts = elbow(a, na, b, nb);
  return { d: rounded(pts), mid: midpoint(pts), start: a, end: b, startAngle, endAngle };
}

/** Orthogonal path with a short stub off each card. */
function elbow(a: P, na: P, b: P, nb: P): P[] {
  const STUB = 18;
  const a1 = { x: a.x + na.x * STUB, y: a.y + na.y * STUB }, b1 = { x: b.x + nb.x * STUB, y: b.y + nb.y * STUB };
  const ha = na.x !== 0, hb = nb.x !== 0;
  let mid: P[];
  if (ha && hb) {
    const facingEachOther = na.x === -nb.x && (b1.x - a1.x) * na.x >= 0;
    const mx = (a1.x + b1.x) / 2, my = (a1.y + b1.y) / 2;
    const ox = na.x > 0 ? Math.max(a1.x, b1.x) : Math.min(a1.x, b1.x);
    mid = facingEachOther ? [{ x: mx, y: a1.y }, { x: mx, y: b1.y }] : na.x === nb.x ? [{ x: ox, y: a1.y }, { x: ox, y: b1.y }] : [{ x: a1.x, y: my }, { x: b1.x, y: my }];
  } else if (!ha && !hb) {
    const facingEachOther = na.y === -nb.y && (b1.y - a1.y) * na.y >= 0;
    const mx = (a1.x + b1.x) / 2, my = (a1.y + b1.y) / 2;
    const oy = na.y > 0 ? Math.max(a1.y, b1.y) : Math.min(a1.y, b1.y);
    mid = facingEachOther ? [{ x: a1.x, y: my }, { x: b1.x, y: my }] : na.y === nb.y ? [{ x: a1.x, y: oy }, { x: b1.x, y: oy }] : [{ x: mx, y: a1.y }, { x: mx, y: b1.y }];
  } else {
    const corner = ha ? { x: b1.x, y: a1.y } : { x: a1.x, y: b1.y };
    const ok = ha ? (corner.x - a1.x) * na.x >= 0 && (corner.y - b1.y) * nb.y >= 0 : (corner.y - a1.y) * na.y >= 0 && (corner.x - b1.x) * nb.x >= 0;
    mid = ok ? [corner] : [ha ? { x: a1.x, y: b1.y } : { x: b1.x, y: a1.y }];
  }
  const all = [a, a1, ...mid, b1, b];
  // Drop repeats and points in the middle of a straight run.
  const uniq = all.filter((p, i) => !i || Math.hypot(p.x - all[i - 1]!.x, p.y - all[i - 1]!.y) > 0.5);
  return uniq.filter((p, i) => {
    const q = uniq[i - 1], r = uniq[i + 1];
    return !q || !r || !((Math.abs(q.x - p.x) < 0.5 && Math.abs(p.x - r.x) < 0.5) || (Math.abs(q.y - p.y) < 0.5 && Math.abs(p.y - r.y) < 0.5));
  });
}

function rounded(pts: P[]): string {
  let d = `M${n(pts[0]!.x)} ${n(pts[0]!.y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i]!, q = pts[i - 1]!, r = pts[i + 1]!;
    const l1 = Math.hypot(p.x - q.x, p.y - q.y), l2 = Math.hypot(r.x - p.x, r.y - p.y), k = Math.min(10, l1 / 2, l2 / 2);
    d += `L${n(p.x + ((q.x - p.x) / l1) * k)} ${n(p.y + ((q.y - p.y) / l1) * k)}Q${n(p.x)} ${n(p.y)} ${n(p.x + ((r.x - p.x) / l2) * k)} ${n(p.y + ((r.y - p.y) / l2) * k)}`;
  }
  const e = pts[pts.length - 1]!;
  return `${d}L${n(e.x)} ${n(e.y)}`;
}

function midpoint(pts: P[]): P {
  const seg = pts.slice(1).map((p, i) => Math.hypot(p.x - pts[i]!.x, p.y - pts[i]!.y));
  let left = seg.reduce((a, b) => a + b, 0) / 2;
  for (let i = 0; i < seg.length; i++) {
    if (left <= seg[i]!) { const t = seg[i] ? left / seg[i]! : 0, a = pts[i]!, b = pts[i + 1]!; return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }; }
    left -= seg[i]!;
  }
  return pts[0]!;
}
