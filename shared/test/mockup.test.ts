import { describe, expect, it } from 'vitest';
import {
  bindExpr, boardBounds, computeWorkspace, copyCards, editCard, emptyWorkspace, createBoard, frameAt, groupCards, groupMembers, indexNames, intoColumn, isUnder, moveToBoard, normalizeWorkspace,
  paintOrder, pasteClip, placeCard, placedCards, putCard, removeCards, reorder, resolveText, settle, topLevel, transact, uiState, ungroupCards, WorkspaceSchema, type Card, type UiCard, type Workspace,
} from '../src/index.ts';

/** A 1280x720 screen at 100,100 with a full-size background, an HP bar and a 480x320 popup holding a button. */
const screen = (): Workspace => transact(emptyWorkspace('t'), (ws) => {
  putCard(ws, 'home', { type: 'value', id: 'hp', label: 'Player HP', expr: '30', x: -600, y: 0 });
  putCard(ws, 'home', { type: 'value', id: 'max', label: 'Max HP', expr: '120', x: -600, y: 200 });
  putCard(ws, 'home', { type: 'frame', id: 'scr', x: 100, y: 100 });
  putCard(ws, 'home', { type: 'image', id: 'bg', assetId: 'a', w: 1280, h: 720, x: 100, y: 100 });
  putCard(ws, 'home', { type: 'ui', id: 'bar', kind: 'bar', x: 120, y: 120, value: '=player_hp', max: '=max_hp', text: '{{player_hp}} HP' });
  putCard(ws, 'home', { type: 'frame', id: 'pop', x: 500, y: 300, w: 480, h: 320 });
  putCard(ws, 'home', { type: 'ui', id: 'buy', kind: 'button', x: 660, y: 550, disabledWhen: '=player_hp < 50' });
  for (const id of ['bg', 'bar', 'pop', 'buy']) settle(ws.boards.home!, [id]);
});
const home = (ws: Workspace) => ws.boards.home!;
const edit = (ws: Workspace, fn: (b: Workspace['boards'][string], d: Workspace) => void) => transact(ws, (d) => fn(d.boards.home!, d));
const at = (ws: Workspace, id: string) => { const c = home(ws).cards[id]!; return [c.x, c.y]; };
const order = (ws: Workspace) => paintOrder(home(ws)).rest.map((c) => c.id);
const ui = (ws: Workspace, id = 'bar') => home(ws).cards[id] as UiCard;

