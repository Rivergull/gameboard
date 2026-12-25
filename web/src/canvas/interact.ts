import {
  columnChildren, descendants, intoColumn, moveToBoard, placeCard, placedCards, putCard, putConnector, removeCards, unionRect, withChildren,
  createBoard, frameAt, groupMembers, isUnder, linkBetween, linkCards, settle, toTray, topLevel, topZ, UI_DEFAULTS, withGroups, type CardInput, type Endpoint, type Rect, type Side, type UiKind,
} from '@gameboard/shared';
import { board, currentPane, get, inPane, live, mutate, set, setLive, showHash, swapActive, toast, type DropTarget, type PaneId } from '../store.ts';
import { contentBounds, fitRect, rectOf, setView, toWorld, view, viewportEl } from './geometry.ts';
import { anchor } from './route.ts';
import { alignmentGuides, snapEdge, snapMove } from './snap.ts';

type Ptr = React.PointerEvent | PointerEvent;
/** Held while clicking to add a card to the selection or take it out. */
export const additive = (e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => e.shiftKey || e.ctrlKey || e.metaKey;
export const GRID = 20;
const SNAP_PX = 6;

/** Installed by the formula editor: insert a clicked box's key, or commit. */
export const formulaHooks: { insert: ((id: string, boardId?: string) => void) | null; commit: (() => void) | null } = { insert: null, commit: null };

/** Installed by a focused field of the interface editor that accepts Value Box names. */
export const fieldHook: { insert: ((id: string, boardId: string) => void) | null } = { insert: null };

let tracking = 0;
/** True while a drag is under way. Panes must not change hands in the middle of one. */
export const isTracking = () => tracking > 0;

/** Follow one pointer until release. `move` starts after a small threshold so clicks stay clicks. */
function track(e: Ptr, h: { start?: () => void; move: (ev: PointerEvent) => void; end: (ev: PointerEvent | null, moved: boolean) => void }, threshold = 3): void {
  const { clientX, clientY, pointerId } = e;
  let moved = threshold === 0;
  tracking++;
  if (moved) h.start?.();
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    if (!moved && Math.hypot(ev.clientX - clientX, ev.clientY - clientY) < threshold) return;
    if (!moved) { moved = true; h.start?.(); }
    h.move(ev);
  };
  const finish = (ev: PointerEvent | null) => {
    tracking--;
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', cancel);
    removeEventListener('keydown', key, true);
    h.end(ev, moved);
  };
  const up = (ev: PointerEvent) => { if (ev.pointerId === pointerId) finish(ev); };
  const cancel = (ev: PointerEvent) => { if (ev.pointerId === pointerId) finish(null); };
  const key = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.stopPropagation(); finish(null); } };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', cancel);
  addEventListener('keydown', key, true);
}

export function startPan(e: Ptr): void {
  const v = view();
  document.body.classList.add('panning');
  track(e, {
    move: (ev) => setView({ ...view(), x: v.x + ev.clientX - e.clientX, y: v.y + ev.clientY - e.clientY }),
    end: () => document.body.classList.remove('panning'),
  }, 0);
}

/** Drag out a selection. `click` runs instead if the pointer never moved. */
export function startMarquee(e: Ptr, click?: () => void): void {
  const a = toWorld(e.clientX, e.clientY);
  const add = additive(e), base = add ? get().sel : [];
  if (!add) set({ sel: [], selConn: null });
  track(e, {
    move: (ev) => {
      const b = toWorld(ev.clientX, ev.clientY);
      const m = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
      setLive({ marquee: m });
      const here = board();
      const hit = placedCards(here).filter((c) => {
        const r = rectOf(c.id)!;
        if (c.locked) return false;
        // A frame is only picked up whole, so its contents can be selected from inside or across its edge.
        if (c.type === 'frame') return r.x >= m.x && r.y >= m.y && r.x + r.w <= m.x + m.w && r.y + r.h <= m.y + m.h;
        return r.x < m.x + m.w && r.x + r.w > m.x && r.y < m.y + m.h && r.y + r.h > m.y;
      });
      set({ sel: topLevel(here, [...base, ...withGroups(here, hit.map((c) => c.id))]) });
    },
    end: (_ev, moved) => { setLive({ marquee: null }); if (!moved) click?.(); },
  });
}

