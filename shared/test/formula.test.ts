import { describe, expect, it } from 'vitest';
import {
  applyOps, computeWorkspace, copyCards, diffWorkspace, editCard, emptyWorkspace, createBoard, evaluate, FormulaError, formatValue, importWorkspace, linkCards,
  moveToBoard, normalizeWorkspace, parse, parseRaw, pasteClip, putCard, putConnector, removeCards, renameBoard, seedWorkspace, slugify, stableStringify, transact,
  WorkspaceSchema, type ValueCard, type Workspace,
} from '../src/index.ts';

const calc = (src: string, vars: Record<string, number> = {}, inputs: number[] = []) =>
  evaluate(parse(src), { ref: (n) => { if (n in vars) return vars[n]!; throw new FormulaError('#REF!', n); }, inputs: () => inputs });

/** Build a board from { key: expr }, with optional arrows. */
const sheet = (cells: Record<string, string>, arrows: [string, string][] = []): Workspace =>
  transact(emptyWorkspace('t'), (ws) => {
    for (const [k, expr] of Object.entries(cells)) putCard(ws, 'home', { type: 'value', id: k, label: k, expr });
    for (const [a, b] of arrows) putConnector(ws, 'home', { from: { cardId: a }, to: { cardId: b } });
  });
const val = (ws: Workspace, id: string) => { const r = computeWorkspace(ws).get(id)!; return r.error ? r.error.code : r.value; };
const expr = (ws: Workspace, b: string, id: string) => (ws.boards[b]!.cards[id] as ValueCard).expr;

describe('raw input', () => {
  it.each([['50', 50], ['1.3', 1.3], ['-10', -10], ['20%', 0.2], ['-5 %', -0.05], ['1,000', 1000], ['1.5e3', 1500], ['.5', 0.5]])('%s', (s, v) => expect(parseRaw(s)).toBeCloseTo(v, 12));
  it.each(['hello', '1,5', '--3', '%', '1 2'])('rejects %s', (s) => expect(() => parseRaw(s)).toThrow(FormulaError));
});

describe('operators', () => {
  it.each([
    ['1+2*3', 7], ['(1+2)*3', 9], ['10-4-3', 3], ['100/10/2', 5], ['2^3', 8], ['2^3^2', 64], ['-2^2', 4], ['50*(1+20%)', 60], ['20%', 0.2],
    ['3>2', 1], ['3<=2', 0], ['2=2', 1], ['2==2', 1], ['2!=2', 0], ['2<>3', 1], ['0.1+0.2==0.3', 1], ['1+1>1', 1], ['+5--5', 10],
  ])('%s', (s, v) => expect(calc(s)).toBeCloseTo(v, 12));
});

describe('functions', () => {
  it.each([
    ['SUM(1,2,3)', 6], ['PRODUCT(2,3,4)', 24], ['AVG(2,4)', 3], ['average(2,4)', 3], ['MIN(3,1,2)', 1], ['MAX(3,1,2)', 3],
    ['ROUND(2.345,2)', 2.35], ['ROUND(1.005,2)', 1.01], ['ROUND(-2.5)', -3], ['ROUND(1234,-2)', 1200], ['FLOOR(2.9)', 2], ['CEIL(2.1)', 3], ['FLOOR(0.3,0.1)', 0.3], ['FLOOR(17,5)', 15],
    ['ABS(-4)', 4], ['SQRT(9)', 3], ['POW(2,10)', 1024], ['CLAMP(15,0,10)', 10], ['CLAMP(-5,0,10)', 0], ['CLAMP(5,0,10)', 5],
    ['IF(2>1,10,20)', 10], ['IF(0,10,20)', 20], ['IF(1,5,1/0)', 5], ['ROUND((50+10)*1.3,1)', 78],
  ])('%s', (s, v) => expect(calc(s)).toBeCloseTo(v, 12));
  it('expands INPUTS', () => {
    expect(calc('SUM(INPUTS)', {}, [1, 2, 3])).toBe(6);
    expect(calc('PRODUCT(INPUTS, 2)', {}, [2, 3])).toBe(12);
    expect(calc('INPUTS * 2', {}, [4])).toBe(8);
    expect(() => calc('INPUTS * 2', {}, [4, 5])).toThrow(/list/);
  });
  it.each(['1+', '(1', 'SUM(', 'NOPE(1)', 'POW(1)', '1 2', '10 % 3', '', 'SQRT(-1)', '1/0', '2 $ 3', '9^999', 'CLAMP(1,5,2)', '('.repeat(5000)])('#ERR for %s', (s) => {
    expect(() => calc(s)).toThrow(expect.objectContaining({ code: '#ERR' }));
  });
  it('does not reach JavaScript globals', () => {
    for (const s of ['constructor(1)', 'toString(1)', '__proto__(1)']) expect(() => calc(s)).toThrow(/Unknown function/);
    expect(val(sheet({ a: '=constructor' }), 'a')).toBe('#REF!');
  });
});

