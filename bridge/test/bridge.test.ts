import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

const root = fileURLToPath(new URL('../../', import.meta.url));
const port = 20000 + Math.floor(Math.random() * 20000);
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'gameboard-'));
const env = { ...(process.env as Record<string, string>), GAMEBOARD_PORT: String(port), GAMEBOARD_WORKSPACE: dir, GAMEBOARD_ORIGINS: 'https://me.github.io' };
let bridge: ChildProcess;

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
    expect(tools).toHaveLength(19);
    const tree = await call('list_boards');
    expect(tree.root.children[0].slug).toBe('upgrades');
    const b = await call('get_board');
    expect(b.cards.find((x: Out) => x.id === 'v_final')).toMatchObject({ value: 65, display: '65 DMG' });
    expect(existsSync(b.cards.find((x: Out) => x.id === 'i_tcell').imagePath)).toBe(true);
    await c.close();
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
