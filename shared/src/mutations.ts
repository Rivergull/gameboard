import { produce, setAutoFreeze } from 'immer';
import { parseCached, rewriteExprRefs, rewriteTextRefs } from './formula.ts';
import { indexNames, type NameIndex } from './compute.ts';
import { cardRect, columnChildren, frameAt, framesOf, isPlaced, overlaps, siblingsOf, unionRect } from './layout.ts';
import type { Board, BoardCard, Card, Connector, Endpoint, Rect, UiCard, Workspace } from './types.ts';
import { UI_DEFAULTS } from './ui.ts';
import { slugify, uid, uniqueName } from './util.ts';

setAutoFreeze(false);

/** Deep copy that also accepts immer drafts, which structuredClone rejects. Workspace data is plain JSON. */
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/**
 * Every function below mutates the workspace draft it is given. Run them through `transact`, which also
 * keeps formulas pointing at the right boxes after renames or moves, and maintains auto links.
 */
export function transact(ws: Workspace, recipe: (d: Workspace) => void): Workspace {
  let next = produce(ws, (d) => { recipe(d); });
  if (next === ws) return ws;
  if (namesChanged(ws, next)) next = produce(next, (d) => fixRefs(ws, next, d));
  return produce(next, (d) => syncAutoLinks(ws, next, d));
}

const nameMap = (ws: Workspace) => {
  const m = new Map<string, string>();
  for (const b of Object.values(ws.boards)) for (const c of Object.values(b.cards)) {
    if (c.type === 'value') m.set(c.id, `${b.id}|${b.slug}.${c.key}`);
    // Notes and interface elements only read names, so for them just the board matters.
    else if (c.type === 'note' || c.type === 'ui') m.set(c.id, b.id);
  }
  return m;
};
function namesChanged(a: Workspace, b: Workspace): boolean {
  const next = nameMap(b);
  for (const [id, name] of nameMap(a)) if (next.has(id) && next.get(id) !== name) return true;
  return false;
}

/** Shortest name for a Value Box as seen from a board. */
const nameFrom = (ws: Workspace, names: NameIndex, boardId: string, targetId: string) => {
  const home = ws.boards[names.boardOf.get(targetId)!]!;
  const key = (home.cards[targetId] as { key: string }).key;
  return home.id === boardId ? key : `${home.slug}.${key}`;
};

const UI_EXPRS = ['value', 'max', 'disabledWhen'] as const;
const renameUi = (c: UiCard, rename: (name: string) => string): void => {
  c.text = rewriteTextRefs(c.text, rename);
  for (const k of UI_EXPRS) if (c[k]) c[k] = rewriteExprRefs(c[k]!, rename);
};

/** Like Excel: rename or move a cell and everything that pointed at it still does. */
function fixRefs(before: Workspace, after: Workspace, d: Workspace): void {
  const was = indexNames(before), now = indexNames(after);
  for (const b of Object.values(after.boards)) for (const c of Object.values(b.cards)) {
    if (c.type !== 'value' && c.type !== 'note' && c.type !== 'ui') continue;
    const oldHome = Object.values(before.boards).find((x) => x.cards[c.id]);
    const old = oldHome?.cards[c.id];
    if (!old || !oldHome) continue;
    const rename = (name: string) => {
      const target = was.resolve(oldHome.id, name);
      if (!target || !now.boardOf.has(target.id) || now.resolve(b.id, name)?.id === target.id) return name;
      return nameFrom(after, now, b.id, target.id);
    };
    const dc = d.boards[b.id]!.cards[c.id]!;
    if (dc.type === 'value' && old.type === 'value' && old.expr === dc.expr) dc.expr = rewriteExprRefs(dc.expr, rename);
    else if (dc.type === 'note' && old.type === 'note' && old.text === dc.text) dc.text = rewriteTextRefs(dc.text, rename);
    else if (dc.type === 'ui' && old.type === 'ui' && old.text === dc.text && UI_EXPRS.every((k) => old[k] === dc[k])) renameUi(dc, rename);
  }
}

