import { readFile, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { homedir } from 'node:os';
import { McpServer } from '@modelcontextprotocol/server';
import {
  AlignSchema, alignRects, bindExpr, boardBounds, BoardIconSchema, boardTree, breadcrumbs, cardRect, ColorSchema, computeWorkspace, ConnectorStyleSchema, createBoard, descendants,
  diffWorkspace, distributeRects, editCard, flowRects, flowReport, FRAME_PRESETS, framesOf, gridRects, groupCards, IdSchema, indexNames, intoColumn, isPlaced, moveToBoard, paintOrder, placeCard, putCard, putConnector, removeCards, renameBoard, reorder, resolveText, settle, SideSchema,
  topZ, toTray, transact, uid, UiColorSchema, UiKindSchema, uiState, ungroupCards, unionRect, ValueFormatSchema,
  type Asset, type Board, type Card, type CardInput, type Connector, type Placed, type Positions, type Results, type Workspace,
} from '@gameboard/shared';
import { z } from 'zod';
import type { Backend } from './backend.ts';
import { guide, instructions, TOPICS } from './guide.ts';
import { MAX_IMAGE, readImage } from './image.ts';

const id = IdSchema;
const coord = z.number().finite().min(-1e6).max(1e6);
const size = z.number().min(20).max(8000);
const uiFields = {
  text: z.string().max(2000).optional().describe('Shown on the element; {{key}} shows a live value'), fontSize: z.number().min(4).max(400).optional(), radius: z.number().min(0).max(999).optional().describe('Corner radius; 999 is a pill'),
  align: AlignSchema.optional(), value: z.string().max(4000).optional().describe('bar only: current amount, a number or formula such as "player_hp"'), max: z.string().max(4000).optional().describe('bar only: full amount, default 1 (100%)'),
  disabledWhen: z.string().max(4000).optional().describe('button only: greyed out while this formula is true, such as "gold < upgrade_cost"'),
  back: z.boolean().optional().describe('In play mode a click goes back or closes the popup. For Close and Back buttons'),
};
const PRESETS = FRAME_PRESETS.map((p) => p.id) as [string, ...string[]];
const items = z.array(z.strictObject({ id: id.optional(), text: z.string(), done: z.boolean().optional() }));

class ToolError extends Error {}
const need = (ws: Workspace, boardId: string): Board => {
  const b = ws.boards[boardId];
  if (!b) throw new ToolError(`No board with id "${boardId}". Call list_boards for valid ids.`);
  return b;
};
const locate = (ws: Workspace, cardId: string): { board: Board; card: Card } => {
  for (const b of Object.values(ws.boards)) { const c = b.cards[cardId]; if (c) return { board: b, card: c }; }
  throw new ToolError(`No card with id "${cardId}". It may have been deleted; call get_board for current ids.`);
};
const locateLink = (ws: Workspace, linkId: string): { board: Board; link: Connector } => {
  for (const b of Object.values(ws.boards)) { const k = b.connectors[linkId]; if (k) return { board: b, link: k }; }
  throw new ToolError(`No connector with id "${linkId}".`);
};

/** Which fields only make sense on one kind of element. */
const checkUi = (kind: string, p: { value?: unknown; max?: unknown; disabledWhen?: unknown }): void => {
  if (kind !== 'bar' && (p.value !== undefined || p.max !== undefined)) throw new ToolError(`value and max belong to a bar, not a ${kind}.`);
  if (kind !== 'button' && p.disabledWhen !== undefined) throw new ToolError(`disabledWhen belongs to a button, not a ${kind}.`);
};
const bound = (p: Record<string, unknown>) => Object.fromEntries(['value', 'max', 'disabledWhen'].flatMap((k) => (typeof p[k] === 'string' ? [[k, bindExpr(p[k] as string)]] : [])));
const unlocked = (c: Card): void => { if (c.locked) throw new ToolError(`Card ${c.id} is locked. Leave it as it is, or unlock it with arrange_cards if the person asked for that.`); };
const frameOn = (b: Board, frameId: string) => { const f = b.cards[frameId]; if (f?.type !== 'frame' || !isPlaced(b, f)) throw new ToolError(`"${frameId}" is not a frame on this board's canvas.`); return f; };

const round = (r: { x: number; y: number; w: number; h: number } | null) => r && { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };

function compactCard(ws: Workspace, b: Board, c: Card, results: Results, be: Backend) {
  const { x, y, w, h } = round(cardRect(b, c))!;
  const base = { id: c.id, type: c.type, ...(c.unsorted ? { unsorted: true, w } : { x, y, w, h }), ...(c.columnId ? { columnId: c.columnId, order: c.order } : {}), ...(c.color ? { color: c.color } : {}),
    ...(c.frameId && b.cards[c.frameId] ? { frameId: c.frameId, inFrame: { x: x - b.cards[c.frameId]!.x, y: y - b.cards[c.frameId]!.y } } : {}), ...(c.groupId ? { groupId: c.groupId } : {}), ...(c.locked ? { locked: true } : {}) };
  switch (c.type) {
    case 'note': return { ...base, text: c.text };
    case 'image': { const a = ws.manifest.assets[c.assetId]; return { ...base, caption: c.caption, frameless: c.frameless, imagePath: a ? be.assetPath(a) : null, imageName: a?.name }; }
    case 'board': { const s = ws.boards[c.boardId]; return { ...base, boardId: c.boardId, title: s?.title, slug: s?.slug, cardCount: Object.keys(s?.cards ?? {}).length }; }
    case 'column': return { ...base, title: c.title, collapsed: c.collapsed };
    case 'checklist': return { ...base, title: c.title, items: c.items };
    case 'frame': return { ...base, title: c.title, ...(c.safeArea ? { safeArea: true } : {}) };
    case 'ui': {
      const names = indexNames(ws), { kind, text, fontSize, radius, align, value, max, disabledWhen, back } = c, shows = resolveText(results, b.id, text, names);
      return { ...base, kind, ...Object.fromEntries(Object.entries({ text: text || undefined, fontSize, radius, align, value, max, disabledWhen, back }).filter(([, v]) => v !== undefined)), ...(shows !== text ? { shows } : {}), ...uiState(ws, results, b.id, c, names) };
    }
    case 'value': {
      const r = results.get(c.id)!;
      return { ...base, label: c.label, key: c.key, expr: c.expr, value: r.value, display: r.display, ...(c.format ? { format: c.format } : {}), ...(r.error ? { error: r.error } : {}) };
    }
  }
}
const end = (e: Connector['from']) => ('cardId' in e ? (e.side ? { cardId: e.cardId, side: e.side } : e.cardId) : e);
const compactLink = (k: Connector) => ({
  id: k.id, from: end(k.from), to: end(k.to), ...(k.style !== 'straight' ? { style: k.style } : {}), ...(k.label ? { label: k.label } : {}), ...(k.color ? { color: k.color } : {}),
  ...(k.dashed ? { dashed: true } : {}), ...(k.arrowEnd ? { arrowEnd: true } : {}), ...(k.arrowStart ? { arrowStart: true } : {}), ...(k.auto ? { auto: true } : {}), ...(k.opens ? { opens: k.opens } : {}),
});
const valueReport = (ws: Workspace, ids: string[]) => {
  const results = computeWorkspace(ws);
  return ids.flatMap((i) => { const r = results.get(i); return r ? [{ id: i, value: r.value, display: r.display, ...(r.error ? { error: r.error } : {}) }] : []; });
};

const ordered = (b: Board): Card[] => { const { base, rest } = paintOrder(b), seen = new Set([...base, ...rest]); return [...seen, ...Object.values(b.cards).filter((c) => !seen.has(c))]; };

export function buildServer(be: Backend): McpServer {
  const intro = instructions();
  const server = new McpServer({ name: 'gameboard', version: '1.0.0' }, { capabilities: { tools: {}, resources: {}, prompts: {} }, ...(intro ? { instructions: intro } : {}) });

  const tool = <S extends z.ZodType>(name: string, description: string, inputSchema: S, kind: 'read' | 'write' | 'destroy', run: (a: z.output<S>) => Promise<Record<string, unknown>>) => {
    server.registerTool(name, {
      description, inputSchema: inputSchema as never,
      annotations: { readOnlyHint: kind === 'read', destructiveHint: kind === 'destroy', openWorldHint: false },
    }, (async (args: z.output<S>) => {
      try {
        const { base64, ...out } = await run(args) as { base64?: string } & Record<string, unknown>;
        return { content: [{ type: 'text', text: JSON.stringify(out) }, ...(base64 ? [{ type: 'image', data: base64, mimeType: 'image/png' }] : [])], structuredContent: out };
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: e instanceof z.ZodError ? z.prettifyError(e) : (e as Error).message }] };
      }
    }) as never);
  };
  /** Read, change, then send only the difference, all under one history entry. */
  const change = async <T>(label: string, fn: (d: Workspace) => T): Promise<{ out: T; ws: Workspace }> => {
    const before = await be.snapshot();
    let out!: T;
    const after = transact(before, (d) => { out = fn(d); });
    const ops = diffWorkspace(before, after);
    if (ops.length) await be.commit(ops, label);
    return { out, ws: after };
  };
  const plural = (n: number, w = 'card') => `${n} ${w}${n === 1 ? '' : 's'}`;

  // ------------------------------------------------------------- guide: one source, skills/gameboard/
  const Topic = z.strictObject({ topic: z.enum(TOPICS).optional().describe('Default overview. formulas and ui_mockups go deeper; layout is the spacing rules alone') });
  // Plain Markdown only: structured output would send the same long text twice.
  server.registerTool('get_gameboard_guide', {
    description: "Read GameBoard's concise usage guide, card schemas, formula syntax, and layout best practices. Call this once before making your first edit on a board.",
    inputSchema: Topic, annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
  }, async ({ topic }) => ({ content: [{ type: 'text', text: guide(topic) }] }));
  for (const [slug, topic, title, description] of [
    ['overview', 'overview', 'GameBoard guide', 'Workflow, card types, layout rules and safety'],
    ['formulas', 'formulas', 'GameBoard formulas', 'Value Box formulas, INPUTS, what-if simulations and errors'],
    ['ui-mockups', 'ui_mockups', 'GameBoard UI mockups', 'Screen frames, ui elements, layers and play mode'],
  ] as const) {
    server.registerResource(`skill-${slug}`, `gameboard://skill/${slug}`, { title, description, mimeType: 'text/markdown' }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: guide(topic) }] }));
  }
  server.registerPrompt('gameboard_guide', { title: 'GameBoard guide', description: `Load the GameBoard usage guide. Optional topic: ${TOPICS.join(', ')}`, argsSchema: Topic },
    async ({ topic }) => ({ messages: [{ role: 'user', content: { type: 'text', text: `Follow this guide when you work on GameBoard boards.\n\n${guide(topic)}` } }] }));

  // ------------------------------------------------------------- boards
  tool('list_boards', 'Full board hierarchy with ids, slugs (used in cross-board formulas) and card counts.', z.strictObject({}), 'read', async () => {
    const ws = await be.snapshot();
    return { name: ws.manifest.name, root: boardTree(ws) };
  });

  tool('get_board', 'Everything on one board: cards from back to front, with positions and content, computed Value Box results, connectors and bounds. Heights are estimates; screenshot_board returns exact ones.',
    z.strictObject({ boardId: id.optional().describe('Defaults to the home board') }), 'read', async (a) => {
      const ws = await be.snapshot();
      const b = need(ws, a.boardId ?? ws.manifest.rootBoardId), results = computeWorkspace(ws);
      return {
        id: b.id, title: b.title, slug: b.slug, path: breadcrumbs(ws, b.id).map((x) => x.title), parentBoardId: b.parentBoardId, color: b.color, icon: b.icon, bounds: round(boardBounds(b)),
        cards: ordered(b).map((c) => compactCard(ws, b, c, results, be)), connectors: Object.values(b.connectors).map(compactLink),
      };
    });

  tool('create_board', 'Create a sub-board and its tile on the parent. Omit x and y to put the tile in the Unsorted tray.',
    z.strictObject({ title: z.string().min(1).max(300), parentBoardId: id.optional(), x: coord.optional(), y: coord.optional(), color: ColorSchema.optional(), icon: BoardIconSchema.optional() }), 'write', async (a) => {
      const { out } = await change(`Created board “${a.title}”`, (d) => {
        const parent = need(d, a.parentBoardId ?? d.manifest.rootBoardId);
        const { board, tile } = createBoard(d, parent.id, a.title, { board: { ...(a.color ? { color: a.color } : {}), ...(a.icon ? { icon: a.icon } : {}) }, tile: position(a) });
        return { boardId: board.id, slug: board.slug, cardId: tile.id, parentBoardId: parent.id };
      });
      return out;
    });

  tool('rename_board', 'Rename a board. Its slug follows, and formulas that use the old slug are updated.', z.strictObject({ boardId: id, title: z.string().min(1).max(300) }), 'write', async (a) => {
    const { out } = await change(`Renamed board to “${a.title}”`, (d) => { need(d, a.boardId); renameBoard(d, a.boardId, a.title); return { boardId: a.boardId, title: a.title, slug: d.boards[a.boardId]!.slug }; });
    return out;
  });

  tool('move_board', 'Move a board, with everything inside it, under another board. Its tile lands at x, y or in the Unsorted tray.',
    z.strictObject({ boardId: id, newParentBoardId: id, x: coord.optional(), y: coord.optional() }), 'write', async (a) => {
      const { out } = await change('Moved board', (d) => {
        const b = need(d, a.boardId), target = need(d, a.newParentBoardId);
        if (!b.parentBoardId) throw new ToolError('The home board cannot be moved.');
        if (descendants(d, b.id).includes(target.id)) throw new ToolError('A board cannot be moved inside itself.');
        const tile = Object.values(d.boards[b.parentBoardId]!.cards).find((c) => c.type === 'board' && c.boardId === b.id);
        if (!tile) throw new ToolError('This board has no tile to move.');
        if (b.parentBoardId !== target.id) moveToBoard(d, b.parentBoardId, target.id, [tile.id], 'unsorted');
        const p = position(a);
        if (p.x !== undefined) placeCard(d.boards[target.id]!, tile.id, p.x, p.y!);
        return { boardId: b.id, parentBoardId: target.id, cardId: tile.id };
      });
      return out;
    });

  tool('delete_board', 'Delete a board and every board inside it. Files move to workspace/trash, and revert_snapshot can bring them back.', z.strictObject({ boardId: id }), 'destroy', async (a) => {
    const { out } = await change('Deleted board', (d) => {
      const b = need(d, a.boardId);
      if (!b.parentBoardId) throw new ToolError('The home board cannot be deleted.');
      const gone = descendants(d, b.id);
      removeCards(d, b.parentBoardId, Object.values(d.boards[b.parentBoardId]!.cards).filter((c) => c.type === 'board' && c.boardId === b.id).map((c) => c.id));
      for (const g of gone) delete d.boards[g];
      return { deletedBoardIds: gone };
    });
    return out;
  });

  // ------------------------------------------------------------- cards
  const place = {
    id: id.optional().describe('Optional id of your own, so other cards in this batch can name it (for example as columnId)'),
    x: coord.optional(), y: coord.optional(), w: size.optional(), h: z.number().min(0).max(8000).optional().describe('Minimum height; leave out to fit content'),
    columnId: id.optional().describe('Append inside this column instead of placing freely'), color: ColorSchema.optional(),
    frameId: id.optional().describe('Put it in this frame; x and y are then from the top-left corner of the frame'), groupId: id.optional().describe('Cards given the same groupId form a group'), locked: z.boolean().optional(),
  };
  const NewCard = z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('note'), text: z.string().describe('Markdown: #, **bold**, *italic*, - lists, --- divider, {{key}} for live values'), ...place }),
    z.strictObject({ type: z.literal('value'), label: z.string().min(1), key: z.string().optional().describe('Defaults to a slug of the label'), expr: z.string().default('').describe('"50", "20%" or "=a * b"'), format: ValueFormatSchema.optional(), ...place }),
    z.strictObject({ type: z.literal('checklist'), title: z.string().default('To-do'), items: items.default([]), ...place }),
    z.strictObject({ type: z.literal('column'), title: z.string().default('Column'), collapsed: z.boolean().optional(), ...place }),
    z.strictObject({ type: z.literal('board'), title: z.string().min(1), icon: BoardIconSchema.optional(), ...place }),
    z.strictObject({ type: z.literal('frame'), title: z.string().default('Screen'), preset: z.enum(PRESETS).optional().describe(FRAME_PRESETS.map((p) => `${p.id} ${p.w}x${p.h}`).join(', ') + '. Or give w and h'), safeArea: z.boolean().optional().describe('Show a 5% safe-area guide'), ...place }),
    z.strictObject({ type: z.literal('ui'), kind: UiKindSchema, ...uiFields, ...place, w: z.number().min(1).max(8000).optional(), h: z.number().min(1).max(8000).optional().describe('Exact height'), color: UiColorSchema.optional() }),
  ]);
  tool('add_cards', 'Add notes, Value Boxes, checklists, columns, sub-boards, screen frames or ui elements in one batch. Later ones are drawn in front. Without x and y a card goes to the Unsorted tray. Use add_image for pictures.',
    z.strictObject({ boardId: id, cards: z.array(NewCard).min(1).max(200) }), 'write', async (a) => {
      const { out, ws } = await change(`Added ${plural(a.cards.length)}`, (d) => {
        need(d, a.boardId);
        const made: { id: string; type: string; key?: string; boardId?: string }[] = [];
        // Frames, then columns first, so cards in the same batch can go straight into them. Stacking still follows the order given.
        const z0 = topZ(d.boards[a.boardId]!), rank = (c: { type: string }) => (c.type === 'frame' ? 0 : c.type === 'column' ? 1 : 2);
        const joins: string[] = [];
        for (const { c, z } of a.cards.map((c, i) => ({ c, z: z0 + i })).sort((p, q) => rank(p.c) - rank(q.c))) {
          const b = d.boards[a.boardId]!;
          if (c.id && Object.values(d.boards).some((x) => x.cards[c.id!])) throw new ToolError(`The id "${c.id}" is already in use.`);
          const col = c.columnId ? b.cards[c.columnId] : undefined;
          if (c.columnId && (col?.type !== 'column' || c.type === 'column' || c.type === 'frame')) throw new ToolError(`columnId "${c.columnId}" is not a column on this board, or you tried to put a column or frame in a column.`);
          if (c.columnId && c.frameId) throw new ToolError('Give columnId or frameId, not both.');
          const frame = c.frameId ? frameOn(b, c.frameId) : undefined;
          if (frame && c.x === undefined) throw new ToolError('Cards in a frame need x and y, measured from its top-left corner.');
          const { title, icon, preset, ...rest } = c as typeof c & { title?: string; icon?: Board['icon']; preset?: string };
          const at = c.columnId ? { x: 0, y: 0 } : position(c), pos = { ...(frame ? { x: at.x! + frame.x, y: at.y! + frame.y } : at), z };
          if (c.type === 'ui') { checkUi(c.kind, c); Object.assign(rest, bound(c)); }
          if (c.type === 'frame') { const s = FRAME_PRESETS.find((p) => p.id === preset); if (s) Object.assign(rest, { w: c.w ?? s.w, h: c.h ?? s.h }); if (rest.h !== undefined && rest.h < 20) throw new ToolError('A frame needs a height of at least 20.'); }
          if (c.type === 'board') {
            const { type: _t, color, ...tile } = rest;
            const r = createBoard(d, a.boardId, title!, { board: { ...(color ? { color: color as Board['color'] } : {}), ...(icon ? { icon } : {}) }, tile: { ...tile, ...pos } as never });
            if (!c.frameId) joins.push(r.tile.id);
            made.push({ id: r.tile.id, type: 'board', boardId: r.board.id });
            continue;
          }
          const extra = c.type === 'checklist' ? { items: c.items.map((i) => ({ id: i.id ?? uid('i'), text: i.text, done: i.done ?? false })) } : {};
          const card = putCard(d, a.boardId, { ...rest, ...(title !== undefined ? { title } : {}), ...extra, ...pos } as CardInput);
          if (!c.frameId && !c.columnId) joins.push(card.id);
          made.push({ id: card.id, type: card.type, ...(card.type === 'value' ? { key: card.key } : {}) });
        }
        settle(d.boards[a.boardId]!, joins);
        return made;
      });
      const values = valueReport(ws, out.map((m) => m.id)), b = ws.boards[a.boardId]!, results = computeWorkspace(ws);
      const errorOf = (cid: string) => { const c = b.cards[cid]; const e = c?.type === 'ui' && uiState(ws, results, b.id, c).error; return e ? { error: e } : {}; };
      return { created: out.map((m) => ({ ...m, ...(b.cards[m.id]?.frameId ? { frameId: b.cards[m.id]!.frameId } : {}), ...values.find((v) => v.id === m.id), ...errorOf(m.id) })) };
    });

  tool('update_cards', 'Edit existing cards. Send only the fields to change. Changing a label or key also updates formulas that use it. For board tiles, title, color and icon change the board.',
    z.strictObject({ cards: z.array(z.strictObject({
      id, title: z.string().optional(), label: z.string().optional(), key: z.string().optional(), expr: z.string().optional(), format: ValueFormatSchema.nullable().optional(),
      caption: z.string().optional(), frameless: z.boolean().optional(), collapsed: z.boolean().optional(), items: items.optional(), color: UiColorSchema.nullable().optional(), icon: BoardIconSchema.optional(), w: z.number().min(1).max(8000).optional(),
      ...uiFields, text: z.string().optional().describe('Notes and ui elements'), safeArea: z.boolean().optional(), h: z.number().min(0).max(8000).optional(),
    })).min(1).max(200) }), 'write', async (a) => {
      const allowed: Record<Card['type'], string[]> = {
        note: ['text'], image: ['caption', 'frameless'], board: ['title', 'icon'], column: ['title', 'collapsed'], checklist: ['title', 'items'], value: ['label', 'key', 'expr', 'format'],
        frame: ['title', 'safeArea'], ui: ['text', 'fontSize', 'radius', 'align', 'value', 'max', 'disabledWhen', 'back'],
      };
      const { ws } = await change(`Edited ${plural(a.cards.length)}`, (d) => {
        for (const { id: cid, ...p } of a.cards) {
          const { board, card } = locate(d, cid);
          const bad = Object.keys(p).filter((k) => !['w', 'h', 'color', ...allowed[card.type]].includes(k));
          if (bad.length) throw new ToolError(`Card ${cid} is a ${card.type}, which has no ${bad.join(', ')}. It accepts: ${[...allowed[card.type], 'color', 'w', 'h'].join(', ')}.`);
          unlocked(card);
          if (card.type !== 'ui' && p.color === 'black') throw new ToolError('Only ui elements can be black.');
          if (card.type !== 'ui' && p.w !== undefined && p.w < 20) throw new ToolError('Cards need a width of at least 20.');
          if ((card.type === 'frame' && p.h !== undefined && p.h < 20) || (card.type === 'ui' && p.h === 0)) throw new ToolError('This card needs an exact height above 0.');
          if (card.type === 'ui') checkUi(card.kind, p);
          const patch: Record<string, unknown> = { ...p, ...(card.type === 'ui' ? bound(p) : {}) };
          if (p.items) patch.items = p.items.map((i) => ({ id: i.id ?? uid('i'), text: i.text, done: i.done ?? false }));
          if (card.type === 'image' && p.w && !p.h) patch.h = Math.round((p.w * card.h) / card.w);
          if (card.type === 'board') {
            const s = d.boards[card.boardId]!;
            if (p.title) renameBoard(d, s.id, p.title);
            if (p.color) s.color = p.color as typeof s.color;
            if (p.icon) s.icon = p.icon;
            for (const k of ['title', 'color', 'icon']) delete patch[k];
          }
          editCard(d, board.id, cid, patch as Partial<Card>);
        }
      });
      return { updated: a.cards.map((c) => c.id), values: valueReport(ws, a.cards.map((c) => c.id)) };
    });

  tool('move_cards', 'Move cards: to x and y, into a frame (frameId with x and y from its top-left corner), into a column (columnId, optional index), to another board (toBoardId, lands in its Unsorted tray unless x and y are given), or back to the tray (unsorted).',
    z.strictObject({ moves: z.array(z.strictObject({ id, x: coord.optional(), y: coord.optional(), columnId: id.optional(), index: z.number().int().min(0).optional(), frameId: id.optional(), toBoardId: id.optional(), unsorted: z.boolean().optional() })).min(1).max(500) }), 'write', async (a) => {
      await change(`Moved ${plural(a.moves.length)}`, (d) => {
        for (const m of a.moves) {
          let { board } = locate(d, m.id);
          unlocked(board.cards[m.id]!);
          if (m.toBoardId && m.toBoardId !== board.id) {
            const to = need(d, m.toBoardId);
            if (moveToBoard(d, board.id, to.id, [m.id], 'unsorted').length) throw new ToolError(`Board tile ${m.id} cannot be moved inside itself.`);
            board = d.boards[to.id]!;
          }
          if (m.columnId) {
            if (board.cards[m.columnId]?.type !== 'column') throw new ToolError(`"${m.columnId}" is not a column on the same board.`);
            if (['column', 'frame'].includes(board.cards[m.id]!.type)) throw new ToolError('Columns and frames cannot go inside columns.');
            intoColumn(d, board.id, [m.id], m.columnId, m.index);
          } else if (m.unsorted) {
            toTray(board, m.id);
          } else {
            const p = position(m);
            if (m.frameId) {
              const f = frameOn(board, m.frameId), c = board.cards[m.id]!;
              if (f.id === c.id || framesOf(board, f).some((x) => x.id === c.id)) throw new ToolError('A frame cannot go inside itself.');
              if (p.x === undefined) throw new ToolError('Moving into a frame needs x and y, measured from its top-left corner.');
              placeCard(board, m.id, f.x + p.x, f.y + p.y!);
              if (c.frameId !== f.id) { c.frameId = f.id; c.z = topZ(board); }
            } else if (p.x !== undefined) { placeCard(board, m.id, p.x, p.y!); settle(board, [m.id]); }
            else if (!m.toBoardId) throw new ToolError(`Move for ${m.id} needs x and y, columnId, toBoardId or unsorted.`);
          }
        }
      });
      return { moved: a.moves.map((m) => m.id) };
    });

  tool('delete_cards', 'Delete cards and their connectors. Deleting a column or frame deletes the cards in it, and deleting a board tile deletes that board. revert_snapshot undoes it.',
    z.strictObject({ cardIds: z.array(id).min(1).max(500) }), 'destroy', async (a) => {
      const { out } = await change(`Deleted ${plural(a.cardIds.length)}`, (d) => {
        const count = () => Object.values(d.boards).reduce((n, b) => n + Object.keys(b.cards).length, 0);
        const before = count();
        const homes = a.cardIds.map((c) => { const l = locate(d, c); unlocked(l.card); return [l.board.id, c] as const; });
        for (const [b, c] of homes) if (d.boards[b]?.cards[c]) removeCards(d, b, [c]);
        return before - count();
      });
      return { deleted: a.cardIds, cardsRemoved: out };
    });

  tool('add_image', 'Add a picture from a local file path or an http(s) URL. It is copied into workspace/assets and keeps its proportions.',
    z.strictObject({ boardId: id, source: z.string().min(1).describe('Absolute path on this computer (~ allowed), or URL'), caption: z.string().default(''), frameless: z.boolean().optional().describe('Show without a white frame. Default: on for PNG, WebP and SVG'),
      x: coord.optional(), y: coord.optional(), w: size.optional(), h: size.optional(), columnId: id.optional(), frameId: id.optional().describe('Put it in this frame; x and y are then from its top-left corner'), locked: z.boolean().optional() }), 'write', async (a) => {
      need(await be.snapshot(), a.boardId);
      const bytes = await loadBytes(a.source);
      const img = readImage(bytes);
      const asset: Asset = { id: uid('a'), ext: img.ext, name: basename(a.source.replace(/[?#].*$/, '')).slice(0, 300) || 'image', w: img.w, h: img.h };
      const w = Math.max(20, Math.round(a.w ?? (a.h ? (a.h * img.w) / img.h : Math.min(img.w, 220, (260 * img.w) / img.h))));
      const h = Math.round(a.h ?? (w * img.h) / img.w);
      await be.saveAsset(asset, bytes);
      const { out } = await change(`Added image ${a.caption ? `“${a.caption.slice(0, 60)}”` : asset.name}`, (d) => {
        const b = need(d, a.boardId);
        if (a.columnId && b.cards[a.columnId]?.type !== 'column') throw new ToolError(`"${a.columnId}" is not a column on this board.`);
        const f = a.frameId ? frameOn(b, a.frameId) : undefined, at = position(a);
        if (f && (at.x === undefined || a.columnId)) throw new ToolError('An image in a frame needs x and y, measured from its top-left corner, and no columnId.');
        d.manifest.assets[asset.id] = asset;
        const made = putCard(d, a.boardId, { type: 'image', assetId: asset.id, caption: a.caption, frameless: a.frameless ?? ['png', 'webp', 'svg'].includes(asset.ext), w, h, ...(a.locked ? { locked: true } : {}), ...(a.columnId ? { columnId: a.columnId } : f ? { frameId: f.id, x: f.x + at.x!, y: f.y + at.y! } : at) }).id;
        if (!f && !a.columnId) settle(b, [made]);
        return made;
      });
      return { cardId: out, assetId: asset.id, imagePath: be.assetPath(asset), naturalWidth: img.w, naturalHeight: img.h, w, h };
    });

  // ------------------------------------------------------------- connectors
  const look = {
    style: ConnectorStyleSchema.optional(), dashed: z.boolean().optional(), color: ColorSchema.optional(), arrowStart: z.boolean().optional(), arrowEnd: z.boolean().optional(), label: z.string().max(400).optional(),
    opens: z.enum(['screen', 'popup']).optional().describe('Links to a frame, in play mode: replace the screen, or open centred over it. Decided by size when left out'),
    fromSide: SideSchema.optional().describe('Pin to a side; leave out to route automatically'), toSide: SideSchema.optional(),
  };
  const styleOf = (k: { fromSide?: unknown; toSide?: unknown; from?: unknown; to?: unknown; id?: unknown } & Record<string, unknown>) =>
    Object.fromEntries(Object.entries(k).filter(([n, v]) => v !== undefined && !['from', 'to', 'fromSide', 'toSide', 'id'].includes(n))) as Partial<Connector>;
  tool('add_connectors', 'Link cards on the same board. A link between two Value Boxes feeds INPUTS in the target formula.',
    z.strictObject({ connectors: z.array(z.strictObject({ from: id.describe('Card id'), to: id.describe('Card id'), ...look })).min(1).max(300) }), 'write', async (a) => {
      const { out, ws } = await change(`Added ${plural(a.connectors.length, 'link')}`, (d) => a.connectors.map((k) => {
        const f = locate(d, k.from), t = locate(d, k.to);
        if (f.board.id !== t.board.id) throw new ToolError(`Cards ${k.from} and ${k.to} are on different boards. Use board_slug.key in a formula to connect values across boards.`);
        const made = putConnector(d, f.board.id, { from: { cardId: k.from, ...(k.fromSide ? { side: k.fromSide } : {}) }, to: { cardId: k.to, ...(k.toSide ? { side: k.toSide } : {}) }, ...styleOf(k) });
        if (!made) throw new ToolError('A card cannot be linked to itself.');
        return made.id;
      }));
      return { connectorIds: out, values: valueReport(ws, a.connectors.map((k) => k.to)) };
    });

  tool('update_connector', 'Change the look, label or ends of a connector.', z.strictObject({ id, from: id.optional(), to: id.optional(), ...look }), 'write', async (a) => {
    const { out } = await change('Edited link', (d) => {
      const { board, link } = locateLink(d, a.id);
      for (const [k, side] of [['from', a.fromSide], ['to', a.toSide]] as const) {
        const card = a[k];
        if (card && !board.cards[card]) throw new ToolError(`Card ${card} is not on the same board.`);
        const cur = link[k];
        if (card) link[k] = { cardId: card, ...(side ? { side } : {}) };
        else if (side && 'cardId' in cur) link[k] = { ...cur, side };
      }
      if ('cardId' in link.from && 'cardId' in link.to && link.from.cardId === link.to.cardId) throw new ToolError('A card cannot be linked to itself.');
      Object.assign(link, styleOf(a));
      if (a.from || a.to) delete link.auto;
      if (a.label === '') delete link.label;
      return compactLink(link);
    });
    return { connector: out };
  });

  tool('delete_connectors', 'Remove connectors.', z.strictObject({ connectorIds: z.array(id).min(1).max(500) }), 'destroy', async (a) => {
    await change(`Deleted ${plural(a.connectorIds.length, 'link')}`, (d) => { for (const k of a.connectorIds) { const { board } = locateLink(d, k); delete board.connectors[k]; } });
    return { deleted: a.connectorIds };
  });

  // ------------------------------------------------------------- layout
  tool('arrange_cards', 'Restack, group or lock cards. front, forward, backward and back move cards among their siblings: the other cards in the same frame, or on the open board. group makes cards select and move together. lock keeps people and agents from moving or editing them.',
    z.strictObject({ boardId: id, cardIds: z.array(id).min(1).max(500), action: z.enum(['front', 'forward', 'backward', 'back', 'group', 'ungroup', 'lock', 'unlock']) }), 'write', async (a) => {
      const { out } = await change(`Arranged cards (${a.action})`, (d) => {
        const b = need(d, a.boardId);
        for (const i of a.cardIds) { const c = b.cards[i]; if (!c) throw new ToolError(`Card ${i} is not on this board.`); if (!isPlaced(b, c)) throw new ToolError(`Card ${i} is in a column or the Unsorted tray, so it cannot be arranged.`); }
        if (a.action === 'lock' || a.action === 'unlock') { for (const i of a.cardIds) { if (a.action === 'lock') b.cards[i]!.locked = true; else delete b.cards[i]!.locked; } return {}; }
        if (a.action === 'ungroup') { ungroupCards(b, a.cardIds); return {}; }
        if (a.action === 'group') { const groupId = groupCards(b, a.cardIds); if (!groupId) throw new ToolError('A group needs at least two cards, not counting cards inside a frame that is listed too.'); return { groupId }; }
        reorder(b, a.cardIds, a.action);
        return {};
      });
      return { arranged: a.cardIds, ...out };
    });

  tool('align_and_layout', `Tidy cards without pixel maths. Actions: align (needs align), distribute (needs axis), row, column, grid, flow (layers cards along their connectors).
Unsorted cards are placed on the canvas; with no x and y they go below existing content.`,
    z.strictObject({
      boardId: id, action: z.enum(['align', 'distribute', 'row', 'column', 'grid', 'flow']), cardIds: z.array(id).max(500).optional().describe('Defaults to every free card on the board that is not in a frame or locked. In row, column and grid the order given is kept'),
      align: z.enum(['left', 'center', 'right', 'top', 'middle', 'bottom']).optional(), axis: z.enum(['horizontal', 'vertical']).optional(), gap: z.number().min(0).max(2000).optional().describe('Default 40; distribute keeps the outer cards fixed unless a gap is given'),
      columns: z.number().int().min(1).max(50).optional(), direction: z.enum(['right', 'down']).optional(), x: coord.optional(), y: coord.optional(),
    }), 'write', async (a) => {
      const { out } = await change(`Laid out cards (${a.action})`, (d) => {
        const b = need(d, a.boardId);
        const ids = a.cardIds ?? Object.values(b.cards).filter((c) => !c.unsorted && !c.columnId && !c.frameId && !c.locked).map((c) => c.id);
        const cards = ids.map((i) => { const c = b.cards[i]; if (!c) throw new ToolError(`Card ${i} is not on this board.`); if (c.columnId) throw new ToolError(`Card ${i} is inside a column, which arranges it already.`); unlocked(c); return c; });
        if (!cards.length) return {};
        const rects: Placed[] = cards.map((c) => ({ id: c.id, ...cardRect(b, c) }));
        const settled = rects.filter((r) => !b.cards[r.id]!.unsorted);
        const gap = a.gap ?? 40, content = boardBounds(b);
        const u = unionRect(settled);
        const start = position(a);
        const origin = start.x !== undefined ? { x: start.x, y: start.y! } : u ? { x: u.x, y: u.y } : content ? { x: content.x, y: content.y + content.h + 80 } : { x: 0, y: 0 };
        let pos: Positions;
        if (a.action === 'align' || a.action === 'distribute') {
          if (settled.length !== rects.length) throw new ToolError('Some of these cards are still Unsorted. Use row, column, grid or flow to place them first.');
          if (a.action === 'align') { if (!a.align) throw new ToolError('align needs "align": left, center, right, top, middle or bottom.'); pos = alignRects(rects, a.align); }
          else { if (!a.axis) throw new ToolError('distribute needs "axis": horizontal or vertical.'); pos = distributeRects(rects, a.axis, a.gap); }
        } else if (a.action === 'flow') pos = flowRects(rects, Object.values(b.connectors).flatMap((k): [string, string][] => ('cardId' in k.from && 'cardId' in k.to ? [[k.from.cardId, k.to.cardId]] : [])), origin, a.direction ?? 'right', gap);
        else pos = gridRects(rects, origin, a.action === 'row' ? rects.length : a.action === 'column' ? 1 : a.columns ?? Math.ceil(Math.sqrt(rects.length)), gap);
        for (const [i, p] of Object.entries(pos)) placeCard(b, i, p.x, p.y);
        settle(b, Object.keys(pos));
        return pos;
      });
      return { positions: out };
    });

  // ------------------------------------------------------------- formulas
  tool('evaluate_formulas', 'All Value Boxes with expressions, what they depend on, and computed values. Pass overrides to test balance changes without saving anything.',
    z.strictObject({ boardId: id.optional().describe('Limit the report to one board'), overrides: z.record(z.string(), z.union([z.number(), z.string()])).optional().describe('What-if values by key, board_slug.key or card id, for example {"base_damage": 80, "upgrades.rate_bonus": "35%"}') }), 'read', async (a) => {
      const ws = await be.snapshot();
      if (a.boardId) need(ws, a.boardId);
      const o = a.overrides ?? {}, base = computeWorkspace(ws), now = a.overrides ? computeWorkspace(ws, o) : base;
      const cards = Object.values(ws.boards).flatMap((b) => Object.values(b.cards).flatMap((c) => (c.type === 'value' ? [{ b, c }] : [])));
      const name = new Map(cards.map(({ b, c }) => [c.id, `${b.slug}.${c.key}`]));
      const known = new Set(cards.flatMap(({ b, c }) => [c.id, c.key, `${b.slug}.${c.key}`]));
      const unknown = Object.keys(o).filter((k) => !known.has(k));
      return {
        values: cards.filter(({ b }) => !a.boardId || b.id === a.boardId).map(({ b, c }) => {
          const r = now.get(c.id)!, was = base.get(c.id)!;
          return { id: c.id, name: name.get(c.id), boardId: b.id, label: c.label, expr: c.expr, value: r.value, display: r.display, dependsOn: r.upstream.map((x) => name.get(x)), ...(r.error ? { error: r.error } : {}), ...(was.value !== r.value ? { savedValue: was.value } : {}) };
        }),
        ...(unknown.length ? { unknownOverrides: unknown } : {}), simulated: !!a.overrides,
      };
    });

  // ------------------------------------------------------------- sight and history
  tool('screenshot_board', 'Render a board, or one screen frame on it, to a PNG file and return its path plus the pixel position of every card. Open the file to look at it.',
    z.strictObject({ boardId: id.optional(), frameId: id.optional().describe('Show only this frame, edge to edge'), theme: z.enum(['light', 'dark']).optional(), maxSize: z.number().min(300).max(4000).optional().describe('Longest side before scale, default 1600'), scale: z.number().min(0.5).max(3).optional().describe('Pixel density, default 2'), inlineBase64: z.boolean().default(false).describe('Also return the image itself. Costs many tokens') }), 'read', async (a) => {
      const ws = await be.snapshot();
      const b = need(ws, a.boardId ?? ws.manifest.rootBoardId);
      if (a.frameId) frameOn(b, a.frameId);
      const { base64, ...shot } = await be.screenshot({ ...a, boardId: b.id });
      const unsorted = Object.values(b.cards).filter((c) => c.unsorted).length;
      return { ...shot, ...(unsorted && !a.frameId ? { note: `${plural(unsorted)} in the Unsorted tray ${unsorted === 1 ? 'is' : 'are'} not shown.` } : {}), ...(base64 ? { base64 } : {}) };
    });

  tool('check_flow', 'Check how the screens on a board link together in play mode: what each element opens, screens nothing leads to, dead ends, screens with no way back to the start, and buttons without a link.',
    z.strictObject({ boardId: id.optional(), startFrameId: id.optional().describe('Screen the player sees first. Default: one that leads somewhere and that nothing leads to') }), 'read', async (a) => {
      const ws = await be.snapshot(), b = need(ws, a.boardId ?? ws.manifest.rootBoardId);
      if (a.startFrameId) frameOn(b, a.startFrameId);
      return { boardId: b.id, ...flowReport(ws, computeWorkspace(ws), b, a.startFrameId) };
    });

  tool('list_history', 'Recent changes, newest first, by people, AI or direct file edits. The last 30 are kept.', z.strictObject({ limit: z.number().int().min(1).max(30).default(30) }), 'read', async (a) => ({
    entries: (await be.history()).slice(0, a.limit).map((h) => ({ ...h, at: new Date(h.at).toISOString() })),
  }));

  tool('revert_snapshot', 'Undo from history. mode "change" undoes that one entry and keeps later work. mode "restore" returns the whole workspace to just before that entry. Either can itself be reverted.',
    z.strictObject({ id: z.string().min(1).max(100), mode: z.enum(['change', 'restore']).default('change') }), 'destroy', async (a) => { const r = await be.revert(a.id, a.mode); return { ...r, reverted: r.ops > 0 }; });

  return server;
}

function position(a: { x?: number | undefined; y?: number | undefined }): { x?: number; y?: number; unsorted?: true } {
  if (a.x === undefined && a.y === undefined) return { unsorted: true };
  if (a.x === undefined || a.y === undefined) throw new ToolError('Give both x and y, or neither.');
  return { x: Math.round(a.x), y: Math.round(a.y) };
}

async function loadBytes(source: string): Promise<Buffer> {
  if (/^https?:\/\//i.test(source)) {
    const r = await fetch(source, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new ToolError(`Download failed: HTTP ${r.status}`);
    if (Number(r.headers.get('content-length')) > MAX_IMAGE) throw new ToolError('Image is larger than 32 MB.');
    const parts: Uint8Array[] = [];
    let n = 0;
    for await (const p of r.body as unknown as AsyncIterable<Uint8Array>) { n += p.length; if (n > MAX_IMAGE) throw new ToolError('Image is larger than 32 MB.'); parts.push(p); }
    return Buffer.concat(parts);
  }
  const path = resolve(source.replace(/^file:\/\//, '').replace(/^~(?=[/\\]|$)/, homedir()));
  const s = await stat(path).catch(() => null);
  if (!s?.isFile()) throw new ToolError(`No file at ${path}`);
  if (s.size > MAX_IMAGE) throw new ToolError('Image is larger than 32 MB.');
  return readFile(path);
}
