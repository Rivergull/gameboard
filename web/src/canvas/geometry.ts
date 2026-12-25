import { cardRect, estimateHeight, framesOf, isPlaced, placedCards, unionRect, type Connector, type Endpoint, type Rect } from '@gameboard/shared';
import { board, currentPane, get, inPane, live, set, setLive, type PaneId, type View } from '../store.ts';
import { route, type End, type Route } from './route.ts';

export const MIN_ZOOM = 0.15, MAX_ZOOM = 3;
export const viewportEl = () => document.querySelector<HTMLElement>(`[data-viewport="${currentPane()}"]`);
/** Room taken by the top bar and the left toolbar inside this pane's viewport, for anything floating over it. */
export function insets(): { left: number; top: number } {
  const { split } = get();
  return split ? { left: split.left === currentPane() ? 84 : 8, top: 8 } : { left: 84, top: 64 };
}
/** Left edge for a floating panel of width w centred on cx. If the pane is too narrow it may spill over the other pane, never off the screen. */
export function floatX(cx: number, w: number, vp: HTMLElement): number {
  const lo = insets().left, hi = vp.clientWidth - w - 12;
  if (hi >= lo) return Math.min(hi, Math.max(lo, cx - w / 2));
  const { split } = get();
  return split && split.left !== currentPane() ? hi : lo;
}
export const view = (): View => get().views[get().boardId] ?? { x: 0, y: 0, z: 1 };
export const setView = (v: View) => set({ views: { ...get().views, [get().boardId]: v } });

export function toWorld(cx: number, cy: number): { x: number; y: number } {
  const r = viewportEl()!.getBoundingClientRect(), v = view();
  return { x: (cx - r.left - v.x) / v.z, y: (cy - r.top - v.y) / v.z };
}

/** Where a card is right now, including any drag or resize in progress. Null while it sits in the tray. */
export function rectOf(id: string): Rect | null {
  const b = board(), c = b?.cards[id];
  if (!c || c.unsorted || (!c.columnId && !isPlaced(b, c))) return null;
  const { drag, rects, measured } = live();
  const m = measured[id];
  let r: Rect;
  if (c.columnId) {
    const col = b.cards[c.columnId], cr = col && rectOf(c.columnId);
    if (!cr || col.type !== 'column') return null;
    if (col.collapsed) return cr;
    if (!m) return cardRect(b, c);
    r = { x: cr.x + m.dx, y: cr.y + m.dy, w: m.w, h: m.h };
    if (!drag?.ids.has(id) || drag.ids.has(c.columnId)) return r;
  } else {
    const l = rects[id];
    r = { x: l?.x ?? c.x, y: l?.y ?? c.y, w: l?.w ?? m?.w ?? c.w, h: m?.h ?? estimateHeight(b, c) };
    if (!drag?.ids.has(id)) return r;
  }
  return { ...r, x: r.x + drag.dx, y: r.y + drag.dy };
}

/** CSS clip for a card that sticks out of its frame, measured on the card itself. Empty when nothing is cut off. */
export function clipOf(id: string): string {
  const b = board(), c = b?.cards[id];
  if (!c?.frameId || live().drag?.ids.has(id) && !live().drag!.ids.has(c.frameId)) return '';
  const r = rectOf(id);
  if (!r) return '';
  let top = 0, right = 0, bottom = 0, left = 0;
  for (const f of framesOf(b, c)) {
    const o = rectOf(f.id);
    if (!o) continue;
    top = Math.max(top, o.y - r.y); left = Math.max(left, o.x - r.x);
    right = Math.max(right, r.x + r.w - o.x - o.w); bottom = Math.max(bottom, r.y + r.h - o.y - o.h);
  }
  return top || right || bottom || left ? `inset(${[top, right, bottom, left].map((v) => `${Math.round(v * 100) / 100}px`).join(' ')})` : '';
}

export const contentBounds = (): Rect | null => {
  const b = board();
  const floating = Object.values(b.connectors).flatMap((k) => [k.from, k.to].flatMap((e) => ('x' in e ? [{ x: e.x, y: e.y, w: 0, h: 0 }] : [])));
  return unionRect([...placedCards(b).filter((c) => !c.frameId).map((c) => rectOf(c.id)).filter((r): r is Rect => !!r), ...floating]);
};

export function endOf(e: Endpoint): End | null {
  if ('x' in e) return e;
  const rect = rectOf(e.cardId);
  return rect && { rect, ...(e.side ? { side: e.side } : {}) };
}
export function routeOf(k: Connector): Route | null {
  const a = endOf(k.from), b = endOf(k.to);
  // Links between cards hidden in the same collapsed column would be zero length.
  if (!a || !b || ('rect' in a && 'rect' in b && a.rect.x === b.rect.x && a.rect.y === b.rect.y)) return null;
  return route(a, b, k.style);
}

export function zoomAt(z: number, cx?: number, cy?: number): void {
  const el = viewportEl()!.getBoundingClientRect(), v = view();
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
  const px = (cx ?? el.left + el.width / 2) - el.left, py = (cy ?? el.top + el.height / 2) - el.top;
  setView({ x: px - ((px - v.x) / v.z) * next, y: py - ((py - v.y) / v.z) * next, z: next });
}

export const fitContent = (maxZoom = 1): void => fitRect(contentBounds(), maxZoom);
export function fitRect(r: Rect | null, maxZoom = 1): void {
  const el = viewportEl();
  if (!el) return;
  const W = el.clientWidth, H = el.clientHeight;
  if (!r) return setView({ x: W / 2, y: H / 2, z: 1 });
  const { split } = get(), wide = !split || split.left === currentPane();
  const left = wide ? 100 : 40, right = 40, top = split ? 40 : 80, bottom = 80;
  const z = Math.min(maxZoom, MAX_ZOOM, Math.max(MIN_ZOOM, Math.min((W - left - right) / r.w, (H - top - bottom) / r.h)));
  setView({ x: left + (W - left - right - r.w * z) / 2 - r.x * z, y: top + (H - top - bottom - r.h * z) / 2 - r.y * z, z });
}

/** Read real sizes from the DOM. Column children also record their offset inside the column. */
export function measure(els: Iterable<Element>): void {
  const by = new Map<PaneId | null, Element[]>();
  for (const el of els) {
    const v = el.closest<HTMLElement>('[data-viewport]'), p = v ? (Number(v.dataset.viewport) as PaneId) : null;
    by.set(p, [...(by.get(p) ?? []), el]);
  }
  for (const [p, list] of by) inPane(p, () => measureHere(list));
}
function measureHere(els: Element[]): void {
  const prev = live().measured;
  let next: typeof prev | null = null;
  const read = (el: HTMLElement) => {
    const id = el.dataset.cardId!;
    const m = { w: el.offsetWidth, h: el.offsetHeight, dx: 0, dy: 0 };
    if (!m.w && !m.h) return;
    if (el.dataset.child) { m.dx = el.offsetLeft; m.dy = el.offsetTop; }
    const p = (next ?? prev)[id];
    if (p && p.w === m.w && p.h === m.h && p.dx === m.dx && p.dy === m.dy) return;
    next ??= { ...prev };
    next[id] = m;
  };
  const done = new Set<Element>();
  for (const el of els) {
    const root = el.closest<HTMLElement>('[data-column-root]') ?? el;
    if (done.has(root)) continue;
    done.add(root);
    read(root as HTMLElement);
    root.querySelectorAll<HTMLElement>('[data-child]').forEach(read);
  }
  if (next) setLive({ measured: next });
}
export const sizes = new ResizeObserver((entries) => measure(entries.map((e) => e.target)));