const cardOf = (e: Endpoint) => ('cardId' in e ? e.cardId : undefined);

/** After a formula changes, link the boxes it reads (same board) and drop auto links it no longer needs. */
function syncAutoLinks(before: Workspace, after: Workspace, d: Workspace): void {
  let names: NameIndex | undefined;
  for (const b of Object.values(after.boards)) {
    if (before.boards[b.id]?.cards === b.cards) continue;
    let incoming: Map<string, Connector[]> | undefined;
    for (const c of Object.values(b.cards)) {
      if (c.type !== 'value') continue;
      const old = before.boards[b.id]?.cards[c.id];
      if (old === c || (old?.type === 'value' && old.expr === c.expr)) continue;
      const p = parseCached(c.expr);
      if (!('ast' in p)) continue;
      names ??= indexNames(after);
      const want = new Set(p.refs.map((r) => names!.resolve(b.id, r)?.id).filter((id): id is string => !!id && id !== c.id && !!b.cards[id]));
      const conns = d.boards[b.id]!.connectors;
      if (!incoming) {
        incoming = new Map();
        for (const k of Object.values(b.connectors)) {
          const t = cardOf(k.to);
          if (t) { const l = incoming.get(t); if (l) l.push(k); else incoming.set(t, [k]); }
        }
      }
      for (const k of incoming.get(c.id) ?? []) {
        const from = cardOf(k.from);
        if (from && want.has(from)) want.delete(from);
        else if (k.auto) delete conns[k.id];
      }
      for (const from of want) {
        const id = uid('k');
        conns[id] = { id, from: { cardId: from }, to: { cardId: c.id }, style: 'curve', arrowEnd: true, auto: true };
      }
    }
  }
}

export const keysOn = (b: Board, except?: string) =>
  new Set(Object.values(b.cards).flatMap((c) => (c.type === 'value' && c.id !== except ? [c.key] : [])));
export const slugsIn = (ws: Workspace, except?: string) => new Set(Object.values(ws.boards).filter((b) => b.id !== except).map((b) => b.slug));

export const DEFAULT_W: Record<Card['type'], number> = { note: 240, image: 200, board: 140, column: 280, checklist: 250, value: 180, frame: 1280, ui: 160 };

type Loose<T> = T extends unknown ? Partial<T> & { type: Card['type'] } : never;
export type CardInput = Loose<Card>;

export function newCard(input: CardInput): Card {
  const base = { id: uid('c'), x: 0, y: 0, w: DEFAULT_W[input.type], h: 0 };
  const extra = {
    note: { text: '' }, image: { caption: '', frameless: false, assetId: '' }, board: { boardId: '' }, column: { title: 'Column', collapsed: false },
    checklist: { title: 'To-do', items: [] }, value: { label: 'Value', key: '', expr: '' },
    frame: { title: 'Screen', h: 720 }, ui: { kind: 'panel', text: '' },
  }[input.type];
  const kind = input.type === 'ui' ? UI_DEFAULTS[(input as Partial<UiCard>).kind ?? 'panel'] : undefined;
  const sized = kind && { w: kind.w, h: kind.h, text: kind.text, ...(kind.value ? { value: kind.value } : {}) };
  return { ...base, ...extra, ...sized, ...input } as Card;
}

export const topZ = (b: Board) => Object.values(b.cards).reduce((m, c) => Math.max(m, c.z ?? 0), 0) + 1;

export function putCard(ws: Workspace, boardId: string, input: CardInput): Card {
  const b = ws.boards[boardId]!;
  const c = newCard(input);
  if (c.type === 'value') c.key = uniqueName(slugify(c.key || c.label), keysOn(b));
  c.z ??= topZ(b);
  if (c.columnId && c.order === undefined) c.order = nextOrder(b, c.columnId);
  b.cards[c.id] = c;
  return c;
}

const nextOrder = (b: Board, columnId: string) => Math.max(0, ...columnChildren(b, columnId).map((c) => c.order ?? 0)) + 1;