/** What lies under the pointer that could accept these cards. */
export function dropAt(x: number, y: number, moving: Set<string>, types: Set<string>): DropTarget {
  const b = board();
  for (const el of document.elementsFromPoint(x, y)) {
    const over = el.closest<HTMLElement>('[data-pane]')?.dataset.pane;
    if (over && Number(over) !== currentPane()) return { kind: 'pane', id: Number(over) as PaneId };
    const own = el.closest<HTMLElement>('[data-card-id]')?.dataset.cardId;
    if (own && moving.has(own)) continue;
    const t = el.closest<HTMLElement>('[data-drop]');
    if (!t) { if (own) return null; continue; }
    const kind = t.dataset.drop!, id = t.dataset.dropId ?? '';
    if (kind === 'trash' || kind === 'tray') return { kind };
    if (kind === 'board') {
      const inside = [...moving].some((m) => { const c = b.cards[m]; return c?.type === 'board' && descendants(get().ws, c.boardId).includes(id); });
      return id === get().boardId || inside ? null : { kind: 'board', id };
    }
    if (kind === 'column') {
      if (moving.has(id) || types.has('column') || types.has('frame')) return null;
      const kids = columnChildren(b, id);
      const wy = toWorld(x, y).y;
      const i = kids.findIndex((k) => { const r = !moving.has(k.id) && rectOf(k.id); return r && wy < r.y + r.h / 2; });
      return { kind: 'column', id, index: i < 0 ? kids.length : i };
    }
  }
  return null;
}
const sameDrop = (a: DropTarget, b: DropTarget) => JSON.stringify(a) === JSON.stringify(b);

