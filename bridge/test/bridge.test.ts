import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { BoardIconSchema, ColorSchema, FRAME_PRESETS, FUNCTIONS, UI_DEFAULTS } from '@gameboard/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

const root = fileURLToPath(new URL('../../', import.meta.url));
const port = 20000 + Math.floor(Math.random() * 20000);
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'gameboard-'));
const env = { ...(process.env as Record<string, string>), GAMEBOARD_PORT: String(port), GAMEBOARD_WORKSPACE: dir, GAMEBOARD_ORIGINS: 'https://me.github.io' };
let bridge: ChildProcess;

const CARD_TYPES = ['note', 'image', 'board', 'column', 'checklist', 'value', 'frame', 'ui'];
type Out = Record<string, any>;
const caller = (c: Client) => async (name: string, args: Out = {}): Promise<Out> => {
  const r = await c.callTool({ name, arguments: args });
  if (r.isError) throw new Error((r.content as { text: string }[])[0]!.text);
  return r.structuredContent as Out;
};
const stdio = async () => {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'bridge/src/stdio.ts')], env, stderr: 'ignore' }));
  return c;
};

describe('stdio without a running bridge', () => {
  it('works on the files directly', async () => {
    const c = await stdio(), call = caller(c);
    const tools = (await c.listTools()).tools.map((t) => t.name);
    expect(tools).toHaveLength(22);
    const tree = await call('list_boards');
    expect(tree.root.children[0].slug).toBe('upgrades');
    const b = await call('get_board');
    expect(b.cards.find((x: Out) => x.id === 'v_final')).toMatchObject({ value: 65, display: '65 DMG' });
    expect(existsSync(b.cards.find((x: Out) => x.id === 'i_tcell').imagePath)).toBe(true);
    await c.close();
  });
});

const skill = (f: string) => readFileSync(join(root, 'skills/gameboard', f), 'utf8').replace(/\r\n/g, '\n');
const skillFiles = ['SKILL.md', 'references/formulas.md', 'references/ui-mockups.md'];