export function createBoard(ws: Workspace, parentId: string, title: string, opts: { board?: Partial<Board>; tile?: Partial<BoardCard> } = {}): { board: Board; tile: BoardCard } {
  const board: Board = {
    id: uid('b'), title, slug: '', parentBoardId: parentId, color: 'lime', icon: 'layout', cards: {}, connectors: {}, ...opts.board,
  };
  board.slug = uniqueName(slugify(title, 'board'), slugsIn(ws));
  ws.boards[board.id] = board;
  const tile = putCard(ws, parentId, { type: 'board', ...opts.tile, boardId: board.id }) as BoardCard;
  return { board, tile };
}

export function renameBoard(ws: Workspace, boardId: string, title: string): void {
  const b = ws.boards[boardId]!;
  b.title = title;
  b.slug = uniqueName(slugify(title, 'board'), slugsIn(ws, boardId));
}

/** Apply a partial edit. The key follows the label until someone sets a key by hand. */
export function editCard(ws: Workspace, boardId: string, id: string, patch: Partial<Card>): void {
  const b = ws.boards[boardId];
  const c = b?.cards[id];
  if (!b || !c) return;
  const { id: _i, type: _t, ...rest } = patch as Partial<Card> & Record<string, unknown>;
  if (c.type === 'value') {
    const p = rest as { label?: string; key?: string };
    const followed = c.key.replace(/_\d+$/, '') === slugify(c.label).replace(/_\d+$/, '');
    if (p.key !== undefined) p.key = uniqueName(slugify(p.key || p.label || c.label), keysOn(b, id));
    else if (p.label !== undefined && p.label !== c.label && followed) p.key = uniqueName(slugify(p.label), keysOn(b, id));
  }
  for (const [k, v] of Object.entries(rest)) {
    if (v === undefined || v === null) delete (c as unknown as Record<string, unknown>)[k];
    else (c as unknown as Record<string, unknown>)[k] = v;
  }
}

export const descendants = (ws: Workspace, boardId: string): string[] => {
  const out = [boardId];
  for (let i = 0; i < out.length; i++) for (const b of Object.values(ws.boards)) if (b.parentBoardId === out[i] && !out.includes(b.id)) out.push(b.id);
  return out;
};

/** Include everything held by an included column or frame. */
export const withChildren = (b: Board, ids: Iterable<string>): string[] => {
  const s = new Set(ids);
  for (let n = -1; n !== s.size;) {
    n = s.size;
    for (const c of Object.values(b.cards)) if ((c.columnId && s.has(c.columnId)) || (c.frameId && s.has(c.frameId))) s.add(c.id);
  }
  return [...s].filter((id) => b.cards[id]);
};

/** Leave out cards whose column or frame is in the list too, since those come along by themselves. */
export const topLevel = (b: Board, ids: Iterable<string>): string[] => {
  const s = new Set(ids);
  return [...s].filter((id) => {
    const c = b.cards[id];
    if (!c || (c.columnId && s.has(c.columnId))) return false;
    const home = c.columnId ? b.cards[c.columnId] ?? c : c;
    return !framesOf(b, home).some((f) => s.has(f.id));
  });
};

export function removeCards(ws: Workspace, boardId: string, ids: string[]): void {
  const b = ws.boards[boardId];
  if (!b) return;
  for (const id of withChildren(b, ids)) {
    const c = b.cards[id]!;
    if (c.type === 'board') for (const x of descendants(ws, c.boardId)) if (x !== ws.manifest.rootBoardId) delete ws.boards[x];
    delete b.cards[id];
  }
  pruneLinks(b);
}
const pruneLinks = (b: Board) => {
  for (const k of Object.values(b.connectors)) for (const e of [k.from, k.to]) { const id = cardOf(e); if (id && !b.cards[id]) delete b.connectors[k.id]; }
};