export function startCardDrag(e: React.PointerEvent, id: string): void {
  const s = get();
  const b = board(), card = b.cards[id]!;
  if (s.valueEdit) {
    if (card.type === 'value' && s.valueEdit.id !== id && s.valueEdit.draft.trimStart().startsWith('=')) {
      e.preventDefault();
      formulaHooks.insert?.(id);
      return;
    }
    if (s.valueEdit.id !== id) formulaHooks.commit?.();
  }
  if (fieldHook.insert && card.type === 'value') { e.preventDefault(); fieldHook.insert(id, s.boardId); return; }
  const add = additive(e);
  // These clicks cancel the browser's own mousedown, which would otherwise have ended any text editing.
  if (add || s.connectMode) (document.activeElement as HTMLElement | null)?.blur();
  if (s.connectMode && !card.unsorted) { startConnect(e, id); return; }
  const wasSelected = s.sel.includes(id), members = groupMembers(b, id);
  // A click means the whole group, unless one of its cards was already picked out with a double-click.
  const unit = members.length > 1 && s.sel.length === 1 && members.includes(s.sel[0]!) ? [id] : [...members.filter((x) => x !== id), id];
  // A locked card behaves like the canvas behind it, so a selection can be dragged out over a background.
  if (card.locked && !add && !card.columnId) return startMarquee(e, () => set({ sel: unit, selConn: null }));
  if (add) set({ sel: wasSelected ? s.sel.filter((x) => !unit.includes(x)) : [...s.sel.filter((x) => !unit.includes(x)), ...unit], selConn: null });
  else if (!wasSelected) set({ sel: unit, selConn: null });

  let ids = new Set<string>(), tops: string[] = [], under = false, others: Rect[] = [], box: Rect = { x: 0, y: 0, w: 0, h: 0 }, types = new Set<string>(), fromTray = !!card.unsorted;
  let grab = { x: 0, y: 0 };
  track(e, {
    start: () => {
      const sel = get().sel.includes(id) ? get().sel : [id];
      const top = topLevel(b, sel).filter((x) => { const c = b.cards[x]!; return !c.locked && !!c.unsorted === fromTray; });
      tops = top;
      // What a frame holds moves with it. Cards in a column already move with the column's own element.
      ids = new Set(withChildren(b, top).filter((x) => { const c = b.cards[x]!; return !c.columnId || top.includes(x); }));
      under = top.length === 1 && !fromTray && isUnder(b, top[0]!, rectOf);
      types = new Set(top.map((x) => b.cards[x]!.type));
      const rects = top.map(rectOf).filter((r): r is Rect => !!r);
      box = unionRect(rects) ?? { x: 0, y: 0, w: card.w, h: 0 };
      grab = toWorld(e.clientX, e.clientY);
      others = placedCards(b).filter((c) => !ids.has(c.id)).map((c) => rectOf(c.id)!).filter(Boolean);
      if (fromTray) setLive({ ghost: { label: top.length > 1 ? `${top.length} cards` : 'Place card', x: e.clientX, y: e.clientY } });
      document.body.classList.add('dragging');
      setLive({ hover: null, tip: null });
    },
    move: (ev) => {
      if (!tops.length) return;
      const drop = dropAt(ev.clientX, ev.clientY, ids, types);
      if (!sameDrop(drop, live().drop)) setLive({ drop });
      if (fromTray) return setLive({ ghost: { ...live().ghost!, x: ev.clientX, y: ev.clientY } });
      setLive({ ghost: drop?.kind === 'pane' ? { label: tops.length > 1 ? `Move ${tops.length} cards here` : 'Move here', x: ev.clientX, y: ev.clientY } : null });
      const p = toWorld(ev.clientX, ev.clientY);
      let dx = p.x - grab.x, dy = p.y - grab.y, guides = live().guides;
      if (ev.shiftKey && !e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      guides = [];
      if (!ev.altKey && !drop) {
        if (get().settings.grid) {
          dx = Math.round((box.x + dx) / GRID) * GRID - box.x;
          dy = Math.round((box.y + dy) / GRID) * GRID - box.y;
        } else {
          const n = snapMove({ ...box, x: box.x + dx, y: box.y + dy }, others, SNAP_PX / view().z);
          dx += n.dx; dy += n.dy; guides = n.guides;
        }
      }
      setLive({ drag: { ids, dx, dy }, guides });
      const over = unionRect((tops.includes(id) ? tops.filter((x) => unit.includes(x)) : tops).map(rectOf).filter((r): r is Rect => !!r));
      const into = (!drop && over && frameAt(b, over, ids, types.has('frame'))?.id) || null;
      if (into !== live().into) setLive({ into });
    },
    end: (ev, moved) => {
      document.body.classList.remove('dragging');
      const { drag, drop } = live();
      const landed = Object.fromEntries([...ids].map((x) => [x, rectOf(x)]));
      setLive({ drag: null, guides: [], drop: null, into: null, ghost: null });
      if (!moved) {
        if (ev && !add && wasSelected && get().sel.length > 1) set({ sel: unit });
        return;
      }
      if (!ev || !tops.length) return;
      const list = tops, here = get().boardId, n = list.length > 1 ? `${list.length} cards` : 'card';
      if (drop?.kind === 'trash') return deleteCards(list);
      if (drop?.kind === 'board') return sendToBoard(list, drop.id);
      if (drop?.kind === 'pane') return dropInPane(drop.id, list, landed, ev);
      if (drop?.kind === 'column') return mutate(`Moved ${n} into column`, (d) => intoColumn(d, here, list, drop.id, drop.index));
      if (drop?.kind === 'tray') {
        if (!fromTray) mutate(`Moved ${n} to Unsorted`, (d) => list.forEach((x) => { const c = d.boards[here]!.cards[x]!; if (!c.columnId) placeCard(d.boards[here]!, x, c.x, c.y); toTray(d.boards[here]!, x); }));
        return;
      }
      if (fromTray) {
        const vr = viewportEl()!.getBoundingClientRect();
        if (ev.clientX < vr.left || ev.clientX > vr.right || document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-chrome]')) return;
        const p = toWorld(ev.clientX, ev.clientY);
        return mutate(`Placed ${n}`, (d) => { list.forEach((x, i) => { const c = d.boards[here]!.cards[x]!; placeCard(d.boards[here]!, x, p.x - c.w / 2 + i * 24, p.y - 20 + i * 24); }); settle(d.boards[here]!, list, { keep: false }); });
      }
      if (!drag) return;
      mutate(`Moved ${n}`, (d) => {
        const db = d.boards[here]!;
        for (const x of list) { const r = landed[x]; if (db.cards[x] && r) placeCard(db, x, r.x, r.y); }
        const only = list.length === 1 ? db.cards[list[0]!] : undefined, home = only?.frameId;
        settle(db, list, { keep: false, rect: (x) => landed[x] ?? rectOf(x) });
        // A loose card comes to the front when dropped. One that was already behind something, like a background, stays there.
        if (only && !under && only.frameId === home && only.type !== 'column' && (only.type !== 'frame' || home)) only.z = topZ(db);
      });
    },
  });
}

/** Drop cards into the other pane, under the pointer: a move to that board, or just a new spot when both panes show the same one. */
function dropInPane(p: PaneId, ids: string[], landed: Record<string, Rect | null>, ev: PointerEvent): void {
  const here = get().boardId, from = toWorld(ev.clientX, ev.clientY);
  const { target, to } = inPane(p, () => ({ target: get().boardId, to: toWorld(ev.clientX, ev.clientY) }));
  let refused: string[] = [];
  mutate(`Moved ${ids.length > 1 ? `${ids.length} cards` : 'card'}${target === here ? '' : ` to ${get().ws.boards[target]!.title}`}`, (d) => {
    if (target !== here) refused = moveToBoard(d, here, target, ids, { dx: 0, dy: 0 });
    ids.filter((x) => !refused.includes(x)).forEach((x, i) => {
      const c = d.boards[target]!.cards[x], r = landed[x];
      if (c) placeCard(d.boards[target]!, x, to.x + (r ? r.x - from.x : i * 24 - c.w / 2), to.y + (r ? r.y - from.y : i * 24 - 20));
    });
    settle(d.boards[target]!, ids.filter((x) => !refused.includes(x)), { keep: false });
  });
  if (refused.length) toast('A board cannot be moved inside itself.');
  const moved = ids.filter((x) => !refused.includes(x));
  if (!moved.length) return;
  set({ sel: refused });
  swapActive();
  showHash(get().boardId);
  set({ sel: moved, selConn: null });
}

export function sendToBoard(ids: string[], target: string): void {
  const here = get().boardId, name = get().ws.boards[target]?.title ?? 'board';
  let refused: string[] = [];
  mutate(`Moved ${ids.length > 1 ? `${ids.length} cards` : 'card'} to ${name}`, (d) => { refused = moveToBoard(d, here, target, ids, 'unsorted'); });
  toast(refused.length ? 'A board cannot be moved inside itself.' : `Moved to the Unsorted tray of “${name}”.`, !refused.length);
}

export function deleteCards(all: string[]): void {
  const here = get().boardId, b = board(), ids = all.filter((x) => b.cards[x] && !b.cards[x]!.locked), kept = all.some((x) => b.cards[x]?.locked), n = withChildren(b, ids).length;
  if (!n) { if (kept) toast('Locked cards are not deleted. Unlock them first (Ctrl+Shift+L).'); return; }
  mutate(`Deleted ${n > 1 ? `${n} cards` : 'card'}`, (d) => removeCards(d, here, ids));
  toast(`Deleted ${n > 1 ? `${n} cards` : 'card'}.${kept ? ' Locked cards were kept.' : ''}`, true);
}

export type Handle = 'ne' | 'nw' | 'se' | 'sw';
const MIN_W: Record<string, number> = { image: 24, board: 90, value: 110, note: 80, checklist: 150, column: 160, frame: 40, ui: 1 };
const MIN_H: Record<string, number> = { frame: 40, ui: 1 };

export function startResize(e: React.PointerEvent, id: string, handle: Handle): void {
  e.stopPropagation();
  const b = board(), c = b.cards[id]!, r0 = rectOf(id)!;
  const image = c.type === 'image', exact = c.type === 'frame' || c.type === 'ui', minH = MIN_H[c.type] ?? 12;
  // For images only the picture scales, the caption under it keeps its own height.
  const h0 = image ? c.h : r0.h, ratio = c.w / (h0 || 1), minW = MIN_W[c.type]!;
  const others = placedCards(b).filter((x) => x.id !== id).map((x) => rectOf(x.id)!).filter(Boolean);
  const grab = toWorld(e.clientX, e.clientY);
  let last: Rect | null = null;
  track(e, {
    move: (ev) => {
      const p = toWorld(ev.clientX, ev.clientY);
      const dx = p.x - grab.x;
      let dy = p.y - grab.y;
      // Pulling a corner sideways changes only the width, so cards keep fitting their text.
      const level = !image && !exact && Math.abs(dy) < 8 / view().z;
      if (level) dy = 0;
      const tol = ev.altKey ? 0 : SNAP_PX / view().z, grid = get().settings.grid && !ev.altKey;
      const snap = (v: number, a: 'x' | 'y') => (grid ? Math.round(v / GRID) * GRID : tol ? snapEdge(v, others, a, tol) : v);
      const E = handle.includes('e'), W = handle.includes('w'), S = handle.includes('s'), N = handle.includes('n');
      let L = r0.x, R = r0.x + c.w, T = r0.y, B = r0.y + h0;
      if (E) R = Math.max(L + minW, snap(R + dx, 'x'));
      if (W) L = Math.min(R - minW, snap(L + dx, 'x'));
      if (S && !level) B = Math.max(T + minH, snap(B + dy, 'y'));
      if (N && !level) T = Math.min(B - minH, snap(T + dy, 'y'));
      if (image && !ev.shiftKey) {
        // The axis pulled furthest decides; the other follows so the sprite never distorts.
        const byWidth = (R - L) / ratio >= B - T;
        if (byWidth) { const h = (R - L) / ratio; if (N) T = B - h; else B = T + h; }
        else { const w = Math.max(minW, (B - T) * ratio); if (W) L = R - w; else R = L + w; }
      }
      last = { x: L, y: T, w: R - L, h: B - T };
      const guides = tol && !grid ? alignmentGuides(last, others, level ? ['x'] : ['x', 'y'],
        (r, a) => (a === 'x' ? [E ? r.x + r.w : r.x] : [S ? r.y + r.h : r.y])) : [];
      setLive({ rects: { [id]: last }, guides });
    },
    end: (ev, moved) => {
      setLive({ rects: {}, guides: [] });
      if (!ev || !moved || !last) return;
      const r = last, here = get().boardId;
      mutate('Resized card', (d) => {
        const x = d.boards[here]!.cards[id]!;
        x.x = Math.round(r.x); x.y = Math.round(r.y); x.w = Math.max(1, Math.round(r.w));
        if (image || r.h !== h0) x.h = Math.max(1, Math.round(r.h));
      });
    },
  });
}

const cardUnder = (x: number, y: number) => {
  const vp = viewportEl();
  for (const el of document.elementsFromPoint(x, y)) { const id = vp?.contains(el) && el.closest<HTMLElement>('[data-card-id]')?.dataset.cardId; if (id) return id; }
  return null;
};
/** Attach to a card; landing on the middle of an edge pins that side. */
export function endpointAt(x: number, y: number): Endpoint {
  const p = toWorld(x, y), id = cardUnder(x, y);
  if (!id) return { x: Math.round(p.x), y: Math.round(p.y) };
  const r = rectOf(id)!;
  const side = (['top', 'right', 'bottom', 'left'] as Side[]).find((s) => { const a = anchor(r, s); return Math.hypot(a.x - p.x, a.y - p.y) < 12 / view().z; });
  return { cardId: id, ...(side ? { side } : {}) };
}

/** Link mode: click one card and then another, or drag between them. The first card waits in `live().draft`. */
function startConnect(e: React.PointerEvent, id: string): void {
  const from = live().draft?.from;
  if (from === id) return setLive({ draft: null });
  if (from) return linkPair(from, id);
  setLive({ draft: { from: id, to: toWorld(e.clientX, e.clientY), over: null } });
  track(e, {
    move: () => {}, // moveDraft follows the pointer, pressed or not.
    end: (ev, moved) => {
      if (!ev) return setLive({ draft: null });
      const over = moved ? cardUnder(ev.clientX, ev.clientY) : id;
      if (over && over !== id) return linkPair(id, over);
      if (over || Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 40) return;
      // Dropped on bare canvas: leave a loose end there.
      const p = toWorld(ev.clientX, ev.clientY), here = get().boardId;
      let made: string | undefined;
      mutate('Added line', (d) => { made = putConnector(d, here, { from: { cardId: id }, to: { x: Math.round(p.x), y: Math.round(p.y) } })?.id; });
      set({ connectMode: false, sel: [], selConn: made ?? null });
    },
  });
}
export function moveDraft(e: PointerEvent): void {
  const d = live().draft;
  if (!d) return;
  const over = cardUnder(e.clientX, e.clientY);
  setLive({ draft: { ...d, to: toWorld(e.clientX, e.clientY), over: over === d.from ? null : over } });
}
function linkPair(from: string, to: string): void {
  const here = get().boardId;
  if (linkBetween(board(), from, to)) toast('Those cards are already linked.');
  else mutate('Linked cards', (d) => { linkCards(d, here, [from, to]); });
  set({ connectMode: false, sel: [], selConn: linkBetween(board(), from, to)?.id ?? null });
}

/** Selected cards that can be linked, first clicked to last clicked. */
export const linkable = (): string[] => get().sel.filter((id) => { const c = board().cards[id]; return c && !c.unsorted; });
/** Link every selected card into the one selected last, as one undo step. */
export function linkSelection(): void {
  const ids = linkable(), here = get().boardId, before = get().ws;
  if (ids.length < 2) return;
  mutate(`Linked ${ids.length} cards`, (d) => { linkCards(d, here, ids); });
  if (get().ws === before) toast('Those cards are already linked.');
}

/** Drag one tip of an existing connector to another card or a free point. */
export function startEndDrag(e: React.PointerEvent, connId: string, which: 'from' | 'to'): void {
  e.stopPropagation();
  const here = get().boardId;
  track(e, {
    move: (ev) => {
      const end = endpointAt(ev.clientX, ev.clientY);
      mutate('Moved link', (d) => {
        const k = d.boards[here]!.connectors[connId];
        const other = k?.[which === 'from' ? 'to' : 'from'];
        if (!k || !other || ('cardId' in end && 'cardId' in other && end.cardId === other.cardId)) return;
        k[which] = end;
        delete k.auto;
      }, `conn-end-${connId}`);
    },
    end: () => {},
  });
}

// ---------------------------------------------------------------- creating cards
export type Tool = 'note' | 'value' | 'image' | 'board' | 'column' | 'checklist' | 'line' | 'frame' | 'ui';
export const TOOL_LABEL: Record<Tool, string> = { note: 'Note', value: 'Value Box', image: 'Image', board: 'Board', column: 'Column', checklist: 'Checklist', line: 'Line', frame: 'Screen frame', ui: 'UI element' };

export function createAt(tool: Exclude<Tool, 'image'>, at: { x: number; y: number }, drop: DropTarget = null, text?: string, extra: object = {}): void {
  const here = get().boardId;
  const x = Math.round(get().settings.grid ? Math.round(at.x / GRID) * GRID : at.x), y = Math.round(get().settings.grid ? Math.round(at.y / GRID) * GRID : at.y);
  let id = '';
  mutate(`Added ${TOOL_LABEL[tool].toLowerCase()}`, (d) => {
    if (tool === 'line') {
      id = putConnector(d, here, { from: { x: x - 70, y: y + 30 }, to: { x: x + 70, y: y - 30 }, arrowEnd: true })!.id;
      return;
    }
    if (tool === 'board') id = createBoard(d, here, 'New board', { tile: { x, y } }).tile.id;
    else id = putCard(d, here, { type: tool, x, y, ...(tool === 'checklist' ? { items: [{ id: 'i1', text: '', done: false }] } : {}), ...(text ? { text } : {}), ...extra } as CardInput).id;
    if (drop?.kind === 'column' && tool !== 'column' && tool !== 'frame') intoColumn(d, here, [id], drop.id, drop.index);
    else settle(d.boards[here]!, [id], { keep: false });
  });
  if (tool === 'line') return set({ selConn: id, sel: [], connectMode: false });
  if (tool === 'frame' || tool === 'ui') return set({ sel: [id], selConn: null });
  set({ sel: [id], selConn: null, ...(tool === 'value' ? { valueEdit: { id, draft: '' } } : text ? {} : { editing: id }) });
}

/** Elements are sized for a 1280 px screen and grow with larger ones. */
export function uiSize(kind: UiKind, frame?: { w: number; h: number }) {
  const u = UI_DEFAULTS[kind], k = frame ? Math.max(1, Math.max(frame.w, frame.h) / 1280) : 1, n = (v: number) => Math.round(v * k);
  return k === 1 ? { kind, w: u.w, h: u.h } : { kind, w: n(u.w), h: n(u.h), fontSize: n(u.fontSize), ...(u.radius && u.radius < 999 ? { radius: n(u.radius) } : {}) };
}
/** Add an interface element centred on a point, or in the frame being worked on. */
export function createUi(kind: UiKind, at?: { x: number; y: number }, drop: DropTarget = null): void {
  const b = board(), u = UI_DEFAULTS[kind];
  if (at) {
    const f = drop ? undefined : frameAt(b, { x: at.x - u.w / 2, y: at.y - u.h / 2, w: u.w, h: u.h }, new Set()), s = uiSize(kind, f);
    return createAt('ui', { x: at.x - s.w / 2, y: at.y - s.h / 2 }, drop, undefined, s);
  }
  const only = get().sel.length === 1 ? b.cards[get().sel[0]!] : undefined, vp = viewportEl()!.getBoundingClientRect(), c = toWorld(vp.left + vp.width / 2, vp.top + vp.height / 2);
  const near = only?.type === 'frame' ? only : only?.frameId ? b.cards[only.frameId] : frameAt(b, { ...c, w: 0, h: 0 }, new Set());
  const s = uiSize(kind, near);
  if (!near) return createAt('ui', freeSpot(s.w, s.h), null, undefined, s);
  const p = { x: Math.round(near.x + (near.w - s.w) / 2), y: Math.round(near.y + (near.h - s.h) / 2) };
  // Elements go under the ones already in the middle, so several in a row do not hide each other. Panels are backgrounds, so they may overlap.
  const gap = Math.round(s.h > 60 ? 16 : Math.max(12, s.h * 0.4)), others = Object.values(b.cards).filter((o) => o.type === 'ui' && o.kind !== 'panel' && o.frameId === near.id);
  if (kind !== 'panel') for (let y = p.y, i = 0; i < 40; i++) {
    const hit = others.find((o) => o.x < p.x + s.w && o.x + o.w > p.x && o.y < y + s.h + gap / 2 && o.y + o.h > y - gap / 2);
    if (!hit) { p.y = y; break; }
    y = hit.y + hit.h + gap;
    if (y + s.h > near.y + near.h) break;
  }
  const taken = () => Object.values(b.cards).some((o) => o.type === 'ui' && Math.abs(o.x - p.x) < 8 && Math.abs(o.y - p.y) < 8);
  for (let i = 0; i < 20 && taken(); i++) { p.x += 16; p.y += 16; }
  createAt('ui', p, null, undefined, s);
}
/** Add a screen, beside what is already there unless a spot is given, and bring it into view. */
export function createFrame(size: { w: number; h: number; label: string }, at?: { x: number; y: number }): void {
  const extra = { w: size.w, h: size.h, title: size.label === 'Popup' ? 'Popup' : 'Screen' };
  if (at) return createAt('frame', { x: at.x - size.w / 2, y: at.y - size.h / 2 }, null, undefined, extra);
  const r = contentBounds(), only = get().sel.length === 1 ? board().cards[get().sel[0]!] : undefined;
  // A popup goes on the selected screen when it fits there.
  if (only?.type === 'frame' && size.w < only.w && size.h < only.h) return createAt('frame', { x: only.x + (only.w - size.w) / 2, y: only.y + (only.h - size.h) / 2 }, null, undefined, extra);
  const p = r ? { x: r.x + r.w + 80, y: r.y } : { x: 0, y: 0 };
  createAt('frame', p, null, undefined, extra);
  fitRect({ ...p, w: size.w, h: size.h });
}

/** A clear spot near the middle of the screen for click-to-add. */
export function freeSpot(w: number, h: number): { x: number; y: number } {
  const r = viewportEl()!.getBoundingClientRect();
  const c = toWorld(r.left + r.width / 2, r.top + r.height / 2);
  const rects = placedCards(board()).map((k) => rectOf(k.id)!).filter(Boolean);
  const p = { x: c.x - w / 2, y: c.y - h / 2 };
  for (let ring = 0; ring < 12; ring++) for (const [ux, uy] of [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
    const q = { x: p.x + ux * ring * 60, y: p.y + uy * ring * 60 };
    if (!rects.some((o) => o.x < q.x + w + 12 && o.x + o.w > q.x - 12 && o.y < q.y + h + 12 && o.y + o.h > q.y - 12)) return q;
  }
  return p;
}
