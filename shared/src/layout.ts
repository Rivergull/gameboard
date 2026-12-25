import type { Board, Card, FrameCard, Rect, Workspace } from './types.ts';

export const COLUMN_PAD = 10;
export const COLUMN_GAP = 10;

const lines = (text: string, w: number, charW: number) =>
  text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil((l.length * charW) / Math.max(20, w))), 0);

export const columnChildren = (board: Board, columnId: string): Card[] =>
  Object.values(board.cards).filter((c) => c.columnId === columnId && !c.unsorted).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

/** Text-metrics-free height estimate. The browser measures the real DOM; the bridge relies on this for layout. */
export function estimateHeight(board: Board, card: Card, width = card.w): number {
  let h = 0;
  switch (card.type) {
    case 'note': {
      h = 28;
      for (const line of card.text.split('\n')) {
        if (/^\s*([-*_])\1{2,}\s*$/.test(line)) h += 21;
        else if (/^#{1,3} /.test(line)) h += lines(line, width - 32, 9.5) * 27;
        else h += lines(line, width - 32, 7) * 21;
      }
      break;
    }
    case 'image': return Math.round((card.h || width) * (width / card.w)) + (card.caption ? 22 + lines(card.caption, width - 24, 6.6) * 18 : 0);
    case 'frame':
    case 'ui': return card.h;
    case 'board': h = Math.min(120, Math.max(44, width * 0.46)) + 58; break;
    case 'value': h = 100; break;
    case 'checklist': h = 74 + card.items.reduce((n, i) => n + lines(i.text, width - 64, 7) * 20 + 8, 0); break;
    case 'column': {
      if (card.collapsed) return 46;
      const kids = columnChildren(board, card.id);
      const inner = width - COLUMN_PAD * 2;
      h = 46 + (kids.length ? kids.reduce((n, k) => n + estimateHeight(board, k, inner) + COLUMN_GAP, 0) : 66);
    }
  }
  return Math.max(h, card.h);
}

/** Canvas rectangle of a card, resolving column children to their stacked position. */
export function cardRect(board: Board, card: Card): Rect {
  const col = card.columnId ? board.cards[card.columnId] : undefined;
  if (!col) return { x: card.x, y: card.y, w: card.w, h: estimateHeight(board, card) };
  const w = col.w - COLUMN_PAD * 2;
  let y = col.y + 46;
  if (col.type === 'column' && col.collapsed) return { x: col.x, y: col.y, w: col.w, h: 46 };
  for (const k of columnChildren(board, col.id)) {
    const h = estimateHeight(board, k, w);
    if (k.id === card.id) return { x: col.x + COLUMN_PAD, y, w, h };
    y += h + COLUMN_GAP;
  }
  return { x: col.x, y, w, h: estimateHeight(board, card, w) };
}

export function unionRect(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  const x = Math.min(...rects.map((r) => r.x)), y = Math.min(...rects.map((r) => r.y));
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
}

/** The frames a card sits in, innermost first. */
export function framesOf(b: Board, c: Card): FrameCard[] {
  const out: FrameCard[] = [];
  for (let f = c.frameId ? b.cards[c.frameId] : undefined; f?.type === 'frame' && !out.includes(f); f = f.frameId ? b.cards[f.frameId] : undefined) out.push(f);
  return out;
}
/** On the canvas in its own right: not in the tray (itself or its frame) and not arranged by a column. */
export const isPlaced = (b: Board, c: Card) => !c.unsorted && !c.columnId && !framesOf(b, c).some((f) => f.unsorted);
export const placedCards = (b: Board) => Object.values(b.cards).filter((c) => isPlaced(b, c));
/** Frames clip what they hold, so only cards outside frames count. */
export const boardBounds = (b: Board) => unionRect(placedCards(b).filter((c) => !c.frameId).map((c) => cardRect(b, c)));

export const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** Columns and frames on the open board form a base layer: links run over them and under everything else. */
const isBase = (c: Card) => !c.frameId && (c.type === 'column' || c.type === 'frame');
const layerOf = (c: Card) => c.frameId ?? (isBase(c) ? '-base' : '-free');
/** Placed cards by sibling layer, each back to front. */
export function layers(b: Board): Map<string, Card[]> {
  const out = new Map<string, Card[]>();
  for (const c of placedCards(b)) { const l = out.get(layerOf(c)); if (l) l.push(c); else out.set(layerOf(c), [c]); }
  for (const l of out.values()) l.sort((a, c) => (a.z ?? 0) - (c.z ?? 0));
  return out;
}
export const siblingsOf = (b: Board, c: Card): Card[] => layers(b).get(layerOf(c)) ?? [];
/** Back to front. Everything in a frame comes directly after it, so a popup covers the screen below as one piece. */
export function paintOrder(b: Board): { base: Card[]; rest: Card[] } {
  const by = layers(b), base = by.get('-base') ?? [], rest: Card[] = [];
  const inside = (f: Card) => { for (const c of by.get(f.id) ?? []) { rest.push(c); if (c.type === 'frame') inside(c); } };
  base.forEach(inside);
  for (const c of by.get('-free') ?? []) rest.push(c);
  return { base, rest };
}

/** The frame a dropped rectangle belongs in: the innermost one under its centre that is big enough to hold it. */
export function frameAt(b: Board, r: Rect, except: Set<string>, nesting = false): FrameCard | undefined {
  const { base, rest } = paintOrder(b), x = r.x + r.w / 2, y = r.y + r.h / 2, area = r.w * r.h;
  const hit = [...base, ...rest].filter((f): f is FrameCard => f.type === 'frame' && !except.has(f.id) && x >= f.x && x < f.x + f.w && y >= f.y && y < f.y + f.h);
  // A background larger than the screen still belongs to the screen, but a frame only goes inside a larger frame.
  return hit.findLast((f) => f.w * f.h > area) ?? (nesting ? undefined : hit.find((f) => !f.frameId));
}

export type Align = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';
export type Placed = Rect & { id: string };
export type Positions = Record<string, { x: number; y: number }>;

export function alignRects(items: Placed[], how: Align): Positions {
  const u = unionRect(items);
  if (!u) return {};
  return Object.fromEntries(items.map((r) => {
    const x = how === 'left' ? u.x : how === 'right' ? u.x + u.w - r.w : how === 'center' ? u.x + (u.w - r.w) / 2 : r.x;
    const y = how === 'top' ? u.y : how === 'bottom' ? u.y + u.h - r.h : how === 'middle' ? u.y + (u.h - r.h) / 2 : r.y;
    return [r.id, { x: Math.round(x), y: Math.round(y) }];
  }));
}

/** Equal gaps between cards. Without `gap`, the outermost cards stay put. */
export function distributeRects(items: Placed[], axis: 'horizontal' | 'vertical', gap?: number): Positions {
  const pos = axis === 'horizontal' ? 'x' : 'y', size = axis === 'horizontal' ? 'w' : 'h';
  const s = [...items].sort((a, b) => a[pos] - b[pos] || a[pos] + a[size] - b[pos] - b[size]);
  const out: Positions = Object.fromEntries(s.map((r) => [r.id, { x: r.x, y: r.y }]));
  if (s.length < 2 || (s.length < 3 && gap === undefined)) return out;
  const last = s[s.length - 1]!;
  const g = gap ?? (last[pos] + last[size] - s[0]![pos] - s.reduce((n, r) => n + r[size], 0)) / (s.length - 1);
  let cur = s[0]![pos];
  for (const r of s) { out[r.id]![pos] = Math.round(cur); cur += r[size] + g; }
  return out;
}

export function gridRects(items: Placed[], origin: { x: number; y: number }, columns: number, gap: number): Positions {
  const cols = Math.max(1, Math.min(columns, items.length));
  const widths = Array.from({ length: cols }, (_, c) => Math.max(0, ...items.filter((_, i) => i % cols === c).map((r) => r.w)));
  const out: Positions = {};
  let y = origin.y;
  for (let i = 0; i < items.length; i += cols) {
    const row = items.slice(i, i + cols);
    let x = origin.x;
    row.forEach((r, c) => { out[r.id] = { x: Math.round(x), y: Math.round(y) }; x += widths[c]! + gap; });
    y += Math.max(...row.map((r) => r.h)) + gap;
  }
  return out;
}

/** Layered layout that follows connector direction: sources first, everything they feed after. */
export function flowRects(items: Placed[], edges: [string, string][], origin: { x: number; y: number }, dir: 'right' | 'down', gap: number): Positions {
  const ids = new Set(items.map((i) => i.id));
  const es = edges.filter(([a, b]) => a !== b && ids.has(a) && ids.has(b));
  const rank = new Map(items.map((i) => [i.id, 0]));
  // Longest path, bounded by the item count so a cycle cannot loop forever.
  for (let i = 0; i < items.length; i++) {
    let moved = false;
    for (const [a, b] of es) {
      const r = rank.get(a)! + 1;
      if (r > rank.get(b)! && r < items.length) { rank.set(b, r); moved = true; }
    }
    if (!moved) break;
  }
  const main = dir === 'right' ? 'x' : 'y', cross = dir === 'right' ? 'y' : 'x';
  const ms = dir === 'right' ? 'w' : 'h', cs = dir === 'right' ? 'h' : 'w';
  const layers = [...new Set(rank.values())].sort((a, b) => a - b).map((r) => items.filter((i) => rank.get(i.id) === r).sort((a, b) => a[cross] - b[cross]));
  const span = (l: Placed[]) => l.reduce((n, r) => n + r[cs] + gap, -gap);
  const widest = Math.max(...layers.map(span));
  const out: Positions = {};
  let m = origin[main];
  for (const l of layers) {
    let c = origin[cross] + (widest - span(l)) / 2;
    for (const r of l) {
      out[r.id] = { x: 0, y: 0, [main]: Math.round(m), [cross]: Math.round(c) };
      c += r[cs] + gap;
    }
    m += Math.max(...l.map((r) => r[ms])) + gap * 2;
  }
  return out;
}

export function boardTree(ws: Workspace) {
  const node = (id: string): BoardTreeNode => {
    const b = ws.boards[id]!;
    const cards = Object.values(b.cards);
    return {
      id, title: b.title, slug: b.slug, parentBoardId: b.parentBoardId, cardCount: cards.length,
      valueBoxCount: cards.filter((c) => c.type === 'value').length, unsortedCount: cards.filter((c) => c.unsorted).length,
      children: Object.values(ws.boards).filter((x) => x.parentBoardId === id).map((x) => node(x.id)),
    };
  };
  return node(ws.manifest.rootBoardId);
}
export interface BoardTreeNode {
  id: string; title: string; slug: string; parentBoardId: string | null;
  cardCount: number; valueBoxCount: number; unsortedCount: number; children: BoardTreeNode[];
}