/** Move cards (and the links between them) to another board. Returns ids that could not move. */
export function moveToBoard(ws: Workspace, fromId: string, toId: string, ids: string[], place: 'unsorted' | { dx: number; dy: number }): string[] {
  const a = ws.boards[fromId], b = ws.boards[toId];
  if (!a || !b || fromId === toId) return ids;
  const refused: string[] = [];
  const z0 = (id: string) => a.cards[id]!.z ?? 0;
  const all = withChildren(a, ids).sort((p, q) => z0(p) - z0(q)).filter((id) => {
    const c = a.cards[id]!;
    const bad = c.type === 'board' && descendants(ws, c.boardId).includes(toId);
    if (bad) refused.push(id);
    return !bad;
  });
  const set = new Set(all);
  for (const k of Object.values(a.connectors)) {
    const f = cardOf(k.from), t = cardOf(k.to);
    if (f && t && set.has(f) && set.has(t)) b.connectors[k.id] = k;
  }
  let z = topZ(b);
  for (const id of all) {
    const c = { ...a.cards[id]! } as Card;
    delete a.cards[id];
    if (c.columnId && !set.has(c.columnId)) { delete c.columnId; delete c.order; }
    if (c.frameId && !set.has(c.frameId)) delete c.frameId;
    if (c.type === 'value') c.key = uniqueName(c.key, keysOn(b));
    if (c.type === 'board') ws.boards[c.boardId]!.parentBoardId = toId;
    if (!c.columnId) {
      if (place === 'unsorted') { if (!c.frameId) { c.unsorted = true; delete c.groupId; } }
      else { delete c.unsorted; c.x += place.dx; c.y += place.dy; }
    }
    c.z = z++;
    b.cards[id] = c;
  }
  // A board tile that had to stay behind may have lost the column or frame around it.
  for (const id of refused) {
    const c = a.cards[id]!;
    if (c.columnId && !a.cards[c.columnId]) { delete c.columnId; delete c.order; }
    if (c.frameId && !a.cards[c.frameId]) delete c.frameId;
  }
  pruneLinks(a);
  return refused;
}

/** Insert cards into a column at an index among its current children. */
export function intoColumn(ws: Workspace, boardId: string, ids: string[], columnId: string, index = Infinity): void {
  const b = ws.boards[boardId]!;
  const moving = ids.map((id) => b.cards[id]).filter((c): c is Card => !!c && c.type !== 'column' && c.type !== 'frame' && c.id !== columnId);
  const set = new Set(moving.map((c) => c.id));
  const kids = columnChildren(b, columnId);
  const at = kids.slice(0, index).filter((c) => !set.has(c.id)).length;
  const rest = kids.filter((c) => !set.has(c.id));
  rest.splice(at, 0, ...moving);
  rest.forEach((c, i) => {
    const d = b.cards[c.id]!;
    d.columnId = columnId;
    d.order = i + 1;
    delete d.unsorted;
    if (set.has(c.id)) { delete d.frameId; delete d.groupId; }
  });
}

/** Move a card to a spot on the canvas. A frame brings its contents. Call `settle` afterwards to update which frame it is in. */
export function placeCard(b: Board, id: string, x: number, y: number): void {
  const c = b.cards[id];
  if (!c) return;
  const dx = Math.round(x) - c.x, dy = Math.round(y) - c.y;
  for (const k of c.type === 'frame' ? withChildren(b, [id]) : [id]) { const m = b.cards[k]!; if (k === id || !m.columnId) { m.x += dx; m.y += dy; } }
  delete c.columnId; delete c.order; delete c.unsorted;
}
export function toTray(b: Board, id: string): void {
  const c = b.cards[id];
  if (!c) return;
  delete c.columnId; delete c.order; delete c.frameId; delete c.groupId;
  c.unsorted = true;
}

/**
 * Put moved cards in the frame under their centre, or take them out of the one they left. Groups go as
 * one. With `keep`, a card stays in its frame while its centre is still inside, even under a popup.
 */
