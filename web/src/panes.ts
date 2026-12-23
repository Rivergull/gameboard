import { formulaHooks, isTracking } from './canvas/interact.ts';
import { contentBounds, fitContent, setView, view, viewportEl } from './canvas/geometry.ts';
import { currentPane, get, hideTip, inPane, live, onState, set, setLive, showHash, swapActive, type PaneId } from './store.ts';

const otherPane = (p: PaneId): PaneId => (p ? 0 : 1);
export const MIN_RATIO = 0.25;

/** Give a pane the keyboard, toolbar and zoom controls. Finishes any editing in the pane being left first. False while a drag holds the current one. */
export function activate(p: PaneId): boolean {
  if (p === currentPane()) return true;
  if (isTracking()) return false;
  formulaHooks.commit?.();
  const focus = document.activeElement as HTMLElement | null;
  if (focus && !focus.closest(`[data-pane="${p}"]`)) focus.blur();
  hideTip();
  // Link mode comes along until its first card is picked.
  const linking = get().connectMode && !live().draft;
  setLive({ draft: null, hover: null });
  set({ connectMode: false, editing: null, valueEdit: null });
  swapActive();
  if (linking) set({ connectMode: true, sel: [], selConn: null });
  showHash(get().boardId);
  return true;
}
/** While something from the toolbar is dragged, the pane under it becomes active. */
export function activateAt(x: number, y: number): void {
  const p = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-pane]')?.dataset.pane;
  if (p === undefined || Number(p) === currentPane()) return;
  setLive({ ghost: null, drop: null });
  activate(Number(p) as PaneId);
}

/** A board worth seeing next to this one: what the second pane last showed, else a nested board, else the parent. */
function companion(): string {
  const { ws, boardId, other } = get(), b = ws.boards[boardId]!;
  if (other.boardId !== boardId && ws.boards[other.boardId] && other.boardId !== ws.manifest.rootBoardId) return other.boardId;
  const tile = Object.values(b.cards).find((c) => c.type === 'board' && ws.boards[c.boardId]);
  return tile?.type === 'board' ? tile.boardId : b.parentBoardId ?? boardId;
}

/** Change the layout while keeping what each given pane shows: the whole board if all of it was visible, otherwise the same centre. */
function relayout(change: () => void, panes: PaneId[] = [currentPane()]): void {
  const before = panes.map((p) => inPane(p, () => {
    const el = viewportEl(), r = contentBounds(), v = view(), w = el?.clientWidth ?? 0, h = el?.clientHeight ?? 0;
    return { p, v, w, h, all: !!r && r.x * v.z + v.x >= 0 && r.y * v.z + v.y >= 0 && (r.x + r.w) * v.z + v.x <= w && (r.y + r.h) * v.z + v.y <= h };
  }));
  change();
  requestAnimationFrame(() => before.forEach(({ p, v, w, h, all }) => inPane(p, () => {
    const now = viewportEl();
    if (!now) return;
    if (all) fitContent(); else setView({ ...v, x: v.x + (now.clientWidth - w) / 2, y: v.y + (now.clientHeight - h) / 2 });
  })));
}

export function openSplit(at?: { board: string; ratio: number; left: boolean }): void {
  if (get().split) return;
  const p = currentPane(), board = at?.board ?? companion();
  inPane(otherPane(p), () => { setLive({ measured: {} }); set({ boardId: board, views: {}, sel: [], selConn: null }); });
  set({ split: { ratio: at?.ratio ?? 0.5, left: at && !at.left ? otherPane(p) : p }, trayOpen: false });
}
export function toggleSplit(): void {
  if (isTracking()) return;
  if (get().split) closePane(otherPane(currentPane())); else relayout(() => openSplit());
}
export function closePane(p: PaneId): void {
  if (!activate(otherPane(p))) return;
  relayout(() => set({ split: null }));
}
export function swapPanes(): void {
  const { split } = get();
  if (split) relayout(() => set({ split: { ...split, left: otherPane(split.left) } }), [0, 1]);
}
export function setRatio(r: number): void {
  const { split } = get();
  if (split) set({ split: { ...split, ratio: Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, r)) } });
}

/** A reload brings the same split back. Kept per browser tab. */
const KEY = 'gameboard.split';
export function restoreSplit(): void {
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as { board: string; ratio: number; left: boolean } | null;
    if (s && get().ws.boards[s.board] && s.ratio >= MIN_RATIO && s.ratio <= 1 - MIN_RATIO) openSplit(s);
  } catch { /* start in single view */ }
  let last = '';
  onState((s) => {
    const now = JSON.stringify(s.split && { board: s.other.boardId, ratio: s.split.ratio, left: s.split.left === s.pane });
    if (now === last) return;
    last = now;
    try { sessionStorage.setItem(KEY, now); } catch { /* storage may be blocked */ }
  });
}
