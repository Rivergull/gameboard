import { CardSchema, BoardSchema, ConnectorSchema, copyCards, pasteClip, unionRect, type Clip, type Rect } from '@gameboard/shared';
import { z } from 'zod';
import { addImages } from './assets.ts';
import { rectOf, toWorld, viewportEl } from './canvas/geometry.ts';
import { createAt, deleteCards } from './canvas/interact.ts';
import { get, mutate, set } from './store.ts';

const MARK = 'gameboard/cards:';
const ClipSchema = z.object({ srcSlug: z.string(), cards: z.array(CardSchema), connectors: z.array(ConnectorSchema), boards: z.array(BoardSchema) });

export const pointer = { x: 0, y: 0 };
addEventListener('pointermove', (e) => { pointer.x = e.clientX; pointer.y = e.clientY; });
const typing = () => !!document.activeElement?.closest('input,textarea,[contenteditable]');

/** Copy text also carries a readable marker, so cards paste across tabs and backups alike. */
export const pastePoint = () => {
  const r = viewportEl()!.getBoundingClientRect();
  const inside = pointer.x > r.left && pointer.x < r.right && pointer.y > r.top && pointer.y < r.bottom;
  return toWorld(inside ? pointer.x : r.left + r.width / 2, inside ? pointer.y : r.top + r.height / 2);
};

/** Cards that stand on their own in a clip, not inside a copied column or frame. */
const tops = (clip: Clip) => { const held = new Set(clip.cards.map((c) => c.id)); return clip.cards.filter((c) => !c.columnId && !(c.frameId && held.has(c.frameId))); };
/** A fresh copy should be movable straight away. What is locked inside a copied frame stays locked. */
const unlockTops = (clip: Clip) => tops(clip).forEach((c) => { delete c.locked; });

export function duplicate(ids: string[]): void {
  const { ws, boardId } = get();
  const clip = copyCards(ws, boardId, ids);
  // Copies of cards inside a column land beside it.
  for (const c of clip.cards) if (!c.columnId) { const r = rectOf(c.id); if (r) { c.x = r.x; c.y = r.y; c.w = r.w; } }
  // A whole screen is copied beside itself, ready to become the next one in the flow.
  const only = ids.length === 1 ? ws.boards[boardId]!.cards[ids[0]!] : undefined, screen = only?.type === 'frame' && !only.frameId;
  unlockTops(clip);
  let made: string[] = [];
  mutate('Duplicated', (d) => { made = pasteClip(d, boardId, clip, screen ? { dx: only.w + 80, dy: 0 } : { dx: 28, dy: 28 }); });
  set({ sel: made, selConn: null });
}

function onCopy(e: ClipboardEvent): void {
  const { sel, ws, boardId } = get();
  if (typing() || get().play || !sel.length || !e.clipboardData) return;
  e.preventDefault();
  e.clipboardData.setData('text/plain', MARK + JSON.stringify(copyCards(ws, boardId, sel)));
  if (e.type === 'cut') deleteCards(sel);
}

function onPaste(e: ClipboardEvent): void {
  if (typing() || get().play || !e.clipboardData) return;
  const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
  const at = pastePoint();
  if (files.length) { e.preventDefault(); void addImages(files, at); return; }
  const text = e.clipboardData.getData('text/plain');
  if (!text.trim()) return;
  e.preventDefault();
  if (!text.startsWith(MARK)) return createAt('note', at, null, text);
  let clip: Clip;
  try { clip = ClipSchema.parse(JSON.parse(text.slice(MARK.length))); } catch { return; }
  unlockTops(clip);
  const box = unionRect(tops(clip).map((c): Rect => ({ x: c.x, y: c.y, w: c.w, h: 0 })));
  if (!box) return;
  const { boardId, ws } = get();
  clip.boards = clip.boards.filter((b) => !!b.id);
  clip.cards = clip.cards.filter((c) => c.type !== 'image' || ws.manifest.assets[c.assetId]);
  let made: string[] = [];
  mutate('Pasted', (d) => { made = pasteClip(d, boardId, clip, { dx: Math.round(at.x - box.x - box.w / 2), dy: Math.round(at.y - box.y) }); });
  set({ sel: made, selConn: null });
}
export function installClipboard(): void {
  addEventListener('copy', onCopy);
  addEventListener('cut', onCopy);
  addEventListener('paste', onPaste);
}