export function settle(b: Board, ids: string[], opts: { keep?: boolean; rect?: (id: string) => Rect | null } = {}): void {
  const rect = opts.rect ?? ((id: string) => cardRect(b, b.cards[id]!));
  const units = new Map<string, Card[]>();
  for (const id of topLevel(b, ids)) {
    const c = b.cards[id]!;
    if (!isPlaced(b, c)) continue;
    const u = units.get(c.groupId ?? id);
    if (u) u.push(c); else units.set(c.groupId ?? id, [c]);
  }
  for (const cards of units.values()) {
    const r = unionRect(cards.map((c) => rect(c.id)).filter((x): x is Rect => !!x));
    if (!r) continue;
    const home = cards[0]!.frameId ? b.cards[cards[0]!.frameId] : undefined, cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    const stays = opts.keep !== false && home && cards.every((c) => c.frameId === home.id) && cx >= home.x && cx < home.x + home.w && cy >= home.y && cy < home.y + home.h;
    const f = stays ? home : frameAt(b, r, new Set(withChildren(b, cards.map((c) => c.id))), cards.some((c) => c.type === 'frame'));
    for (const c of cards.sort((p, q) => (p.z ?? 0) - (q.z ?? 0))) {
      if (c.frameId === f?.id) continue;
      if (f) c.frameId = f.id; else delete c.frameId;
      c.z = topZ(b);
    }
  }
}

export type LayerMove = 'front' | 'forward' | 'backward' | 'back';
/** Restack cards among their siblings, as one block. Single steps pass the next card they overlap, so every step is visible. */
export function reorder(b: Board, ids: string[], how: LayerMove, rect = (id: string): Rect | null => cardRect(b, b.cards[id]!)): void {
  const todo = new Set(topLevel(b, ids).filter((id) => isPlaced(b, b.cards[id]!)));
  while (todo.size) {
    const all = siblingsOf(b, b.cards[[...todo][0]!]!), mine = all.filter((c) => todo.has(c.id)), rest = all.filter((c) => !todo.has(c.id));
    mine.forEach((c) => todo.delete(c.id));
    const rects = mine.map((c) => rect(c.id)).filter((r): r is Rect => !!r);
    const touches = (c: Card) => { const r = rect(c.id); return !!r && rects.some((m) => overlaps(m, r)); };
    let at = how === 'back' ? 0 : rest.length;
    if (how === 'forward') {
      const above = all.slice(all.indexOf(mine[mine.length - 1]!) + 1), next = above.find(touches) ?? above[0];
      if (next) at = rest.indexOf(next) + 1;
    } else if (how === 'backward') {
      const below = all.slice(0, all.indexOf(mine[0]!)), next = below.findLast(touches) ?? below[below.length - 1];
      at = next ? rest.indexOf(next) : 0;
    }
    rest.splice(at, 0, ...mine);
    if (rest.some((c, i) => c !== all[i])) rest.forEach((c, i) => { if (c.z !== i + 1) c.z = i + 1; });
  }
}
/** True if a sibling in front covers part of this card. */
export function isUnder(b: Board, id: string, rect: (id: string) => Rect | null): boolean {
  const all = siblingsOf(b, b.cards[id]!), r = rect(id);
  return !!r && all.slice(all.findIndex((c) => c.id === id) + 1).some((c) => { const o = rect(c.id); return !!o && overlaps(r, o); });
}

export const groupMembers = (b: Board, id: string): string[] => {
  const c = b.cards[id];
  return c?.groupId && isPlaced(b, c) ? Object.values(b.cards).filter((x) => x.groupId === c.groupId && isPlaced(b, x)).map((x) => x.id) : [id];
};
/** Every id plus the rest of its group. */
export const withGroups = (b: Board, ids: Iterable<string>): string[] => [...new Set([...ids].flatMap((id) => groupMembers(b, id)))];
export function groupCards(b: Board, ids: string[]): string | null {
  const cards = topLevel(b, ids).map((id) => b.cards[id]!).filter((c) => isPlaced(b, c));
  if (cards.length < 2) return null;
  const g = uid('g');
  for (const c of cards) c.groupId = g;
  return g;
}
export function ungroupCards(b: Board, ids: string[]): void {
  for (const id of withGroups(b, ids)) delete b.cards[id]?.groupId;
}