describe('dependency graph', () => {
  it('computes the classic chain and recalculates', () => {
    let ws = sheet({ base_damage: '50', damage_mult: '1.3', final_damage: '=base_damage * damage_mult', crit: '=final_damage*2' });
    expect(val(ws, 'final_damage')).toBe(65);
    ws = transact(ws, (d) => editCard(d, 'home', 'base_damage', { expr: '100' }));
    expect(val(ws, 'crit')).toBe(260);
  });
  it('aggregates arrow-linked INPUTS and ignores auto links', () => {
    const ws = sheet({ a: '2', b: '3', m: '10', s: '=SUM(INPUTS)*m', p: '=PRODUCT(INPUTS)', v: '=AVG(INPUTS)' }, [['a', 's'], ['b', 's'], ['a', 'p'], ['b', 'p'], ['a', 'v'], ['b', 'v']]);
    expect([val(ws, 's'), val(ws, 'p'), val(ws, 'v')]).toEqual([50, 6, 2.5]);
    expect(Object.values(ws.boards.home!.connectors).filter((k) => k.auto)).toHaveLength(1);
  });
  it('handles long chains without recursion limits', () => {
    const ws = emptyWorkspace('t');
    for (let i = 0; i <= 20000; i++) ws.boards.home!.cards[`v${i}`] = { type: 'value', id: `v${i}`, x: 0, y: 0, w: 100, h: 0, label: `v${i}`, key: `v${i}`, expr: i ? `=v${i - 1}+1` : '1' };
    expect(val(ws, 'v20000')).toBe(20001);
  });
  it('reports cycles, including downstream boxes and self references', () => {
    const ws = sheet({ a: '=b', b: '=c', c: '=a', d: '=a+1', self: '=self', ok: '5' });
    for (const k of ['a', 'b', 'c', 'd', 'self']) expect(val(ws, k)).toBe('#CYCLE!');
    expect(val(ws, 'ok')).toBe(5);
    expect(computeWorkspace(ws).get('d')!.error!.message).toMatch(/→/);
  });
  it('detects a cycle through INPUTS only when INPUTS is used', () => {
    expect(val(sheet({ a: '=SUM(INPUTS)', b: '=a' }, [['b', 'a']]), 'a')).toBe('#CYCLE!');
    expect(val(sheet({ a: '1', b: '=a' }, [['b', 'a']]), 'b')).toBe(1);
  });
  it('propagates #REF! and #ERR with the origin named', () => {
    const ws = sheet({ a: '=missing', b: '=a+1', e: '=1/0', f: '=e' });
    expect([val(ws, 'a'), val(ws, 'b'), val(ws, 'f')]).toEqual(['#REF!', '#REF!', '#ERR']);
    expect(computeWorkspace(ws).get('f')!.error!.message).toMatch(/From e: Division by zero/);
  });
  it('treats an empty box as 0', () => expect(val(sheet({ a: '', b: '=a+5' }), 'b')).toBe(5));
  it('runs what-if overrides without touching the workspace', () => {
    const ws = seedWorkspace('t'), snap = stableStringify(ws);
    expect(computeWorkspace(ws, { base_damage: 100 }).get('v_final')!.value).toBe(130);
    expect(computeWorkspace(ws, { 'game_design.damage_mult': '200%' }).get('v_final')!.value).toBe(100);
    expect(stableStringify(ws)).toBe(snap);
  });
});

describe('cross-board references', () => {
  const make = () => transact(sheet({ base: '10' }), (d) => {
    createBoard(d, 'home', 'Boss Fight', { board: { id: 'boss' }, tile: { id: 'tile' } });
    putCard(d, 'boss', { type: 'value', id: 'hp', label: 'HP', expr: '=home_x.base*2' });
    renameBoard(d, 'home', 'Home X');
    putCard(d, 'home', { type: 'value', id: 'show', label: 'Show', expr: '=boss_fight.hp+1' });
    putCard(d, 'home', { type: 'note', id: 'n', text: 'HP is {{ boss_fight.hp }}' });
  });
  it('resolves both ways', () => expect(val(make(), 'show')).toBe(21));
  it('follows renames of boards and keys', () => {
    let ws = transact(make(), (d) => renameBoard(d, 'boss', 'Final Boss'));
    expect(expr(ws, 'home', 'show')).toBe('=final_boss.hp+1');
    ws = transact(ws, (d) => editCard(d, 'boss', 'hp', { label: 'Health' }));
    expect(expr(ws, 'home', 'show')).toBe('=final_boss.health+1');
    expect(ws.boards.home!.cards.n).toMatchObject({ text: 'HP is {{final_boss.health}}' });
    expect(val(ws, 'show')).toBe(21);
  });
  it('requalifies references when a box moves board', () => {
    const ws = transact(make(), (d) => { moveToBoard(d, 'home', 'boss', ['base'], 'unsorted'); });
    expect(expr(ws, 'boss', 'hp')).toBe('=base*2');
    expect(val(ws, 'show')).toBe(21);
  });
  it('refuses to move a board into itself', () => {
    transact(make(), (d) => { expect(moveToBoard(d, 'home', 'boss', ['tile'], 'unsorted')).toEqual(['tile']); });
  });
  it('gives #REF! once the board is deleted', () => expect(val(transact(make(), (d) => removeCards(d, 'home', ['tile'])), 'show')).toBe('#REF!'));
});