describe('AI guide', () => {
  let c: Client;
  beforeAll(async () => { c = await stdio(); });
  afterAll(() => c.close());
  const text = async (topic?: string) => ((await c.callTool({ name: 'get_gameboard_guide', arguments: topic ? { topic } : {} })).content as { text: string }[])[0]!.text;

  it('serves every channel from skills/gameboard', async () => {
    const [main, formulas, ui] = skillFiles.map(skill) as [string, string, string];
    const intro = c.getInstructions()!, body = main.split('\n---\n').slice(1).join('\n---\n').trim();
    expect(intro.length).toBeGreaterThan(500);
    expect(main).toContain(intro);
    expect(intro).toContain('get_gameboard_guide');
    expect(await text()).toBe(body);
    expect(await text('overview')).toBe(body);
    expect(await text('formulas')).toBe(formulas.trim());
    expect(await text('ui_mockups')).toBe(ui.trim());
    const layout = await text('layout');
    expect(layout).toContain('Unsorted');
    expect(main).toContain(layout.split('\n').slice(2).join('\n'));
    expect(await text('all')).toBe([body, formulas.trim(), ui.trim()].join('\n\n'));

    expect((await c.listTools()).tools.find((t) => t.name === 'get_gameboard_guide')!.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
    const uris = (await c.listResources()).resources.map((r) => r.uri);
    expect(uris.sort()).toEqual(['gameboard://skill/formulas', 'gameboard://skill/overview', 'gameboard://skill/ui-mockups']);
    for (const [uri, want] of [['overview', body], ['formulas', formulas.trim()], ['ui-mockups', ui.trim()]]) {
      expect((await c.readResource({ uri: `gameboard://skill/${uri}` })).contents[0]).toMatchObject({ mimeType: 'text/markdown', text: want });
    }
    expect((await c.listPrompts()).prompts.map((p) => p.name)).toEqual(['gameboard_guide']);
    expect(((await c.getPrompt({ name: 'gameboard_guide' })).messages[0]!.content as { text: string }).text).toContain(body);
    expect(((await c.getPrompt({ name: 'gameboard_guide', arguments: { topic: 'formulas' } })).messages[0]!.content as { text: string }).text).toContain(formulas.trim());
  });

  it('stays within the limits clients set', () => {
    const main = skill('SKILL.md'), description = /^description: "(.*)"$/m.exec(main)![1]!;
    expect(main).toMatch(/^---\nname: gameboard\n/);
    expect(description.length).toBeLessThan(1024);
    expect(main.split('\n').length).toBeLessThan(350);
    expect(c.getInstructions()!.length).toBeLessThan(2048);
    for (const d of ['.claude', '.agents']) expect(readFileSync(join(root, d, 'skills/gameboard/SKILL.md'), 'utf8')).toContain(description);
  });

  it('names everything that exists, and nothing that does not', async () => {
    const all = skillFiles.map(skill).join('\n'), main = skill('SKILL.md'), tools = (await c.listTools()).tools.map((t) => t.name);
    const table = main.split('## All tools')[1]!.split('\n').filter((l) => l.startsWith('|')).join('');
    expect([...table.matchAll(/`(\w+)`/g)].map((m) => m[1]).sort()).toEqual(tools.sort());
    for (const t of CARD_TYPES) expect(main).toContain(`| \`${t}\` |`);
    for (const x of [...ColorSchema.options, ...BoardIconSchema.options]) expect(main).toContain(x);
    for (const f of Object.keys(FUNCTIONS)) expect(all).toContain(f);
    for (const p of FRAME_PRESETS) expect(all).toContain(`| \`${p.id}\` | ${p.w}×${p.h} |`);
    for (const [k, d] of Object.entries(UI_DEFAULTS)) expect(all).toContain(`| \`${k}\` | ${d.w}×${d.h} |`);
  });

  it('has examples that work', async () => {
    const call = caller(c), board = await call('create_board', { title: 'Guide examples' });
    const examples = skillFiles.flatMap((f) => [...skill(f).matchAll(/^```json (\w+)\n([\s\S]*?)^```/gm)]);
    expect(examples.length).toBeGreaterThan(7);
    for (const [, tool, json] of examples) {
      if (tool === 'screenshot_board') continue; // needs a browser; the bridge tests below cover it
      const r = await call(tool!, JSON.parse(json!.replaceAll('"home"', JSON.stringify(board.boardId))));
      expect(JSON.stringify(r)).not.toMatch(/"error"|unknownOverrides/);
      if (tool === 'check_flow') expect(r).toMatchObject({ unreachable: [], deadEnds: [], noWayBack: [], ignoredConnectors: [] });
    }
    const cards = (await call('get_board', { boardId: board.boardId })).cards as Out[];
    expect(cards.find((x) => x.id === 'enemy_ttk')).toMatchObject({ display: '3.4 sec' });
    expect(cards.find((x) => x.id === 'bonus_total')).toMatchObject({ display: '25%' });
    await call('delete_board', { boardId: board.boardId });
  });
});

describe('install-skill', () => {
  const home = mkdtempSync(join(tmpdir(), 'gameboard-home-'));
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const run = (...args: string[]) => spawnSync(process.execPath, [join(root, 'scripts/install-skill.mjs'), ...args], { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf8' });
  const claude = join(home, '.claude/skills/gameboard'), agy = join(home, '.gemini/config/skills/gameboard'), agents = join(home, '.agents/skills/gameboard');
  const same = (dir: string) => { for (const f of skillFiles) expect(readFileSync(join(dir, f), 'utf8')).toBe(readFileSync(join(root, 'skills/gameboard', f), 'utf8')); };

  it('installs for one agent or all, replaces old copies, and leaves strangers alone', () => {
    expect(run('--claude').stdout).toContain(claude);
    same(claude);
    expect(existsSync(agy)).toBe(false);

    writeFileSync(join(claude, 'old.md'), 'left over');
    mkdirSync(join(home, '.agents'));
    const r = run();
    expect(r.status).toBe(0);
    for (const d of [claude, agy, agents]) { expect(r.stdout).toContain(d); same(d); }
    expect(existsSync(join(claude, 'old.md'))).toBe(false);

    writeFileSync(join(agy, 'SKILL.md'), '---\nname: my-own\n---\n');
    const blocked = run('--agy');
    expect(blocked.status).toBe(1);
    expect(readFileSync(join(agy, 'SKILL.md'), 'utf8')).toContain('my-own');
    expect(run('--nope').status).toBe(1);
  });
});

describe('with the bridge running', () => {
  let client: Client, call: ReturnType<typeof caller>;
  beforeAll(async () => {
    bridge = spawn(process.execPath, [join(root, 'bridge/src/index.ts')], { env, stdio: 'ignore' });
    for (let i = 0; i < 100; i++) { if (await fetch(`${base}/api/health`).then((r) => r.ok, () => false)) break; await new Promise((r) => setTimeout(r, 100)); }
    client = new Client({ name: 'http', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    call = caller(client);
  }, 20000);
  afterAll(async () => { await client.close(); bridge.kill(); rmSync(dir, { recursive: true, force: true }); });

  const listen = async () => {
    const w = new WebSocket(`${base.replace('http', 'ws')}/ws?client=t1`, { origin: 'https://me.github.io' });
    const got: Out[] = [];
    w.on('message', (m) => got.push(JSON.parse(String(m))));
    await new Promise((ok, no) => { w.on('open', ok); w.on('error', no); });
    const until = async (f: (m: Out) => boolean) => { for (let i = 0; i < 60; i++) { const h = got.find(f); if (h) return h; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`no message: ${JSON.stringify(got).slice(0, 400)}`); };
    return { w, until };
  };

  it('builds a linked formula chain and pushes it to open tabs', async () => {
    const { w, until } = await listen();
    const r = await call('add_cards', { boardId: 'home', cards: [
      { type: 'value', id: 'hp', label: 'Boss HP', expr: '1,000' }, { type: 'value', id: 'ttk', label: 'Hits to Kill', expr: '=CEIL(boss_hp / final_damage)' }, { type: 'note', text: 'Needs {{hits_to_kill}} hits' },
    ] });
    expect(r.created[1]).toMatchObject({ key: 'hits_to_kill', value: 16 });
    const m = await until((x) => x.type === 'ops' && x.source === 'ai');
    expect(m.ops.some((o: Out) => o.id === 'hp' && o.v.unsorted)).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'boards/home.json'), 'utf8')).cards.hp.expr).toBe('1,000');
    w.close();
  });
  it('mocks up a live screen, captures it, and respects locks', async () => {
    const { boardId } = await call('create_board', { title: 'Mockups', x: 0, y: 3000 });
    const r = await call('add_cards', { boardId, cards: [
      { type: 'ui', id: 'm_panel', kind: 'panel', frameId: 'm_scr', x: 40, y: 40, w: 400, h: 200, color: 'black', locked: true },
      { type: 'ui', id: 'm_bar', kind: 'bar', frameId: 'm_scr', x: 60, y: 60, value: 'game_design.boss_hp', max: '4000', text: '{{game_design.boss_hp}} HP' },
      { type: 'ui', id: 'm_buy', kind: 'button', frameId: 'm_pop', x: 20, y: 20, text: 'Buy', disabledWhen: 'game_design.boss_hp > 10' },
      { type: 'frame', id: 'm_scr', title: 'HUD', preset: 'desktop', x: 1000, y: 500 },
      { type: 'frame', id: 'm_pop', title: 'Shop', preset: 'popup', frameId: 'm_scr', x: 400, y: 200 },
      { type: 'ui', id: 'm_bad', kind: 'bar', frameId: 'm_scr', x: 60, y: 300, value: 'nope' },
      { type: 'note', id: 'm_note', text: 'On screen', x: 1600, y: 560 },
    ] });
    expect(r.created.find((c: Out) => c.id === 'm_bad').error.code).toBe('#REF!');
    expect(r.created.find((c: Out) => c.id === 'm_note').frameId).toBe('m_scr');
    const cards = (await call('get_board', { boardId })).cards as Out[], by = (i: string) => cards.find((c) => c.id === i)!;
    expect(by('m_bar')).toMatchObject({ x: 1060, y: 560, inFrame: { x: 60, y: 60 }, value: '=game_design.boss_hp', fill: 0.25, shows: '1,000 HP' });
    expect(by('m_buy')).toMatchObject({ frameId: 'm_pop', x: 1420, y: 720, disabled: true });
    expect(cards.map((c) => c.id)).toEqual(['m_scr', 'm_panel', 'm_bar', 'm_pop', 'm_buy', 'm_bad', 'm_note']);
    await expect(call('update_cards', { cards: [{ id: 'm_panel', w: 500 }] })).rejects.toThrow(/locked/);
    await expect(call('move_cards', { moves: [{ id: 'm_panel', x: 0, y: 0 }] })).rejects.toThrow(/locked/);
    await expect(call('delete_cards', { cardIds: ['m_panel'] })).rejects.toThrow(/locked/);
    await expect(call('update_cards', { cards: [{ id: 'm_buy', value: '5' }] })).rejects.toThrow(/belong to a bar/);
    await expect(call('move_cards', { moves: [{ id: 'm_scr', frameId: 'm_pop', x: 0, y: 0 }] })).rejects.toThrow(/inside itself/);
    await call('update_cards', { cards: [{ id: 'm_bar', max: '2000', color: 'red', h: 30 }] });
    await call('arrange_cards', { boardId, cardIds: ['m_pop'], action: 'front' });
    await call('move_cards', { moves: [{ id: 'm_scr', x: 0, y: 0 }] });
    const next = (await call('get_board', { boardId })).cards as Out[];
    expect(next.map((c) => c.id)).toEqual(['m_scr', 'm_panel', 'm_bar', 'm_bad', 'm_note', 'm_pop', 'm_buy']);
    expect(next.find((c) => c.id === 'm_buy')).toMatchObject({ x: 420, y: 220 });
    expect(next.find((c) => c.id === 'm_bar')).toMatchObject({ fill: 0.5, color: 'red', h: 30 });
    if (existsSync(join(root, 'web/dist/index.html'))) {
      const s = await call('screenshot_board', { boardId, frameId: 'm_scr', scale: 1 });
      expect([s.width, s.height]).toEqual([1280, 720]);
      expect(s.cardBounds.m_buy).toMatchObject({ x: 420, y: 220, w: 160, h: 44 });
      if (process.env.SHOTS) copyFileSync(s.filePath, join(process.env.SHOTS, '40-ai-frame.png'));
    }
  }, 30000);
  it('wires screens together and checks the flow', async () => {
    const { boardId } = await call('create_board', { title: 'Flow', x: 0, y: 5000 });
    await call('add_cards', { boardId, cards: [
      { type: 'frame', id: 'w_menu', title: 'Menu', preset: 'desktop', x: 0, y: 0 }, { type: 'frame', id: 'w_game', title: 'Game', preset: 'desktop', x: 1400, y: 0 }, { type: 'frame', id: 'w_shop', title: 'Shop', preset: 'popup', frameId: 'w_game', x: 400, y: 200 },
      { type: 'ui', id: 'w_play', kind: 'button', frameId: 'w_menu', x: 10, y: 10 }, { type: 'ui', id: 'w_open', kind: 'button', frameId: 'w_game', x: 10, y: 10 }, { type: 'ui', id: 'w_close', kind: 'button', frameId: 'w_shop', x: 10, y: 10, back: true },
    ] });
    const { connectorIds } = await call('add_connectors', { connectors: [{ from: 'w_play', to: 'w_game' }, { from: 'w_open', to: 'w_shop' }] });
    const r = await call('check_flow', { boardId });
    expect(r).toMatchObject({ start: 'w_menu', unreachable: [], deadEnds: [], noWayBack: ['w_game', 'w_shop'] });
    expect(r.screens.find((s: Out) => s.id === 'w_shop')).toMatchObject({ kind: 'popup', back: ['w_close'] });
    await call('update_cards', { cards: [{ id: 'w_close', back: false }] });
    await call('update_connector', { id: connectorIds[0], opens: 'popup' });
    const b = await call('get_board', { boardId });
    expect(b.connectors.find((k: Out) => k.id === connectorIds[0])).toMatchObject({ opens: 'popup', arrowEnd: true });
    const again = await call('check_flow', { boardId });
    expect(again.deadEnds).toEqual(['w_shop']); expect(again.screens.find((s: Out) => s.id === 'w_shop').buttonsWithoutLink).toEqual(['w_close']);
    await expect(call('check_flow', { boardId, startFrameId: 'w_play' })).rejects.toThrow(/not a frame/);
  });
  it('routes a separate stdio agent through the bridge', async () => {
    const { w, until } = await listen();
    const c = await stdio();
    await caller(c)('update_cards', { cards: [{ id: 'hp', expr: '2000' }] });
    await until((x) => x.type === 'ops' && x.source === 'ai' && x.ops.some((o: Out) => o.id === 'hp'));
    await c.close(); w.close();
  });
  it('sees browser edits, and acknowledges them in order', async () => {
    const { w, until } = await listen();
    const { workspace } = await (await fetch(`${base}/api/workspace`)).json() as Out;
    w.send(JSON.stringify({ type: 'ops', batch: 'b1', label: 'Edit', ops: [{ t: 'card', b: 'home', id: 'v_base', v: { ...workspace.boards.home.cards.v_base, expr: '100' } }] }));
    expect(await until((x) => x.batch === 'b1')).toMatchObject({ clientId: 't1', source: 'browser' });
    const v = await call('evaluate_formulas', { boardId: 'home' });
    expect(v.values.find((x: Out) => x.name === 'game_design.final_damage').value).toBe(130);
    w.close();
  });
  it('simulates without saving', async () => {
    const v = await call('evaluate_formulas', { overrides: { base_damage: 10, nope: 1 } });
    expect(v.values.find((x: Out) => x.id === 'v_final')).toMatchObject({ value: 13, savedValue: 130 });
    expect(v.unknownOverrides).toEqual(['nope']);
    expect((await call('get_board')).cards.find((x: Out) => x.id === 'v_base').expr).toBe('100');
  });
  it('lays out, links, and rejects bad input with useful messages', async () => {
    const p = await call('align_and_layout', { boardId: 'home', action: 'row', cardIds: ['hp', 'ttk'] });
    expect(p.positions.hp.y).toBe(p.positions.ttk.y);
    expect(p.positions.ttk.x).toBeGreaterThan(p.positions.hp.x + 180);
    expect((await call('add_connectors', { connectors: [{ from: 'hp', to: 'ttk' }] })).connectorIds).toHaveLength(1);
    await expect(call('update_cards', { cards: [{ id: 'hp', text: 'x' }] })).rejects.toThrow(/has no text/);
    await expect(call('add_cards', { boardId: 'home', cards: [{ type: 'note', text: 'a', x: 5 }] })).rejects.toThrow(/both x and y/);
    await expect(call('move_board', { boardId: 'home', newParentBoardId: 'upgrades' })).rejects.toThrow(/home board/);
  });
  it('adds images by content, refusing files that are not images', async () => {
    const r = await call('add_image', { boardId: 'home', source: join(root, 'web/public/seed/seed_virus.png'), caption: 'Boss', w: 100 });
    expect(r).toMatchObject({ w: 100, h: 100, naturalWidth: 512 });
    expect(existsSync(r.imagePath)).toBe(true);
    const fake = join(dir, 'secret.png');
    writeFileSync(fake, 'password=hunter2 and more text');
    await expect(call('add_image', { boardId: 'home', source: fake })).rejects.toThrow(/supported image/);
    expect((await fetch(`${base}/api/assets/..%2F..%2Fx.png`, { method: 'PUT', body: 'x' })).status).toBe(400);
  });
  it('soft-deletes boards and reverts one change without losing later ones', async () => {
    await call('delete_board', { boardId: 'upgrades' });
    expect(readdirSync(join(dir, 'trash')).some((f) => f.endsWith('-upgrades.json'))).toBe(true);
    await call('update_cards', { cards: [{ id: 'hp', label: 'Final Boss HP' }] });
    const h = await call('list_history');
    await call('revert_snapshot', { id: h.entries.find((e: Out) => e.label === 'Deleted board').id });
    const b = await call('get_board');
    expect(b.cards.some((x: Out) => x.boardId === 'upgrades')).toBe(true);
    expect(b.cards.find((x: Out) => x.id === 'ttk').expr).toBe('=CEIL(final_boss_hp / final_damage)');
    await call('revert_snapshot', { id: h.entries.at(-1).id, mode: 'restore' });
    expect((await call('get_board')).cards.some((x: Out) => x.id === 'hp')).toBe(false);
  });
  it('picks up files edited by hand and ignores broken ones', async () => {
    const f = join(dir, 'boards/home.json');
    writeFileSync(f, '{ broken');
    await new Promise((r) => setTimeout(r, 1300));
    await expect(call('get_board')).rejects.toThrow(/boards\/home\.json/);
    const { workspace } = await (await fetch(`${base}/api/workspace`)).json() as Out;
    workspace.boards.home.cards.v_base.expr = '77';
    writeFileSync(f, JSON.stringify(workspace.boards.home));
    await new Promise((r) => setTimeout(r, 1300));
    expect((await call('get_board')).cards.find((x: Out) => x.id === 'v_base').value).toBe(77);
  }, 10000);
  it('answers preflights for allowed origins only', async () => {
    const pre = (origin: string) => fetch(`${base}/api/ops`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-private-network': 'true' } });
    const ok = await pre('https://me.github.io');
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-private-network')).toBe('true');
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://me.github.io');
    const bad = await pre('https://evil.example');
    expect(bad.status).toBe(403);
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
    expect((await fetch(`${base}/mcp`, { method: 'POST', headers: { origin: 'https://me.github.io', 'content-type': 'application/json' }, body: '{}' })).status).toBe(403);
    await expect(new Promise((ok2, no) => { const w = new WebSocket(`${base.replace('http', 'ws')}/ws`, { origin: 'https://evil.example' }); w.on('open', ok2); w.on('error', no); })).rejects.toThrow(/403/);
  });
  it.skipIf(!existsSync(join(root, 'web/dist/index.html')))('renders a screenshot with exact card positions', async () => {
    const s = await call('screenshot_board', { boardId: 'home', scale: 1 });
    expect(readFileSync(s.filePath).readUInt32BE(16)).toBe(s.width);
    expect(s.cardBounds.v_final.w).toBeGreaterThan(50);
    expect(s.base64).toBeUndefined();
  }, 40000);
});