export function groupIntoColumn(ws: Workspace, boardId: string, ids: string[], at: { x: number; y: number }, title = 'Column'): Card {
  const b = ws.boards[boardId]!;
  const w = Math.max(220, Math.min(480, Math.max(...ids.map((id) => b.cards[id]?.w ?? 0)) + 20));
  const col = putCard(ws, boardId, { type: 'column', title, x: Math.round(at.x), y: Math.round(at.y), w });
  intoColumn(ws, boardId, ids, col.id);
  return col;
}

export function putConnector(ws: Workspace, boardId: string, input: Partial<Connector> & Pick<Connector, 'from' | 'to'>): Connector | null {
  const b = ws.boards[boardId]!;
  const f = cardOf(input.from), t = cardOf(input.to);
  if ((f && !b.cards[f]) || (t && !b.cards[t]) || (f && f === t)) return null;
  const data = !!f && !!t && b.cards[f]!.type === 'value' && b.cards[t]!.type === 'value';
  // A link from something on a screen to a screen is a step in play mode, so it shows its direction.
  const step = !!f && !!t && b.cards[t]!.type === 'frame' && (b.cards[f]!.type === 'frame' || !!(b.cards[b.cards[f]!.columnId ?? ''] ?? b.cards[f]!).frameId);
  if (f && t) for (const k of Object.values(b.connectors)) if (cardOf(k.from) === f && cardOf(k.to) === t) {
    // Drawing over an auto link promotes it to a real one, so it starts counting in INPUTS.
    Object.assign(k, input, { id: k.id });
    if (!input.auto) delete k.auto;
    return k;
  }
  const k: Connector = { id: uid('k'), style: data ? 'curve' : 'straight', ...(data || step ? { arrowEnd: true } : {}), ...input };
  b.connectors[k.id] = k;
  return k;
}

/** Link every card into the last one, in the order given. Pairs that are already linked are left alone. Returns the new links. */
export function linkCards(ws: Workspace, boardId: string, ids: string[]): Connector[] {
  const b = ws.boards[boardId]!, last = ids[ids.length - 1]!, made: Connector[] = [];
  for (const id of new Set(ids.slice(0, -1))) if (!linkBetween(b, id, last)) {
    const k = putConnector(ws, boardId, { from: { cardId: id }, to: { cardId: last } });
    if (k) made.push(k);
  }
  return made;
}
/** The drawn link from one card to another. A plain line has no direction, so it counts both ways, except between Value Boxes. */
export function linkBetween(b: Board, from: string, to: string): Connector | undefined {
  const data = b.cards[from]?.type === 'value' && b.cards[to]?.type === 'value';
  return Object.values(b.connectors).find((k) => {
    if (k.auto) return false;
    const f = cardOf(k.from), t = cardOf(k.to);
    return (f === from && t === to) || (!data && !k.arrowStart && !k.arrowEnd && f === to && t === from);
  });
}

const boardFields = ({ title, color, icon }: Board) => ({ title, color, icon });

export interface Clip { srcSlug: string; cards: Card[]; connectors: Connector[]; boards: Board[] }

export function copyCards(ws: Workspace, boardId: string, ids: string[]): Clip {
  const b = ws.boards[boardId]!;
  const all = withChildren(b, ids);
  const set = new Set(all);
  const boards = all.flatMap((id) => { const c = b.cards[id]!; return c.type === 'board' ? descendants(ws, c.boardId).map((x) => ws.boards[x]!) : []; });
  return clone({
    srcSlug: b.slug,
    cards: all.map((id) => { const c = { ...b.cards[id]! } as Card; if (c.columnId && !set.has(c.columnId)) { delete c.columnId; delete c.order; } if (c.frameId && !set.has(c.frameId)) delete c.frameId; return c; }),
    connectors: Object.values(b.connectors).filter((k) => { const f = cardOf(k.from), t = cardOf(k.to); return f && t && set.has(f) && set.has(t); }),
    boards,
  });
}