describe('frames', () => {
  it('take in cards by their centre, innermost first, and a background as large as the screen', () => {
    const c = home(screen()).cards;
    expect([c.bg!.frameId, c.bar!.frameId, c.pop!.frameId, c.buy!.frameId, c.hp!.frameId]).toEqual(['scr', 'scr', 'scr', 'pop', undefined]);
  });
  it('move everything they hold, at any depth', () => {
    const ws = edit(screen(), (b) => placeCard(b, 'scr', 300, 50));
    expect([at(ws, 'scr'), at(ws, 'bar'), at(ws, 'buy'), at(ws, 'hp')]).toEqual([[300, 50], [320, 70], [860, 500], [-600, 0]]);
  });
  it('do not nest in a frame of the same size', () => {
    const ws = edit(screen(), (b, d) => { putCard(d, 'home', { type: 'frame', id: 'two', x: 140, y: 140 }); settle(b, ['two'], { keep: false }); });
    expect(home(ws).cards.two!.frameId).toBeUndefined();
  });
  it('keep a background when it is nudged under a popup, but let it leave', () => {
    let ws = edit(screen(), (b) => { placeCard(b, 'bg', 101, 100); settle(b, ['bg']); });
    expect(home(ws).cards.bg!.frameId).toBe('scr');
    ws = edit(ws, (b) => { placeCard(b, 'bar', 3000, 0); settle(b, ['bar']); });
    expect(home(ws).cards.bar!.frameId).toBeUndefined();
  });
  it('delete, copy, move to a board and go to the tray with their contents', () => {
    const gone = edit(screen(), (_b, d) => removeCards(d, 'home', ['scr']));
    expect(Object.keys(home(gone).cards)).toEqual(['hp', 'max']);
    let made: string[] = [];
    const src = screen(), two = transact(src, (d) => { made = pasteClip(d, 'home', copyCards(src, 'home', ['scr']), { dx: 1360, dy: 0 }); });
    expect(made).toHaveLength(1);
    const copy = home(two).cards[made[0]!]!, kids = Object.values(home(two).cards).filter((c) => c.frameId === copy.id);
    expect(copy.frameId).toBeUndefined();
    expect(kids.map((k) => k.type).sort()).toEqual(['frame', 'image', 'ui']);
    expect(at(two, kids.find((k) => k.type === 'ui')!.id)).toEqual([1480, 120]);
    const moved = transact(src, (d) => { const { board } = createBoard(d, 'home', 'UI'); moveToBoard(d, 'home', board.id, ['scr'], 'unsorted'); });
    const ui = Object.values(moved.boards).find((b) => b.title === 'UI')!;
    expect(ui.cards.scr!.unsorted).toBe(true); expect(ui.cards.bar!.unsorted).toBeUndefined();
    expect(placedCards(ui)).toEqual([]);
    expect((ui.cards.bar as UiCard).value).toBe(`=${home(moved).slug}.player_hp`);
  });
  it('stay out of columns, and clip what counts towards the board size', () => {
    const ws = edit(screen(), (_b, d) => { putCard(d, 'home', { type: 'column', id: 'col', x: 0, y: 2000 }); intoColumn(d, 'home', ['scr', 'bar'], 'col'); });
    expect(home(ws).cards.scr!.columnId).toBeUndefined();
    expect(home(ws).cards.bar).toMatchObject({ columnId: 'col' }); expect(home(ws).cards.bar!.frameId).toBeUndefined();
    const wide = edit(screen(), (b) => { b.cards.bg!.w = 6000; });
    expect(boardBounds(home(wide))!.w).toBe(1980);
  });
  it('are repaired when hand-edited into a loop or pointed at nothing', () => {
    const ws = structuredClone(screen());
    home(ws).cards.scr!.frameId = 'pop'; home(ws).cards.bar!.frameId = 'nope'; home(ws).cards.hp!.frameId = 'bar';
    const c = home(normalizeWorkspace(WorkspaceSchema.parse(ws))).cards;
    expect(!!c.scr!.frameId && !!c.pop!.frameId).toBe(false);
    expect([c.bar!.frameId, c.hp!.frameId]).toEqual([undefined, undefined]);
  });
  it('find the right home for a drop', () => {
    const b = home(screen());
    expect(frameAt(b, { x: 700, y: 400, w: 40, h: 40 }, new Set())?.id).toBe('pop');
    expect(frameAt(b, { x: 700, y: 400, w: 40, h: 40 }, new Set(['pop']))?.id).toBe('scr');
    expect(frameAt(b, { x: 0, y: 0, w: 1480, h: 920 }, new Set())?.id).toBe('scr');
    expect(frameAt(b, { x: 5000, y: 0, w: 40, h: 40 }, new Set())).toBeUndefined();
  });
});

