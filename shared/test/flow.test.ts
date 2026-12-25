import { describe, expect, it } from 'vitest';
import { advance, cardsOn, computeWorkspace, emptyWorkspace, flowReport, linkOf, openFrame, putCard, readFlow, startScreen, transact, type Connector, type FlowState, type Workspace } from '../src/index.ts';

/** Menu -> Game -> (Shop popup drawn on Game) ; Game -> Alert (separate small frame) ; Menu -> Credits, a dead end; Lost is never opened. */
const game = (extra: (ws: Workspace) => void = () => {}): Workspace => transact(emptyWorkspace('t'), (ws) => {
  const f = (id: string, x: number, more = {}) => putCard(ws, 'home', { type: 'frame', id, title: id, x, y: 0, w: 1280, h: 720, ...more });
  const btn = (id: string, frameId: string, x: number, more = {}) => putCard(ws, 'home', { type: 'ui', kind: 'button', id, frameId, x, y: 20, ...more });
  putCard(ws, 'home', { type: 'value', id: 'gold', label: 'Gold', expr: '5', x: -500, y: 0 });
  f('lost', -3000); f('game', 1400); f('menu', 0); f('credits', 2800); f('alert', 0, { y: 900, w: 400, h: 200 });
  f('shop', 1600, { frameId: 'game', y: 100, w: 480, h: 320 }); f('minimap', 2400, { frameId: 'game', w: 200, h: 200 });
  btn('play', 'menu', 20); btn('about', 'menu', 220);
  btn('open', 'game', 1420, { disabledWhen: '=gold < 10' }); btn('warn', 'game', 1620); btn('dot', 'minimap', 2410); btn('loose', 'game', 1820);
  btn('close', 'shop', 1610); btn('ok', 'alert', 20, { back: true, y: 950 });
  const link = (id: string, from: string, to: string, more: Partial<Connector> = {}) => { ws.boards.home!.connectors[id] = { id, from: { cardId: from }, to: { cardId: to }, style: 'straight', ...more }; };
  link('k1', 'play', 'game'); link('k2', 'about', 'credits'); link('k3', 'open', 'shop'); link('k4', 'close', 'game'); link('k5', 'warn', 'alert'); link('k6', 'dot', 'menu');
  link('note', 'gold', 'menu');
  extra(ws);
});
const setup = (ws = game()) => { const b = ws.boards.home!, flow = readFlow(b); return { ws, b, flow, go: (s: FlowState, id: string) => { const l = linkOf(b, flow, b.cards[id]!)!; return openFrame(b, flow, s, l.to, l.as); } }; };

describe('play mode', () => {
  it('reads links from elements on screens, and nothing else', () => {
    const { flow } = setup();
    expect([...flow.links.keys()].sort()).toEqual(['about', 'close', 'dot', 'open', 'play', 'warn']);
    expect([...flow.popups]).toEqual(['shop']);
    expect(['play', 'open', 'warn'].map((id) => flow.links.get(id)!.as)).toEqual(['screen', 'popup', 'popup']);
  });
  it('keeps a popup off its screen until it opens, but not frames that nothing opens', () => {
    const { b, flow } = setup();
    expect(cardsOn(b, flow, 'game').map((c) => c.id).sort()).toEqual(['dot', 'game', 'loose', 'minimap', 'open', 'warn']);
    expect(cardsOn(b, flow, 'shop').map((c) => c.id)).toEqual(['shop', 'close']);
  });
  it('starts at the screen that nothing leads to, and moves through screens and popups', () => {
    const { b, flow, go } = setup(game((ws) => { delete ws.boards.home!.connectors.k6; }));
    expect(startScreen(b)!.id).toBe('menu');
    let s = go({ screen: 'menu', popups: [] }, 'play'); expect(s).toEqual({ screen: 'game', popups: [] });
    s = go(s, 'open'); expect(s).toEqual({ screen: 'game', popups: ['shop'] });
    expect(go(s, 'warn')).toEqual({ screen: 'game', popups: ['shop', 'alert'] });
    expect(go(s, 'close')).toEqual({ screen: 'game', popups: [] });
    expect(openFrame(b, flow, { screen: 'menu', popups: [] }, 'shop', 'popup')).toEqual({ screen: 'game', popups: ['shop'] });
  });
  it('closing a popup does not leave it in the way of Back', () => {
    const menu = { screen: 'menu', popups: [] }, g = { screen: 'game', popups: [] }, shop = { screen: 'game', popups: ['shop'] };
    const past = advance(advance([menu], g), shop);
    expect(past).toHaveLength(3); expect(advance(past, g)).toEqual([menu, g]); expect(advance(past, shop)).toBe(past);
    expect(advance([menu, shop], g)).toEqual([menu, g]);
    expect(advance([menu, g], menu)).toEqual([menu, g, menu]);
  });
  it('lets a link choose how it opens, follows its arrow, and covers a whole group', () => {
    const { b, flow } = setup(game((ws) => {
      const h = ws.boards.home!; h.connectors.k5!.opens = 'screen'; h.connectors.k2 = { ...h.connectors.k2!, from: { cardId: 'credits' }, to: { cardId: 'about' }, arrowStart: true };
      h.cards.play!.groupId = 'g'; h.cards.icon = { ...h.cards.about!, id: 'icon', groupId: 'g' } as never;
    }));
    expect(flow.links.get('warn')!.as).toBe('screen'); expect(flow.links.get('about')!.to).toBe('credits');
    expect(linkOf(b, flow, b.cards.icon!)!.to).toBe('game');
  });
  it('works from cards inside a column on a screen', () => {
    const { flow, b } = setup(game((ws) => { putCard(ws, 'home', { type: 'column', id: 'col', frameId: 'menu', x: 500, y: 100 }); putCard(ws, 'home', { type: 'note', id: 'row', text: 'Start', columnId: 'col' }); ws.boards.home!.connectors.k9 = { id: 'k9', from: { cardId: 'row' }, to: { cardId: 'game' }, style: 'straight' }; }));
    expect(flow.links.get('row')!.to).toBe('game'); expect(cardsOn(b, flow, 'menu').map((c) => c.id)).toContain('col');
  });
  it('reports what is unreachable, a dead end, or not linked', () => {
    const ws = game(), r = flowReport(ws, computeWorkspace(ws), ws.boards.home!, 'menu');
    expect(r).toMatchObject({ start: 'menu', unreachable: ['lost'], noWayBack: [], ignoredConnectors: [] });
    expect(r.deadEnds.sort()).toEqual(['credits', 'lost']);
    const g = r.screens.find((s) => s.id === 'game')!;
    expect(g.buttonsWithoutLink).toEqual(['loose']); expect(g.opens.find((o) => o.cardId === 'open')).toMatchObject({ to: 'shop', as: 'popup', disabledNow: true });
    expect(r.screens.find((s) => s.id === 'alert')).toMatchObject({ kind: 'popup', back: ['ok'] });
    const stuck = game((d) => { delete d.boards.home!.connectors.k6; });
    expect(flowReport(stuck, computeWorkspace(stuck), stuck.boards.home!, 'menu').noWayBack.sort()).toEqual(['alert', 'game', 'shop']);
  });
  it('copes with a board without screens', () => {
    const ws = emptyWorkspace('t'); expect(startScreen(ws.boards.home!)).toBeUndefined();
    expect(flowReport(ws, computeWorkspace(ws), ws.boards.home!)).toEqual({ start: null, screens: [], unreachable: [], deadEnds: [], noWayBack: [], ignoredConnectors: [] });
  });
});