/** Paste with fresh ids. References between copied boxes follow the copies; outside references stay put. */
export function pasteClip(ws: Workspace, boardId: string, clip: Clip, offset: { dx: number; dy: number }): string[] {
  const dst = ws.boards[boardId]!;
  const ids = new Map<string, string>(), boardIds = new Map<string, string>(), slugs = new Map<string, string>(), keys = new Map<string, string>();
  const groups = new Map<string, string>();
  const taken = slugsIn(ws), takenKeys = keysOn(dst);
  for (const c of clip.cards) {
    ids.set(c.id, uid('c'));
    if (c.type === 'value') { const k = uniqueName(c.key, takenKeys); takenKeys.add(k); keys.set(c.key, k); }
  }
  for (const b of clip.boards) {
    boardIds.set(b.id, uid('b'));
    const s = uniqueName(b.slug, taken);
    taken.add(s);
    slugs.set(b.slug, s);
    for (const c of Object.values(b.cards)) ids.set(c.id, uid('c'));
  }
  const rename = (top: boolean) => (name: string) => {
    const [a, k] = name.includes('.') ? (name.split('.') as [string, string]) : ['', name];
    if (a && slugs.has(a)) return `${slugs.get(a)}.${k}`;
    if (a ? a === clip.srcSlug : top) {
      if (keys.has(k)) return top ? keys.get(k)! : `${dst.slug}.${keys.get(k)}`;
      if (!a && dst.slug !== clip.srcSlug) return `${clip.srcSlug}.${k}`;
    }
    return name;
  };
  const remap = (c: Card, top: boolean): Card => {
    const n = clone(c);
    n.id = ids.get(c.id)!;
    if (n.columnId) n.columnId = ids.get(n.columnId);
    if (n.frameId) { const f = ids.get(n.frameId); if (f) n.frameId = f; else delete n.frameId; }
    if (n.groupId) { if (!groups.has(n.groupId)) groups.set(n.groupId, uid('g')); n.groupId = groups.get(n.groupId)!; }
    if (n.type === 'board') n.boardId = boardIds.get(n.boardId) ?? n.boardId;
    if (n.type === 'value') { if (top) n.key = keys.get(n.key)!; n.expr = rewriteExprRefs(n.expr, rename(top)); }
    if (n.type === 'note') n.text = rewriteTextRefs(n.text, rename(top));
    if (n.type === 'ui') renameUi(n, rename(top));
    return n;
  };
  const relink = (k: Connector): Connector => {
    const end = (e: Endpoint): Endpoint => ('cardId' in e ? { ...e, cardId: ids.get(e.cardId) ?? e.cardId } : e);
    return { ...k, id: uid('k'), from: end(k.from), to: end(k.to) };
  };
  const tops = new Set(clip.cards.filter((c) => c.type === 'board').map((c) => (c as BoardCard).boardId));
  for (const b of clip.boards) {
    const id = boardIds.get(b.id)!;
    const cards = Object.values(b.cards).map((c) => remap(c, false));
    const conns = Object.values(b.connectors).map(relink);
    ws.boards[id] = {
      ...boardFields(b), id, slug: slugs.get(b.slug)!, parentBoardId: tops.has(b.id) ? boardId : boardIds.get(b.parentBoardId!) ?? boardId,
      cards: Object.fromEntries(cards.map((c) => [c.id, c])), connectors: Object.fromEntries(conns.map((k) => [k.id, k])),
    };
  }
  let z = topZ(dst);
  for (const c of [...clip.cards].sort((p, q) => (p.z ?? 0) - (q.z ?? 0))) {
    const n = remap(c, true);
    n.x += offset.dx; n.y += offset.dy;
    delete n.unsorted;
    n.z = z++;
    dst.cards[n.id] = n;
  }
  for (const k of clip.connectors.map(relink)) dst.connectors[k.id] = k;
  const made = clip.cards.filter((c) => !c.columnId && !(c.frameId && ids.has(c.frameId))).map((c) => ids.get(c.id)!);
  settle(dst, made);
  return made;
}