describe('layers, groups and locks', () => {
  it('paint a popup over the whole screen below it', () => {
    expect(paintOrder(home(screen())).base.map((c) => c.id)).toEqual(['scr']);
    expect(order(screen())).toEqual(['bg', 'bar', 'pop', 'buy', 'hp', 'max']);
  });
  it('restack within one frame only', () => {
    const go = (ids: string[], how: Parameters<typeof reorder>[2], ws = screen()) => order(edit(ws, (b) => reorder(b, ids, how)));
    expect(go(['bar'], 'back')).toEqual(['bar', 'bg', 'pop', 'buy', 'hp', 'max']);
    expect(go(['bg'], 'front')).toEqual(['bar', 'pop', 'buy', 'bg', 'hp', 'max']);
    expect(go(['bg'], 'forward')).toEqual(['bar', 'bg', 'pop', 'buy', 'hp', 'max']);
    expect(go(['pop'], 'backward')).toEqual(['pop', 'buy', 'bg', 'bar', 'hp', 'max']);
    expect(go(['bg', 'bar'], 'front')).toEqual(['pop', 'buy', 'bg', 'bar', 'hp', 'max']);
    expect(go(['buy'], 'front')).toEqual(order(screen()));
  });
  it('know what is behind something', () => {
    const b = home(screen()), rect = (id: string) => { const c = b.cards[id]!; return { x: c.x, y: c.y, w: c.w, h: c.h }; };
    expect([isUnder(b, 'bg', rect), isUnder(b, 'bar', rect)]).toEqual([true, false]);
  });
  it('group, copy as a separate group, and ungroup', () => {
    let ws = edit(screen(), (b) => { groupCards(b, ['hp', 'max']); });
    expect(groupMembers(home(ws), 'hp').sort()).toEqual(['hp', 'max']);
    let made: string[] = [];
    ws = transact(ws, (d) => { made = pasteClip(d, 'home', copyCards(ws, 'home', ['hp', 'max']), { dx: 0, dy: 900 }); });
    expect(groupMembers(home(ws), made[0]!).sort()).toEqual([...made].sort());
    ws = edit(ws, (b) => ungroupCards(b, ['hp']));
    expect(groupMembers(home(ws), 'hp')).toEqual(['hp']); expect(groupMembers(home(ws), made[0]!)).toHaveLength(2);
    expect(groupCards(structuredClone(home(ws)), ['scr', 'bar'])).toBeNull();
    expect(topLevel(home(ws), ['buy', 'scr', 'hp'])).toEqual(['scr', 'hp']);
  });
  it('a group joins a frame as one', () => {
    const ws = edit(screen(), (b) => { placeCard(b, 'hp', 1300, 300); placeCard(b, 'max', 1180, 300); groupCards(b, ['hp', 'max']); settle(b, ['hp', 'max'], { keep: false }); });
    expect([home(ws).cards.hp!.frameId, home(ws).cards.max!.frameId]).toEqual(['scr', 'scr']);
  });
});

describe('interface elements', () => {
  const state = (ws: Workspace, id?: string) => uiState(ws, computeWorkspace(ws), 'home', ui(ws, id));
  it('follow Value Boxes', () => {
    let ws = screen();
    expect(state(ws).fill).toBe(0.25); expect(state(ws, 'buy').disabled).toBe(true);
    ws = edit(ws, (_b, d) => editCard(d, 'home', 'hp', { expr: '500' } as Partial<Card>));
    expect(state(ws).fill).toBe(1); expect(state(ws, 'buy').disabled).toBe(false);
    expect(resolveText(computeWorkspace(ws), 'home', ui(ws).text, indexNames(ws))).toBe('500 HP');
  });
  it('keep their bindings through a rename', () => {
    const ws = edit(screen(), (_b, d) => editCard(d, 'home', 'hp', { label: 'Hero Health' } as Partial<Card>));
    expect(ui(ws)).toMatchObject({ value: '=hero_health', text: '{{hero_health}} HP' });
    expect(ui(ws, 'buy').disabledWhen).toBe('=hero_health < 50');
  });
  it('report errors, and never divide by zero', () => {
    const set = (p: Partial<UiCard>) => state(edit(screen(), (_b, d) => editCard(d, 'home', 'bar', p as Partial<Card>)));
    expect(set({ value: '=nope' }).error?.code).toBe('#REF!'); expect(set({ value: '=SUM(INPUTS)' }).error?.code).toBe('#ERR');
    expect(set({ max: '0' }).fill).toBe(0); expect(set({ value: '40%', max: undefined }).fill).toBeCloseTo(0.4);
  });
  it.each([['player_hp', '=player_hp'], ['50', '50'], ['20%', '20%'], [' =a*b ', '=a*b'], ['gold < cost', '=gold < cost'], ['', '']])('reads %s', (a, b) => expect(bindExpr(a)).toBe(b));
});