describe('linking a selection', () => {
  const pairs = (ws: Workspace) => Object.values(ws.boards.home!.connectors).map((k) => [k.from, k.to].map((e) => ('cardId' in e ? e.cardId : '')).join('>'));
  it('links every card into the last, in order, and feeds INPUTS', () => {
    const ws = transact(sheet({ a: '1', b: '2', c: '=SUM(INPUTS)' }), (d) => { linkCards(d, 'home', ['b', 'a', 'c']); });
    expect(pairs(ws)).toEqual(['b>c', 'a>c']);
    expect(val(ws, 'c')).toBe(3);
  });
  it('skips pairs already linked and leaves their style alone', () => {
    const one = transact(sheet({ a: '1', b: '2', c: '3' }), (d) => { linkCards(d, 'home', ['a', 'c'])[0]!.style = 'elbow'; });
    const two = transact(one, (d) => { expect(linkCards(d, 'home', ['a', 'b', 'c'])).toHaveLength(1); });
    expect(pairs(two)).toEqual(['a>c', 'b>c']);
    expect(Object.values(two.boards.home!.connectors)[0]!.style).toBe('elbow');
    expect(diffWorkspace(two, transact(two, (d) => { linkCards(d, 'home', ['a', 'b', 'c']); }))).toEqual([]);
  });
  it('treats a plain line as linked both ways, but not arrows between Value Boxes', () => {
    const ws = transact(sheet({ a: '1', b: '2' }), (d) => { for (const id of ['n', 'm']) putCard(d, 'home', { type: 'note', id, text: id }); });
    const out = transact(ws, (d) => { for (const p of [['n', 'm'], ['m', 'n'], ['a', 'b'], ['b', 'a']]) linkCards(d, 'home', p); });
    expect(pairs(out)).toEqual(['n>m', 'a>b', 'b>a']);
  });
});

describe('workspace operations', () => {
  it('round-trips through diff/apply, forwards and backwards', () => {
    const a = seedWorkspace('t');
    const b = transact(a, (d) => { removeCards(d, 'home', ['t_up', 'i_tcell']); renameBoard(d, 'home', 'New'); putCard(d, 'home', { type: 'note', text: 'x' }); });
    expect(stableStringify(applyOps(a, diffWorkspace(a, b)))).toBe(stableStringify(b));
    expect(stableStringify(applyOps(b, diffWorkspace(b, a)))).toBe(stableStringify(a));
  });
  it('copies a formula cluster so the copies reference each other', () => {
    let ids: string[] = [];
    const ws = transact(seedWorkspace('t'), (d) => { ids = pasteClip(d, 'home', copyCards(d, 'home', ['v_base', 'v_mult', 'v_final']), { dx: 0, dy: 300 }); });
    const copy = Object.values(ws.boards.home!.cards).find((c) => ids.includes(c.id) && c.type === 'value' && c.key === 'final_damage_2') as ValueCard;
    expect(copy.expr).toBe('=base_damage_2 * damage_mult_2');
    expect(val(ws, copy.id)).toBe(65);
  });
  it('imports a workspace as a sub-board with working formulas', () => {
    const ws = transact(seedWorkspace('a'), (d) => { importWorkspace(d, 'home', seedWorkspace('b')); });
    expect(Object.keys(ws.boards)).toHaveLength(4);
    const vals = [...computeWorkspace(ws).values()];
    expect(vals.filter((v) => v.value === 65)).toHaveLength(2);
    expect(vals.some((v) => v.error)).toBe(false);
    expect(WorkspaceSchema.safeParse(ws).success).toBe(true);
  });
  it('repairs broken files', () => {
    const ws = structuredClone(seedWorkspace('t'));
    delete ws.boards.home!.cards.t_up;
    ws.boards.home!.cards.i_tcell!.columnId = 'gone';
    delete ws.boards.home!.cards.v_base;
    const fixed = normalizeWorkspace(ws);
    expect(Object.values(fixed.boards.home!.cards).some((c) => c.type === 'board' && c.boardId === 'upgrades')).toBe(true);
    expect(fixed.boards.home!.cards.i_tcell!.columnId).toBeUndefined();
    expect(Object.values(fixed.boards.home!.connectors).some((k) => 'cardId' in k.from && k.from.cardId === 'v_base')).toBe(false);
  });
  it('slugs and formats', () => {
    expect(slugify('Base Damage (max)')).toBe('base_damage_max');
    expect(slugify('2nd Hit %')).toBe('_2nd_hit_pct');
    expect(slugify('INPUTS')).toBe('inputs_value');
    expect(formatValue(0.2, { percent: true })).toBe('20%');
    expect(formatValue(1.3, { suffix: 'x' })).toBe('1.3x');
    expect(formatValue(12, { suffix: 'LP/s', decimals: 1 })).toBe('12.0 LP/s');
    expect(formatValue(0.1 + 0.2)).toBe('0.3');
  });
});