/** Bring another workspace in as a sub-board of `parentId`. */
export function importWorkspace(ws: Workspace, parentId: string, other: Workspace): string {
  const root = other.boards[other.manifest.rootBoardId]!;
  for (const a of Object.values(other.manifest.assets)) ws.manifest.assets[a.id] ??= a;
  const tile = newCard({ type: 'board', boardId: root.id, unsorted: false });
  delete tile.unsorted;
  const boards = Object.values(other.boards) as Board[];
  const [id] = pasteClip(ws, parentId, { srcSlug: '', cards: [tile], connectors: [], boards }, { dx: 0, dy: 0 });
  const card = ws.boards[parentId]!.cards[id!] as BoardCard;
  ws.boards[card.boardId]!.title = other.manifest.name === root.title ? root.title : `${root.title} (imported)`;
  return card.id;
}

/** Repair anything a hand edit or partial file could have broken. Always returns a consistent workspace. */
export function normalizeWorkspace(input: Workspace): Workspace {
  return produce(input, (ws) => {
    const rootId = ws.manifest.rootBoardId;
    ws.boards[rootId] ??= { id: rootId, title: ws.manifest.name, slug: '', parentBoardId: null, color: 'lime', icon: 'layout', cards: {}, connectors: {} };
    const slugs = new Set<string>();
    const tileFor = new Set<string>();
    for (const [id, b] of Object.entries(ws.boards)) {
      b.id = id;
      const slug = uniqueName(b.slug ? slugify(b.slug, 'board') : slugify(b.title, 'board'), slugs);
      slugs.add(slug);
      if (b.slug !== slug) b.slug = slug;
      const keys = new Set<string>();
      for (const [cid, c] of Object.entries(b.cards)) {
        c.id = cid;
        if (c.columnId && b.cards[c.columnId]?.type !== 'column') { delete c.columnId; delete c.order; }
        if (c.type === 'column' || c.type === 'frame') { delete c.columnId; delete c.order; }
        if (c.frameId && (c.columnId || c.unsorted || b.cards[c.frameId]?.type !== 'frame' || framesOf(b, c).some((f) => f.id === cid))) delete c.frameId;
        if (c.type === 'value') { const k = uniqueName(slugify(c.key || c.label), keys); keys.add(k); if (c.key !== k) c.key = k; }
        if (c.type === 'board') {
          if (!ws.boards[c.boardId] || c.boardId === rootId || tileFor.has(c.boardId)) delete b.cards[cid];
          else { tileFor.add(c.boardId); if (ws.boards[c.boardId]!.parentBoardId !== id) ws.boards[c.boardId]!.parentBoardId = id; }
        }
      }
      for (const [kid, k] of Object.entries(b.connectors)) k.id = kid;
      pruneLinks(b);
    }
    ws.boards[rootId]!.parentBoardId = null;
    const reachable = new Set(descendants(ws, rootId));
    for (const b of Object.values(ws.boards)) {
      if (b.id === rootId || (tileFor.has(b.id) && reachable.has(b.id))) continue;
      if (tileFor.has(b.id)) {
        // Part of a parent loop: cut its tile so it can be re-homed under the root.
        for (const p of Object.values(ws.boards)) for (const c of Object.values(p.cards)) if (c.type === 'board' && c.boardId === b.id) delete p.cards[c.id];
      }
      b.parentBoardId = rootId;
      putCard(ws, rootId, { type: 'board', boardId: b.id, unsorted: true });
      for (const x of descendants(ws, b.id)) reachable.add(x);
    }
  });
}

export function breadcrumbs(ws: Workspace, boardId: string): Board[] {
  const out: Board[] = [];
  let b: Board | undefined = ws.boards[boardId];
  while (b && !out.includes(b)) { out.unshift(b); b = b.parentBoardId ? ws.boards[b.parentBoardId] : undefined; }
  return out;
}
