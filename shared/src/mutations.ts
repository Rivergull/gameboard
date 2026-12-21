import { produce, setAutoFreeze } from 'immer';
import { parseCached, rewriteExprRefs, rewriteTextRefs } from './formula.ts';
import { indexNames, type NameIndex } from './compute.ts';
import { columnChildren } from './layout.ts';
import type { Board, BoardCard, Card, Connector, Endpoint, Workspace } from './types.ts';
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
  for (const b of Object.values(ws.boards)) for (const c of Object.values(b.cards)) if (c.type === 'value') m.set(c.id, `${b.id}|${b.slug}.${c.key}`);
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

/** Like Excel: rename or move a cell and everything that pointed at it still does. */
function fixRefs(before: Workspace, after: Workspace, d: Workspace): void {
  const was = indexNames(before), now = indexNames(after);
  for (const b of Object.values(after.boards)) for (const c of Object.values(b.cards)) {
    if (c.type !== 'value' && c.type !== 'note') continue;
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

export const DEFAULT_W: Record<Card['type'], number> = { note: 240, image: 200, board: 140, column: 280, checklist: 250, value: 180 };

type Loose<T> = T extends unknown ? Partial<T> & { type: Card['type'] } : never;
export type CardInput = Loose<Card>;

export function newCard(input: CardInput): Card {
  const base = { id: uid('c'), x: 0, y: 0, w: DEFAULT_W[input.type], h: 0 };
  const extra = {
    note: { text: '' }, image: { caption: '', frameless: false, assetId: '' }, board: { boardId: '' }, column: { title: 'Column', collapsed: false },
    checklist: { title: 'To-do', items: [] }, value: { label: 'Value', key: '', expr: '' },
  }[input.type];
  return { ...base, ...extra, ...input } as Card;
}

const topZ = (b: Board) => Object.values(b.cards).reduce((m, c) => Math.max(m, c.z ?? 0), 0) + 1;

export function putCard(ws: Workspace, boardId: string, input: CardInput): Card {
  const b = ws.boards[boardId]!;
  const c = newCard(input);
  if (c.type === 'value') c.key = uniqueName(slugify(c.key || c.label), keysOn(b));
  if (c.type !== 'column') c.z ??= topZ(b);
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

/** Include column children whenever their column is included. */
export const withChildren = (b: Board, ids: Iterable<string>): string[] => {
  const s = new Set(ids);
  for (const c of Object.values(b.cards)) if (c.columnId && s.has(c.columnId)) s.add(c.id);
  return [...s].filter((id) => b.cards[id]);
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
  const all = withChildren(a, ids).filter((id) => {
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
    if (c.type === 'value') c.key = uniqueName(c.key, keysOn(b));
    if (c.type === 'board') ws.boards[c.boardId]!.parentBoardId = toId;
    if (!c.columnId) {
      if (place === 'unsorted') c.unsorted = true;
      else { delete c.unsorted; c.x += place.dx; c.y += place.dy; }
    }
    if (c.type !== 'column') c.z = z++;
    b.cards[id] = c;
  }
  pruneLinks(a);
  return refused;
}

/** Insert cards into a column at an index among its current children. */
export function intoColumn(ws: Workspace, boardId: string, ids: string[], columnId: string, index = Infinity): void {
  const b = ws.boards[boardId]!;
  const moving = ids.map((id) => b.cards[id]).filter((c): c is Card => !!c && c.type !== 'column' && c.id !== columnId);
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
  });
}

export function placeCard(b: Board, id: string, x: number, y: number): void {
  const c = b.cards[id];
  if (!c) return;
  c.x = Math.round(x);
  c.y = Math.round(y);
  delete c.columnId; delete c.order; delete c.unsorted;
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
  if (f && t) for (const k of Object.values(b.connectors)) if (cardOf(k.from) === f && cardOf(k.to) === t) {
    // Drawing over an auto link promotes it to a real one, so it starts counting in INPUTS.
    Object.assign(k, input, { id: k.id });
    if (!input.auto) delete k.auto;
    return k;
  }
  const k: Connector = { id: uid('k'), style: data ? 'curve' : 'straight', ...(data ? { arrowEnd: true } : {}), ...input };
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
    cards: all.map((id) => { const c = { ...b.cards[id]! } as Card; if (c.columnId && !set.has(c.columnId)) { delete c.columnId; delete c.order; } return c; }),
    connectors: Object.values(b.connectors).filter((k) => { const f = cardOf(k.from), t = cardOf(k.to); return f && t && set.has(f) && set.has(t); }),
    boards,
  });
}

/** Paste with fresh ids. References between copied boxes follow the copies; outside references stay put. */
export function pasteClip(ws: Workspace, boardId: string, clip: Clip, offset: { dx: number; dy: number }): string[] {
  const dst = ws.boards[boardId]!;
  const ids = new Map<string, string>(), boardIds = new Map<string, string>(), slugs = new Map<string, string>(), keys = new Map<string, string>();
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
    if (n.type === 'board') n.boardId = boardIds.get(n.boardId) ?? n.boardId;
    if (n.type === 'value') { if (top) n.key = keys.get(n.key)!; n.expr = rewriteExprRefs(n.expr, rename(top)); }
    if (n.type === 'note') n.text = rewriteTextRefs(n.text, rename(top));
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
  for (const c of clip.cards) {
    const n = remap(c, true);
    n.x += offset.dx; n.y += offset.dy;
    delete n.unsorted;
    if (n.type !== 'column') n.z = z++;
    dst.cards[n.id] = n;
  }
  for (const k of clip.connectors.map(relink)) dst.connectors[k.id] = k;
  return clip.cards.filter((c) => !c.columnId).map((c) => ids.get(c.id)!);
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
        if (c.type === 'column') { delete c.columnId; delete c.order; }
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
