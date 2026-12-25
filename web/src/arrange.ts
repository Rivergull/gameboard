import { groupCards, isPlaced, reorder, topLevel, ungroupCards, withGroups, type LayerMove } from '@gameboard/shared';
import { rectOf } from './canvas/geometry.ts';
import { board, get, mutate, set, toast } from './store.ts';

/** Selected cards that stand on the canvas, so not those in the tray or stacked in a column. */
export const arrangeable = (): string[] => { const b = board(); return get().sel.filter((id) => b.cards[id] && isPlaced(b, b.cards[id]!)); };

const MOVED: Record<LayerMove, string> = { front: 'Brought to front', forward: 'Brought forward', backward: 'Sent backward', back: 'Sent to back' };
export function moveLayer(how: LayerMove): void {
  const ids = arrangeable(), here = get().boardId;
  if (ids.length) mutate(MOVED[how], (d) => reorder(d.boards[here]!, ids, how, rectOf));
}

export const canGroup = (): boolean => { const b = board(), ids = topLevel(b, arrangeable()), g = b.cards[ids[0] ?? '']?.groupId; return ids.length > 1 && !(g && ids.every((id) => b.cards[id]!.groupId === g)); };
export const canUngroup = (): boolean => { const b = board(); return arrangeable().some((id) => withGroups(b, [id]).length > 1); };
export function groupSelection(): void {
  const here = get().boardId, ids = topLevel(board(), withGroups(board(), arrangeable()));
  if (!canGroup()) return;
  mutate(`Grouped ${ids.length} cards`, (d) => { groupCards(d.boards[here]!, ids); });
  set({ sel: ids });
}
export function ungroupSelection(): void {
  const here = get().boardId, ids = arrangeable();
  if (canUngroup()) mutate('Ungrouped cards', (d) => ungroupCards(d.boards[here]!, ids));
}

export function toggleLock(): void {
  const here = get().boardId, b = board(), ids = arrangeable();
  if (!ids.length) return;
  const on = !ids.every((id) => b.cards[id]!.locked), n = ids.length > 1 ? `${ids.length} cards` : 'card';
  mutate(`${on ? 'Locked' : 'Unlocked'} ${n}`, (d) => { for (const id of ids) { const c = d.boards[here]!.cards[id]!; if (on) c.locked = true; else delete c.locked; } });
  toast(on ? `Locked ${n}. Click it and press Ctrl+Shift+L to unlock.` : `Unlocked ${n}.`);
}
