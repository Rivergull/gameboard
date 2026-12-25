// End-to-end check of the built app in a real browser. Run after `npm run build`: npm run test:e2e
// Serves web/dist under /demo-repo/, the way GitHub Pages does, and starts a bridge on a throwaway workspace.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

// Four independent parts run side by side, each with its own server, browser and workspace. Name one to run it alone: npm run test:e2e -- mockup
const PARTS = ['main', 'split', 'mockup', 'flow'], part = process.argv[2];
if (!part) {
  const codes = await Promise.all(PARTS.map((n) => new Promise((ok) => {
    const c = spawn(process.execPath, [fileURLToPath(import.meta.url), n], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = ''; c.stdout.on('data', (d) => { out += d; }); c.on('close', (code) => { console.log(out.trimEnd()); ok(code); });
  })));
  process.exit(codes.some(Boolean) ? 1 : 0);
}
if (!PARTS.includes(part)) { console.error(`Unknown part "${part}". Use one of: ${PARTS.join(', ')}`); process.exit(1); }

const root = fileURLToPath(new URL('../../', import.meta.url));
const { chromium } = createRequire(join(root, 'bridge/package.json'))('playwright');
const shots = process.env.SHOTS;
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const pages = createServer((q, r) => {
  const p = normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname));
  const f = join(root, 'web/dist', p.replace(/^\/demo-repo\/?/, '') || 'index.html');
  if (!p.startsWith('/demo-repo') || !existsSync(f) || !statSync(f).isFile()) { r.writeHead(404).end(); return; }
  r.writeHead(200, { 'content-type': mime[extname(f)] ?? 'application/octet-stream' }).end(readFileSync(f));
});
await new Promise((ok) => pages.listen(0, '127.0.0.1', ok));
const site = `http://127.0.0.1:${pages.address().port}/demo-repo/`;
const port = 41000 + Math.floor(Math.random() * 9000), dir = mkdtempSync(join(tmpdir(), 'gb-e2e-')), bridgeUrl = `http://127.0.0.1:${port}`;
const env = { ...process.env, GAMEBOARD_PORT: String(port), GAMEBOARD_WORKSPACE: dir };

const browser = await chromium.launch();
let failures = 0, bridge;
const errors = [];
async function open(name, settings = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
  await ctx.addInitScript((s) => { delete window.showSaveFilePicker; if (!localStorage.getItem('gameboard.settings')) localStorage.setItem('gameboard.settings', JSON.stringify(s)); }, { bridgeAuto: false, bridgeUrl, ...settings });
  ctx.setDefaultTimeout(6000);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_CONNECTION_REFUSED/.test(m.text())) errors.push(`${name}: ${m.text()}`); });
  await page.goto(site);
  await page.waitForSelector('[data-card-id="v_final"]');
  await page.waitForTimeout(200);
  return page;
}
const step = async (name, fn) => {
  try { await fn(); console.log(`  ok    ${name}`); } catch (e) { failures++; console.log(`  FAIL  ${name}\n        ${String(e.message).split('\n').slice(0, 14).join('\n        ')}`); }
};
const card = (p, id) => p.locator(`#world [data-card-id="${id}"]`);
const value = (p, id) => card(p, id).getByTestId('value').innerText();
const mid = async (l) => { const b = await l.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, ...{ b } }; };
const drag = async (p, from, to, keys = []) => {
  await p.mouse.move(from.x, from.y); await p.mouse.down();
  for (const k of keys) await p.keyboard.down(k);
  await p.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 }); await p.mouse.move(to.x, to.y, { steps: 4 });
  await p.mouse.up();
  for (const k of keys) await p.keyboard.up(k);
  await p.waitForTimeout(40);
};
const shot = async (p, n) => { if (shots) await p.screenshot({ path: join(shots, `${n}.png`) }); };
const idb = (p) => p.evaluate(() => new Promise((ok) => { const r = indexedDB.open('gameboard'); r.onsuccess = () => { const q = r.result.transaction('boards').objectStore('boards').getAll(); q.onsuccess = () => { ok(Object.fromEntries(q.result.map((b) => [b.id, b]))); r.result.close(); }; }; }));
const saved = async (p) => { await p.waitForTimeout(350); return idb(p); };
/** Bare canvas well away from every card. */
const EMPTY = { x: 1180, y: 760 };
const setFormula = async (p, id, expr) => { await card(p, id).dblclick(); await p.locator('#expr').fill(expr); await p.keyboard.press('Enter'); await p.waitForTimeout(40); };

const inWindow = async (l) => { const b = await l.boundingBox(); return b.x >= 0 && b.y >= 0 && b.x + b.width <= 1440 && b.y + b.height <= 900; };
const CTRL = { modifiers: ['Control'] };

if (part === 'main') {
let p = await open('standalone');
const bar = () => p.getByTestId('selection-bar').getByRole('button', { name: 'Link', exact: true });
console.log('Canvas and cards');
await step('seed renders with a computed chain and live note', async () => {
  assert.equal(await value(p, 'v_final'), '65 DMG');
  assert.match(await card(p, 'n_live').innerText(), /65 DMG[\s\S]*16\.7 sec/);
  assert.equal(await p.evaluate(() => [...document.querySelectorAll('#world img')].every((i) => i.naturalWidth === 512)), true);
  await shot(p, '1-home');
});
await step('editing an upstream value recalculates downstream and undo restores it', async () => {
  await setFormula(p, 'v_base', '100');
  assert.equal(await value(p, 'v_final'), '130 DMG');
  await p.keyboard.press('Control+z');
  assert.equal(await value(p, 'v_final'), '65 DMG');
  await p.keyboard.press('Control+Shift+z');
  assert.equal(await value(p, 'v_final'), '130 DMG');
  await p.keyboard.press('Control+z');
});
await step('selecting a box highlights inputs blue and dependents emerald', async () => {
  await card(p, 'v_final').click();
  assert.match(await card(p, 'v_base').getAttribute('class'), /is-up/);
  await p.mouse.click(EMPTY.x, EMPTY.y);
  await card(p, 'v_base').hover();
  assert.match(await card(p, 'v_final').getAttribute('class'), /is-down/);
  await p.mouse.click(EMPTY.x, EMPTY.y);
});
let created;
await step('toolbar adds a Value Box; clicking boxes on the canvas builds the formula', async () => {
  await p.locator('[title^="Value Box"]').click();
  await p.locator('#expr').pressSequentially('=');
  created = await p.evaluate(() => document.querySelector('.card.is-selected').dataset.cardId);
  await card(p, 'v_base').click(); await card(p, 'v_mult').click();
  assert.equal(await p.locator('#expr').inputValue(), '=base_damage + damage_mult');
  await p.waitForTimeout(60); await shot(p, '2-formula');
  await p.keyboard.press('Enter');
  assert.equal(await value(p, created), '51.3');
  const b = (await saved(p)).home;
  assert.equal(Object.values(b.connectors).filter((k) => k.auto && k.to.cardId === created).length, 2);
});
await step('autocomplete offers boxes from other boards', async () => {
  await card(p, created).dblclick();
  await p.locator('#expr').fill('=upgraded'); await p.keyboard.press('Tab');
  assert.equal(await p.locator('#expr').inputValue(), '=upgrades.upgraded_rate');
  await p.keyboard.press('Enter');
  assert.equal(await value(p, created), '12');
});
await step('cycles, missing references and syntax errors show their codes', async () => {
  await setFormula(p, created, '=final_damage'); await setFormula(p, 'v_base', '=value');
  assert.equal(await value(p, 'v_final'), '#CYCLE!');
  await setFormula(p, 'v_base', '=nothing'); assert.equal(await value(p, 'v_final'), '#REF!');
  await setFormula(p, 'v_base', '=1+'); assert.equal(await value(p, 'v_base'), '#ERR');
  await setFormula(p, 'v_base', '50'); assert.equal(await value(p, 'v_final'), '65 DMG');
  await card(p, created).click(); await p.keyboard.press('Delete');
  assert.equal(await card(p, created).count(), 0);
});
await step('connected input pills and one-click starters', async () => {
  await card(p, 'v_final').dblclick();
  assert.equal(await p.locator('[data-testid=value-editor] .pill-up').count(), 2);
  await p.getByRole('button', { name: 'Base × (1 + %)' }).click();
  assert.equal(await p.locator('#expr').inputValue(), '=base_damage * (1 + damage_mult)');
  assert.match(await p.getByTestId('preview').innerText(), /115/);
  await p.keyboard.press('Escape');
  assert.equal(await value(p, 'v_final'), '65 DMG');
});
await step('dragging snaps to alignment and shows guides; Alt bypasses', async () => {
  const c = await mid(card(p, 'v_final')), z = await p.evaluate(() => Number(/scale\(([\d.]+)/.exec(document.getElementById('world').style.transform)[1]));
  await p.mouse.move(c.x, c.y); await p.mouse.down();
  await p.mouse.move(c.x + 5, c.y - 30, { steps: 3 }); await p.mouse.move(c.x + 5, c.y - 70 * z + 3, { steps: 3 });
  assert.ok(await p.locator('.guide').count() > 0, 'no guides');
  await shot(p, '3-guides'); await p.mouse.up();
  assert.equal((await saved(p)).home.cards.v_final.y, 280);
  await p.keyboard.press('Control+z');
  await drag(p, c, { x: c.x, y: c.y - 70 * z + 3 }, ['Alt']);
  assert.notEqual((await saved(p)).home.cards.v_final.y, 280);
  await p.keyboard.press('Control+z');
});
await step('images keep their proportions when resized, and stretch with Shift', async () => {
  await card(p, 'i_virus').click();
  const h = await mid(card(p, 'i_virus').locator('[data-handle=se]'));
  await drag(p, h, { x: h.x + 60, y: h.y + 10 });
  let c = (await saved(p)).home.cards.i_virus;
  assert.ok(c.w > 150 && Math.abs(c.w - c.h) <= 1, `${c.w}x${c.h}`);
  await p.keyboard.press('Control+z');
  await drag(p, h, { x: h.x + 60, y: h.y + 5 }, ['Shift']);
  c = (await saved(p)).home.cards.i_virus;
  assert.ok(c.w - c.h > 20);
  await p.keyboard.press('Control+z');
});
await step('marquee, align and group into column', async () => {
  const a = (await mid(card(p, 'i_tcell'))).b, b = (await mid(card(p, 'i_bact'))).b;
  await drag(p, { x: a.x - 12, y: a.y - 12 }, { x: b.x + b.width + 12, y: b.y + b.height - 5 });
  assert.equal(await p.locator('.card.is-selected').count(), 4);
  await shot(p, '4-multi');
  await p.getByRole('button', { name: 'Group into column' }).click();
  await p.keyboard.press('Enter');
  const home = (await saved(p)).home, col = Object.values(home.cards).find((c) => c.type === 'column' && c.id !== 'col_waves');
  assert.equal(Object.values(home.cards).filter((c) => c.columnId === col.id).length, 4);
  await p.keyboard.press('Control+z');
});
await step('columns: drag in at a position, drag out, collapse', async () => {
  await p.keyboard.press('z');
  const kid = await p.evaluate(() => document.querySelector('[data-card-id="col_waves"] [data-child]').dataset.cardId);
  const n = await mid(card(p, 'n_live')), k = (await mid(card(p, kid))).b;
  await drag(p, n, { x: k.x + 60, y: k.y + 6 });
  let h = (await saved(p)).home.cards;
  assert.deepEqual([h.n_live.columnId, h.n_live.order], ['col_waves', 1]);
  await shot(p, '5-column');
  await drag(p, { x: k.x + 60, y: k.y + 20 }, EMPTY);
  h = (await saved(p)).home.cards;
  assert.equal(h.n_live.columnId, undefined);
  await p.keyboard.press('Control+z'); await p.keyboard.press('Control+z');
  await p.getByRole('button', { name: 'Collapse column' }).click();
  assert.equal(await card(p, kid).count(), 0);
  await p.getByRole('button', { name: 'Expand column' }).click();
});
const pairs = async () => Object.values((await saved(p)).home.connectors).filter((k) => !k.auto).map((k) => `${k.from.cardId}>${k.to.cardId}`);
const picked = () => p.evaluate(() => [...document.querySelectorAll('#world .card.is-selected')].map((c) => c.dataset.cardId).sort());
await step('Ctrl, Cmd and Shift click toggle cards without selecting text or ticking to-dos', async () => {
  await p.mouse.click(EMPTY.x, EMPTY.y);
  await card(p, 'n_live').click(CTRL); await card(p, 'v_base').click({ modifiers: ['Meta'] }); await card(p, 'v_mult').click({ modifiers: ['Shift'] });
  assert.deepEqual(await picked(), ['n_live', 'v_base', 'v_mult']);
  await card(p, 'v_base').click(CTRL);
  assert.deepEqual(await picked(), ['n_live', 'v_mult']);
  await p.keyboard.down('Control'); await p.keyboard.down('Shift'); await p.keyboard.up('Shift');
  const list = card(p, 'col_waves').locator('[data-type=checklist]'), box = list.locator('input').nth(1);
  await box.click(); await p.keyboard.up('Control');
  assert.equal(await box.isChecked(), false);
  assert.ok((await picked()).includes(await list.getAttribute('data-card-id')));
  await card(p, 'n_live').dblclick(CTRL);
  assert.equal(await p.locator('#world textarea').count(), 0);
  assert.equal(await p.evaluate(() => getSelection().toString()), '');
  assert.equal(await p.evaluate(() => document.querySelector('[data-card-id=n_live]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ctrlKey: true }))), false);
  await p.mouse.click(EMPTY.x, EMPTY.y);
});
await step('no link dots; a selected card has just its four corner handles', async () => {
  await card(p, 'v_final').click();
  assert.equal(await p.locator('.anchor, [data-anchor]').count(), 0);
  assert.equal(await p.locator('[data-handle]').count(), 4);
  await shot(p, '6a-selected');
  const n = (await saved(p)).home.cards.n_live, h = async () => mid(card(p, 'n_live').locator('[data-handle=se]'));
  await card(p, 'n_live').click(); const a = await h(); await drag(p, a, { x: a.x + 50, y: a.y + 2 });
  const c = (await saved(p)).home.cards.n_live;
  assert.ok(c.w > n.w); assert.equal(c.h, n.h);
  await p.keyboard.press('Control+z'); await p.mouse.click(EMPTY.x, EMPTY.y);
});
await step('Link joins every selected card into the last one as a single undo step', async () => {
  const before = await pairs();
  for (const id of ['v_mult', 'i_virus', 'v_base', 'n_live']) await card(p, id).click(CTRL);
  await shot(p, '6b-link-button');
  await bar().click();
  const added = ['v_mult>n_live', 'i_virus>n_live', 'v_base>n_live'];
  assert.deepEqual((await pairs()).filter((x) => !before.includes(x)).sort(), [...added].sort());
  await shot(p, '6c-linked');
  await bar().click(); assert.equal((await pairs()).length, before.length + 3);
  await p.getByText('already linked').waitFor();
  await p.keyboard.press('Control+z'); assert.deepEqual((await pairs()).sort(), [...before].sort());
  await p.keyboard.press('Control+Shift+z'); assert.equal((await pairs()).length, before.length + 3);
  await p.keyboard.press('Control+z');
  // Two cards, last clicked receives: once with L, once with the Line tool.
  for (const how of ['key', 'tool']) {
    await p.mouse.click(EMPTY.x, EMPTY.y);
    await card(p, 'i_virus').click(CTRL); await card(p, 'i_bact').click(CTRL);
    if (how === 'key') await p.keyboard.press('l'); else await p.locator('[title^="Line"]').click();
    assert.deepEqual((await pairs()).filter((x) => !before.includes(x)), ['i_virus>i_bact']);
    await p.keyboard.press('Control+z');
  }
  await p.mouse.click(EMPTY.x, EMPTY.y);
});
await step('Line tool: click a card, then another; Esc backs out; restyle and label', async () => {
  const before = await pairs();
  await p.locator('[title^="Line"]').click(); await card(p, 'i_macro').click();
  await p.getByText('Now click the card').waitFor();
  await p.keyboard.press('Escape'); assert.equal(await p.locator('.conn-draft').count(), 0);
  assert.equal(await p.locator('.connecting').count(), 0);
  await p.keyboard.press('l'); await card(p, 'i_macro').click(); await card(p, 'v_final').hover(); await shot(p, '6d-pending');
  await card(p, 'v_final').click();
  assert.deepEqual((await pairs()).filter((x) => !before.includes(x)), ['i_macro>v_final']);
  await p.getByRole('button', { name: 'Elbow' }).click();
  await p.getByRole('button', { name: 'Label', exact: true }).click();
  await p.keyboard.type('boosts'); await p.keyboard.press('Enter');
  const k = Object.values((await saved(p)).home.connectors).find((x) => x.label === 'boosts');
  assert.deepEqual([k.from.cardId, k.to.cardId, k.style], ['i_macro', 'v_final', 'elbow']);
  await shot(p, '6-link');
  await p.mouse.click(EMPTY.x, EMPTY.y);
});
await step('nested boards: rename slug keeps formulas, drop into board, breadcrumbs', async () => {
  const n = await mid(card(p, 'i_macro'));
  await drag(p, n, await mid(card(p, 't_up')));
  await card(p, 't_up').dblclick();
  await p.waitForSelector('[data-card-id="v_time"]'); await p.waitForTimeout(150);
  assert.match(p.url(), /#\/board\/upgrades$/);
  assert.match(await p.locator('header nav').innerText(), /Game Design[\s\S]*Upgrades/);
  await p.getByRole('button', { name: /1 Unsorted/ }).click(); await shot(p, '7-tray');
  await drag(p, await mid(p.locator('[aria-label="Unsorted tray"] [data-card-id="i_macro"]')), { x: 700, y: 700 });
  assert.equal((await saved(p)).upgrades.cards.i_macro.unsorted, undefined);
  await p.locator('header nav').getByText('Upgrades').dblclick();
  await p.keyboard.type('Tech Tree'); await p.keyboard.press('Enter');
  await drag(p, await mid(card(p, 'i_macro')), await mid(p.locator('header nav').getByText('Game Design')));
  await p.locator('header nav').getByText('Game Design').click();
  await p.waitForSelector('[data-card-id="n_live"]');
  assert.match(await card(p, 'n_live').innerText(), /16\.7 sec/);
  assert.match((await saved(p)).home.cards.n_live.text, /tech_tree\.seconds_to_learn/);
});
await step('notes: write Markdown with an autocompleted live value', async () => {
  await p.locator('[aria-label="Close tray"]').click();
  await p.keyboard.press('z'); await p.mouse.dblclick(EMPTY.x, EMPTY.y);
  await p.keyboard.type('# Plan\n- hits {{final'); await p.keyboard.press('Enter'); await p.keyboard.type('\n\n---\n**done**');
  await shot(p, '8-note');
  await p.keyboard.press('Escape'); await p.mouse.click(EMPTY.x + 200, EMPTY.y - 330);
  const n = p.locator('#world [data-type=note]').filter({ hasText: 'Plan' });
  assert.equal(await n.locator('h1').innerText(), 'Plan'); assert.equal(await n.locator('hr').count(), 1);
  assert.match(await n.innerText(), /hits 65 DMG/);
});
await step('images from disk drop and paste; copy and paste of a formula cluster', async () => {
  const data = readFileSync(join(root, 'web/public/seed/seed_virus.png')).toString('base64');
  for (const type of ['drop', 'paste']) {
    await p.evaluate(({ data, type }) => {
      const f = new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], `${type}.png`, { type: 'image/png' }), dt = new DataTransfer();
      dt.items.add(f);
      if (type === 'drop') document.getElementById('viewport').dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: dt, clientX: 900, clientY: 700 }));
      else window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt }));
    }, { data, type });
    await p.waitForFunction((t) => [...document.querySelectorAll('#world img')].some((i) => i.alt === t), type);
  }
  assert.equal(Object.values((await saved(p)).home.cards).find((c) => c.caption === 'drop').frameless, true);
  await p.keyboard.press('Escape');
  for (const id of ['v_base', 'v_mult', 'v_final']) await card(p, id).click({ modifiers: ['Shift'] });
  await p.keyboard.press('Control+c'); await p.mouse.move(1000, 400); await p.keyboard.press('Control+v');
  const copy = Object.values((await saved(p)).home.cards).find((c) => c.key === 'final_damage_2');
  assert.equal(copy.expr, '=base_damage_2 * damage_mult_2');
});
await step('Copy AI Guide copies the skill from Help and from the Bridge dialog', async () => {
  const want = readFileSync(join(root, 'skills/gameboard/SKILL.md'), 'utf8').replace(/\r\n/g, '\n').split('\n---\n').slice(1).join('\n---\n').trim();
  for (const [name, opener] of [['help', p.getByLabel('Shortcuts')], ['bridge', p.getByTestId('bridge-badge')]]) {
    await p.evaluate(() => navigator.clipboard.writeText('empty'));
    await opener.click();
    await p.getByRole('button', { name: 'Copy AI Guide' }).click();
    await p.getByText('Copied. Paste it').waitFor();
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), want);
    if (shots) await p.screenshot({ path: join(shots, `guide-${name}.png`) });
    await p.getByRole('dialog').getByLabel('Close').click();
  }
});

await step('wheel zooms at the cursor, space-drag pans, G toggles the grid, dark mode', async () => {
  await p.mouse.click(EMPTY.x, 860); 
  const at = async () => p.evaluate(() => document.getElementById('world').style.transform);
  const a = await at(); await p.mouse.move(700, 500); await p.mouse.wheel(0, -120); await p.waitForTimeout(50);
  const b = await at(); assert.notEqual(a, b);
  await p.keyboard.down(' '); await drag(p, { x: 700, y: 500 }, { x: 760, y: 540 }); await p.keyboard.up(' ');
  assert.notEqual(await at(), b);
  await p.keyboard.press('g'); await p.keyboard.press('z');
  await p.getByRole('button', { name: 'Dark mode' }).click(); await p.waitForTimeout(100); await shot(p, '9-dark');
  await p.getByRole('button', { name: 'Light mode' }).click(); await p.keyboard.press('g');
});
let zip;
await step('backup saves, PNG exports, and data survives a reload', async () => {
  const dl = async (name) => { await p.getByRole('button', { name: 'Backup' }).click(); const [d] = await Promise.all([p.waitForEvent('download'), p.getByRole('menuitem', { name }).click()]); return d; };
  const d = await dl(/Save full backup/); assert.match(d.suggestedFilename(), /\.gcanvas\.zip$/); zip = await d.path();
  const png = readFileSync(await (await dl(/PNG/)).path()); assert.ok(png.readUInt32BE(16) > 1500);
  if (shots) (await import('node:fs')).writeFileSync(join(shots, '10-export.png'), png);
  const before = await saved(p); await p.reload(); await p.waitForSelector('[data-card-id="v_final"]');
  assert.deepEqual(await idb(p), before);
});
await step('restore: import as sub-board, then replace, each undoable', async () => {
  const restore = async (how) => {
    await p.getByRole('button', { name: 'Backup' }).click();
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.getByRole('menuitem', { name: /Restore/ }).click()]);
    await fc.setFiles({ name: 'b.gcanvas.zip', mimeType: 'application/zip', buffer: readFileSync(zip) });
    await p.getByRole('button', { name: how }).click(); await p.waitForSelector('dialog', { state: 'detached' });
  };
  await restore(/Import as new/); assert.equal(Object.keys(await saved(p)).length, 4);
  await restore(/Replace workspace/); assert.equal(Object.keys(await saved(p)).length, 2);
  await p.keyboard.press('Control+z'); assert.equal(Object.keys(await saved(p)).length, 4);
  await p.keyboard.press('Control+z'); assert.equal(Object.keys(await saved(p)).length, 2);
});

console.log('Local AI Bridge');
bridge = spawn(process.execPath, [join(root, 'bridge/dist/index.mjs')], { env, stdio: 'ignore' });
for (let i = 0; i < 100 && !(await fetch(`${bridgeUrl}/api/health`).then((r) => r.ok, () => false)); i++) await new Promise((r) => setTimeout(r, 100));
const remote = async () => (await (await fetch(`${bridgeUrl}/api/workspace`)).json()).workspace;
const ai = async (ops, label) => { const r = await fetch(`${bridgeUrl}/api/ops`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ops, label, source: 'ai' }) }); assert.ok(r.ok, await r.text()); };
const connect = async (q) => { await q.getByTestId('bridge-badge').click(); await q.getByRole('button', { name: 'Connect', exact: true }).click(); };
await step('a bridge from before screen frames is refused with an explanation', async () => {
  await p.route('**/api/workspace', async (r) => { const { format, ...old } = await (await r.fetch()).json(); assert.ok(format >= 2); await r.fulfill({ json: old, headers: { 'access-control-allow-origin': '*' } }); });
  await connect(p); await p.getByText(/bridge is older than this app/).waitFor(); await p.waitForTimeout(300);
  assert.match(await p.getByTestId('bridge-badge').innerText(), /Offline/); await p.unroute('**/api/workspace'); await p.keyboard.press('Escape');
});
await step('diverged versions prompt; pushing sends boards and images', async () => {
  await connect(p);
  await p.getByText('Two versions of this workspace').waitFor(); await shot(p, '11-conflict');
  await p.getByRole('button', { name: /this browser’s version/ }).click();
  await p.getByText('Local AI Bridge: Connected').waitFor(); await p.waitForTimeout(700);
  const w = await remote();
  assert.ok(Object.values(w.boards.home.cards).some((c) => c.key === 'final_damage_2'));
  for (const a of Object.values(w.manifest.assets)) assert.ok(existsSync(join(dir, 'assets', `${a.id}.${a.ext}`)), a.name);
});
let q;
await step('an untouched browser takes the folder version without asking', async () => {
  q = await open('second'); await connect(q);
  await q.getByText('Local AI Bridge: Connected').waitFor(); await q.waitForFunction(() => [...document.querySelectorAll('#world img')].some((i) => i.alt === 'drop' && i.naturalWidth));
});
await step('AI edits appear live with a pulse, in history, and revert with one click', async () => {
  const w = await remote();
  await ai([{ t: 'card', b: 'home', id: 'v_base', v: { ...w.boards.home.cards.v_base, expr: '80' } }], 'Raised base damage');
  for (const x of [p, q]) await x.waitForFunction(() => document.querySelector('[data-card-id="v_final"] [data-testid=value]').textContent === '104 DMG');
  assert.ok(await card(p, 'v_base').locator('.ai-pulse').count());
  await p.getByRole('button', { name: 'History' }).click(); await p.getByText('Raised base damage').waitFor(); await p.waitForTimeout(350); await shot(p, '12-ai');
  await p.locator('li').filter({ hasText: 'Raised base damage' }).getByRole('button', { name: 'Revert' }).click();
  await q.waitForFunction(() => document.querySelector('[data-card-id="v_final"] [data-testid=value]').textContent === '65 DMG');
  await p.getByRole('button', { name: 'Close history' }).click();
});
await step('split view follows AI edits in both panes; capture mode stays single', async () => {
  await q.keyboard.press('Alt+s'); await q.waitForSelector('[data-pane="1"] [data-card-id="v_time"]');
  const k = Object.values((await remote()).boards.upgrades.cards).find((c) => c.key === 'learning_rate');
  await ai([{ t: 'card', b: 'upgrades', id: k.id, v: { ...k, expr: '20' } }], 'Faster learning');
  await q.waitForFunction(() => ['0', '1'].every((n) => /8\.3 sec/.test(document.querySelector(`[data-pane="${n}"]`).innerText)));
  await ai([{ t: 'card', b: 'upgrades', id: k.id, v: k }], 'Back');
  const c = await q.context().newPage(); await c.goto(`${bridgeUrl}/?capture=1&board=home`); await c.waitForFunction(() => window.__capture);
  assert.equal(await c.locator('.viewport').count(), 1); assert.equal(await c.locator('[data-pane]').count(), 0); assert.equal(await c.evaluate(() => window.__capture.error), undefined); await c.close();
  await q.getByRole('button', { name: 'Split view' }).click();
});
await step('two tabs and an AI editing at once all converge', async () => {
  const w = await remote();
  await Promise.all([
    (async () => { await card(p, 'v_mult').click(); for (let i = 0; i < 25; i++) await p.keyboard.press('ArrowDown'); })(),
    (async () => { await card(q, 'n_intro').click(); for (let i = 0; i < 25; i++) await q.keyboard.press('ArrowRight'); })(),
    (async () => { for (let i = 0; i < 15; i++) await ai([{ t: 'card', b: 'home', id: 'v_base', v: { ...w.boards.home.cards.v_base, expr: String(50 + i) } }], 'tick'); })(),
  ]);
  await p.waitForTimeout(1500);
  const r = (await remote()).boards, a = await saved(p), b = await saved(q);
  assert.deepEqual(a.home.cards, r.home.cards); assert.deepEqual(b.home.cards, r.home.cards);
  assert.equal(r.home.cards.v_base.expr, '64');
});
await step('losing the bridge keeps working offline, and offline edits push on reconnect', async () => {
  bridge.kill(); await p.getByText('Browser Offline Mode').or(p.getByText('Connecting to bridge…')).first().waitFor();
  await setFormula(p, 'v_mult', '2');
  bridge = spawn(process.execPath, [join(root, 'bridge/dist/index.mjs')], { env, stdio: 'ignore' });
  await p.getByText('Local AI Bridge: Connected').waitFor({ timeout: 15000 }); await p.waitForTimeout(600);
  assert.equal((await remote()).boards.home.cards.v_mult.expr, '2');
});
}

if (part === 'split') {
console.log('Colour droplet and split view');
const swatches = (q) => q.getByTestId('color-menu').getByRole('menuitemradio');
const w = await open('split');
await step('the droplet shows the colour, opens the palette, applies and closes', async () => {
  await card(w, 'n_live').click();
  const drop = w.getByTestId('color-drop'), fill = () => drop.locator('svg').getAttribute('fill');
  assert.equal(await drop.count(), 1); assert.equal(await fill(), 'var(--tint-yellow)'); assert.equal(await swatches(w).count(), 0);
  await shot(w, '20-drop-closed');
  await drop.click(); assert.equal(await swatches(w).count(), 11);
  assert.equal(await w.getByTestId('color-menu').locator('[aria-checked=true]').getAttribute('aria-label'), 'yellow');
  assert.ok(await inWindow(w.getByTestId('color-menu'))); await w.waitForTimeout(80); await shot(w, '21-drop-open');
  await w.keyboard.press('Escape'); assert.equal(await swatches(w).count(), 0); assert.equal(await drop.count(), 1);
  await drop.click(); await w.getByRole('menuitemradio', { name: 'teal' }).click();
  assert.equal(await swatches(w).count(), 0); assert.equal(await fill(), 'var(--tint-teal)');
  assert.equal((await saved(w)).home.cards.n_live.color, 'teal');
  await drop.click(); await w.mouse.click(EMPTY.x, EMPTY.y); assert.equal(await swatches(w).count(), 0);
  // Near the top the toolbar sits under the card, and the palette opens away from it.
  await card(w, 'n_intro').click(); await drop.click(); assert.ok(await inWindow(w.getByTestId('color-menu')));
  assert.ok((await w.getByTestId('color-menu').boundingBox()).y > (await drop.boundingBox()).y); await w.waitForTimeout(80); await shot(w, '22-drop-below');
  await w.keyboard.press('Escape');
});
await step('the droplet colours a whole selection, boards included, as one undo step', async () => {
  await w.mouse.click(EMPTY.x, EMPTY.y);
  for (const id of ['v_base', 'v_mult', 't_up', 'i_virus']) await card(w, id).click(CTRL);
  await w.getByTestId('color-drop').click(); await w.waitForTimeout(80); await shot(w, '23-drop-multi');
  await w.getByRole('menuitemradio', { name: 'pink' }).click();
  let d = await saved(w); assert.deepEqual([d.home.cards.v_base.color, d.home.cards.v_mult.color, d.upgrades.color], ['pink', 'pink', 'pink']);
  await w.keyboard.press('Control+z');
  d = await saved(w); assert.equal(d.home.cards.v_base.color, undefined); assert.equal(d.upgrades.color, 'lime');
  await w.mouse.click(EMPTY.x, EMPTY.y);
});
const pane = (n) => w.locator(`[data-pane="${n}"]`), at = (n, id) => pane(n).locator(`.world [data-card-id="${id}"]`), val = (n, id) => at(n, id).getByTestId('value').innerText();
const cam = (n) => pane(n).locator('.world').evaluate((e) => e.style.transform), activePane = () => w.locator('[data-active=true]').getAttribute('data-pane');
const pick = async (n, title) => { await pane(n).getByTestId('board-picker').click(); await pane(n).getByRole('menuitemradio', { name: title }).click(); await w.waitForTimeout(120); };
const keyOf = async (key) => Object.values((await saved(w)).upgrades.cards).find((c) => c.key === key).id;
const rate = await keyOf('learning_rate'), need = await keyOf('learning_needed');
await step('Alt+S opens two boards side by side, each with its own camera', async () => {
  await w.keyboard.press('Alt+s'); await w.waitForTimeout(200);
  assert.equal(await w.locator('[data-pane]').count(), 2);
  await at(0, 'v_final').waitFor(); await at(1, 'v_time').waitFor();
  await shot(w, '24-split');
  const [a, b] = [await cam(0), await cam(1)], r = await pane(1).boundingBox();
  await w.mouse.move(r.x + 300, 600); await w.mouse.wheel(0, -240); await w.waitForTimeout(60);
  assert.equal(await cam(0), a); assert.notEqual(await cam(1), b); assert.equal(await activePane(), '0');
  await w.keyboard.press('z'); assert.notEqual(await cam(1), b);
  await w.mouse.click(r.x + 300, 780); assert.equal(await activePane(), '1'); assert.match(w.url(), /upgrades$/);
  await w.keyboard.press('z'); assert.equal(await cam(1), b); assert.equal(await cam(0), a);
});
await step('formulas and notes update across panes; clicking a box in the other pane inserts it', async () => {
  await at(1, rate).dblclick(); await w.locator('#expr').fill('20'); await shot(w, '25-split-formula'); await w.keyboard.press('Enter');
  assert.equal(await val(1, 'v_time'), '8.3 sec'); assert.match(await at(0, 'n_live').innerText(), /8\.3 sec/);
  await w.keyboard.press('Control+z'); assert.match(await at(0, 'n_live').innerText(), /16\.7 sec/);
  await at(0, 'v_base').dblclick(); await w.locator('#expr').fill('='); await at(1, need).click();
  assert.equal(await w.locator('#expr').inputValue(), '=upgrades.learning_needed'); assert.equal(await activePane(), '0');
  await w.keyboard.press('Enter'); assert.equal(await val(0, 'v_final'), '260 DMG'); await w.keyboard.press('Control+z');
});
await step('moving to the other pane saves the note or formula being edited', async () => {
  await at(0, 'n_intro').dblclick(); await w.keyboard.type(' Extra.'); await at(1, 'v_time').click();
  assert.equal(await w.locator('.world textarea').count(), 0); assert.match((await saved(w)).home.cards.n_intro.text, /Extra\.$/);
  await w.keyboard.press('Control+z');
  await at(0, 'v_base').dblclick(); await w.locator('#expr').fill('60'); await at(1, 'v_time').click();
  assert.equal(await val(0, 'v_final'), '78 DMG'); await w.keyboard.press('Control+z');
});
await step('selection, copy and paste, linking and Delete follow the active pane', async () => {
  await at(0, 'v_base').click(); await at(0, 'v_mult').click(CTRL); await at(1, 'v_time').click();
  assert.equal(await pane(0).locator('.is-selected').count(), 2); assert.equal(await pane(1).locator('.is-selected').count(), 1);
  await at(0, 'v_base').click(); await at(0, 'v_mult').click(CTRL); await at(0, 'v_mult').click(CTRL); await at(0, 'v_mult').click(CTRL); await w.keyboard.press('Control+c');
  const n = Object.keys((await saved(w)).upgrades.cards).length, r = await pane(1).boundingBox();
  await w.mouse.click(r.x + 300, 780); await w.keyboard.press('Control+v');
  let u = (await saved(w)).upgrades; assert.equal(Object.keys(u.cards).length, n + 2);
  const k = Object.keys(u.connectors).length; await w.keyboard.press('l'); u = (await saved(w)).upgrades; assert.equal(Object.keys(u.connectors).length, k + 1);
  await w.keyboard.press('Delete'); assert.equal(Object.keys((await saved(w)).upgrades.cards).length, n); assert.ok((await saved(w)).home.cards.v_base);
});
await step('dragging a card into the other pane moves it to that board', async () => {
  const from = await mid(at(0, 'i_macro')), r = await pane(1).boundingBox();
  await w.mouse.move(from.x, from.y); await w.mouse.down(); await w.mouse.move(from.x + 40, from.y, { steps: 3 }); await w.mouse.move(r.x + 380, 740, { steps: 5 }); await shot(w, '26-split-drag'); await w.mouse.up();
  const d = await saved(w); assert.equal(d.home.cards.i_macro, undefined); assert.ok(d.upgrades.cards.i_macro && !d.upgrades.cards.i_macro.unsorted);
  const c = await mid(at(1, 'i_macro')); assert.ok(Math.abs(c.x - r.x - 380) < 15 && Math.abs(c.y - 740) < 15, JSON.stringify(c)); assert.equal(await activePane(), '1');
  await w.keyboard.press('Control+z');
});
await step('the same board in both panes stays in step with separate selections', async () => {
  await pick(1, 'Game Design'); await at(1, 'v_final').waitFor();
  await at(0, 'v_mult').click(); const v = await cam(1), place = (n) => at(n, 'v_mult').evaluate((e) => e.style.transform), old = await place(1);
  await w.keyboard.press('Shift+ArrowDown');
  assert.notEqual(await place(1), old); assert.equal(await place(1), await place(0));
  assert.equal(await cam(1), v); assert.equal(await pane(1).locator('.is-selected').count(), 0);
  await w.keyboard.press('Control+z'); await pick(1, 'Upgrades');
});
await step('divider drags, clamps and resets; swap, reload and close', async () => {
  const width = async () => Math.round((await pane(0).boundingBox()).width), d = w.getByTestId('divider');
  assert.equal(await width(), 720);
  await drag(w, await mid(d), { x: 900, y: 500 }); assert.equal(await width(), 900);
  await drag(w, await mid(d), { x: 60, y: 500 }); assert.equal(await width(), 360);
  await w.mouse.click(200, 820); await w.keyboard.press('z');
  await at(0, 'v_base').click(); await at(0, 'v_mult').click(CTRL); await w.waitForTimeout(60); assert.ok(await inWindow(w.getByTestId('selection-bar'))); await shot(w, '27-split-narrow');
  await d.dblclick(); assert.equal(await width(), 720);
  await pane(0).getByRole('button', { name: 'Swap panes' }).click(); assert.equal((await pane(0).boundingBox()).x, 720);
  await w.waitForTimeout(120); assert.ok((await at(1, need).boundingBox()).x > 84);
  for (const x of await pane(1).locator('.world > .card').all()) assert.ok((await x.boundingBox()).x >= 84, 'card under the toolbar');
  await at(0, 'v_final').click(); await w.waitForTimeout(60); await shot(w, '28-split-swapped');
  await w.waitForTimeout(300); await w.reload(); await w.waitForSelector('[data-pane="1"] [data-card-id]');
  const right = w.locator('[data-pane]').filter({ has: w.locator('[data-card-id="v_final"]') }); assert.equal((await right.boundingBox()).x, 720);
  await right.getByRole('button', { name: 'Close pane' }).click(); await w.waitForTimeout(150);
  assert.equal(await w.locator('[data-pane]').count(), 1); assert.match(w.url(), /upgrades$/); await shot(w, '29-closed');
  await w.getByRole('button', { name: 'Split view' }).click(); await w.waitForTimeout(150); await w.getByRole('button', { name: 'Dark mode' }).click();
  await w.locator('[data-active=true] [data-card-id="v_time"]').click(); await w.getByTestId('color-drop').click(); await w.waitForTimeout(150); await shot(w, '30-split-dark');
  await w.keyboard.press('Escape'); await w.locator('[data-active=true]').getByTestId('board-picker').click(); await shot(w, '31-picker');
});
await w.context().close();
}

if (part === 'mockup') {
console.log('Screen frames and UI elements');
const m = await open('mockup');
const cards = async () => (await saved(m)).home.cards, only = async (f) => Object.values(await cards()).filter(f);
const add = async (key, name) => { await m.keyboard.press(key); await m.getByTestId('tool-menu').getByRole('menuitem', { name }).click(); await m.waitForTimeout(80); return m.evaluate(() => document.querySelector('.card.is-selected').dataset.cardId); };
const bare = async () => { await m.keyboard.press('Escape'); await m.keyboard.press('Escape'); };
const arrange = async (name) => { await m.getByRole('button', { name: 'Arrange' }).click(); await m.getByTestId('arrange-menu').getByRole('menuitem', { name }).click(); await m.keyboard.press('Escape'); };
const zOf = (id) => card(m, id).evaluate((e) => Number(e.style.zIndex));
let scr, panel, gauge, btn;
await step('F offers screen sizes; the new screen is placed clear of the board and comes into view', async () => {
  await m.keyboard.press('f'); await shot(m, '32-frame-menu'); assert.ok(await inWindow(m.getByTestId('tool-menu')));
  await m.keyboard.press('Escape'); assert.equal(await m.getByTestId('tool-menu').count(), 0);
  scr = await add('f', /Desktop 16:9/);
  const c = (await cards())[scr]; assert.deepEqual([c.type, c.w, c.h, c.frameId], ['frame', 1280, 720, undefined]);
  assert.ok(await inWindow(card(m, scr)));
});
await step('UI elements land in the selected screen and join it', async () => {
  panel = await add('u', 'Panel'); await card(m, scr).locator('.frame-label').click(); btn = await add('u', 'Button'); gauge = await add('u', 'Progress bar');
  const c = await cards(); for (const id of [panel, btn, gauge]) assert.equal(c[id].frameId, scr);
  await shot(m, '33-elements');
});
await step('a bar binds to Value Boxes by typing and by clicking one', async () => {
  await card(m, gauge).dblclick(); const ed = m.getByTestId('ui-editor');
  await ed.getByLabel('Current').fill('base_d'); await m.waitForTimeout(40); await m.keyboard.press('Tab'); assert.equal(await ed.getByLabel('Current').inputValue(), 'base_damage');
  await ed.getByLabel('Maximum').fill('200'); await ed.getByLabel('Text on the bar').click(); await m.keyboard.press('z');
  await ed.getByLabel('Text on the bar').fill('{{base'); await m.waitForTimeout(40); await shot(m, '34-bar-editor'); await m.keyboard.press('Enter'); await ed.getByLabel('Text on the bar').pressSequentially(' HP');
  assert.match(await ed.getByTestId('ui-preview').innerText(), /25% full.*50 HP/); await m.keyboard.press('Enter'); assert.equal(await ed.count(), 0);
  const fill = () => card(m, gauge).locator('[data-fill]').getAttribute('data-fill'); assert.equal(await fill(), '25');
  await bare(); await m.keyboard.press('z'); await m.waitForTimeout(60);
  await card(m, gauge).dblclick(); await ed.getByLabel('Maximum').fill(''); await card(m, 'v_final').click(); assert.equal(await ed.getByLabel('Maximum').inputValue(), 'final_damage');
  await m.keyboard.press('Enter'); assert.equal(await fill(), '76.9'); assert.match(await card(m, gauge).innerText(), /50 HP/);
  await setFormula(m, 'v_base', '20'); assert.match(await card(m, gauge).innerText(), /20 HP/); await m.keyboard.press('Control+z');
});
await step('Escape in the editor puts everything back; a button greys out from a formula', async () => {
  const before = (await cards())[btn]; await card(m, btn).dblclick(); const ed = m.getByTestId('ui-editor');
  await ed.getByLabel('Text', { exact: true }).first().fill('Buy {{base_damage}}'); await ed.getByLabel('Width').fill('300'); await m.keyboard.press('Escape'); assert.deepEqual((await cards())[btn], before);
  await card(m, btn).dblclick(); await ed.getByLabel('Greyed out when').fill('base_damage < 60'); await m.keyboard.press('Enter');
  assert.equal(await card(m, btn).locator('[data-disabled]').count(), 1);
});
await step('layers: a panel goes behind and stays there when dragged; shortcuts restack', async () => {
  const at = async (id) => mid(card(m, id));
  await card(m, scr).locator('.frame-label').click(); await card(m, scr).locator('.frame-label').click(); await m.evaluate(() => 0);
  await m.keyboard.press('Escape'); const p = await at(panel);
  await m.mouse.click(p.b.x + 6, p.b.y + 6); await m.keyboard.press(']'); assert.ok(await zOf(panel) > await zOf(gauge));
  await m.keyboard.press('['); assert.ok(await zOf(panel) < await zOf(btn));
  await drag(m, { x: p.b.x + 6, y: p.b.y + 6 }, { x: p.b.x + 16, y: p.b.y + 16 }); assert.ok(await zOf(panel) < await zOf(btn), 'raised over the button');
  await arrange(/Bring forward/); await m.keyboard.press('Control+z'); assert.ok(await zOf(panel) < await zOf(btn));
});
await step('groups select and move together, and a double-click reaches one card', async () => {
  await bare(); await card(m, btn).click(); await card(m, gauge).click(CTRL); await m.keyboard.press('Control+g');
  const c = await cards(); assert.ok(c[btn].groupId && c[btn].groupId === c[gauge].groupId);
  await bare(); await card(m, btn).click(); await m.waitForTimeout(60); assert.equal(await m.locator('.is-selected').count(), 2); await shot(m, '35-group');
  const a = await mid(card(m, btn)); await drag(m, a, { x: a.x + 60, y: a.y + 40 }, ['Alt']);
  const n = await cards(); assert.deepEqual([n[btn].x - c[btn].x, n[btn].y - c[btn].y], [n[gauge].x - c[gauge].x, n[gauge].y - c[gauge].y]); assert.ok(n[btn].x > c[btn].x);
  await m.waitForTimeout(500); await card(m, btn).dblclick(); assert.equal(await m.locator('.is-selected').count(), 1); assert.equal(await m.getByTestId('ui-editor').count(), 0);
  await bare(); await card(m, btn).click(); await m.keyboard.press('Control+Shift+g'); assert.equal((await cards())[btn].groupId, undefined);
});
await step('a locked card cannot be moved, deleted or edited, and lets a selection start on it', async () => {
  await bare(); const p = await mid(card(m, panel)), on = { x: p.b.x + 5, y: p.b.y + 5 };
  await m.mouse.click(on.x, on.y); await m.keyboard.press('Control+Shift+L'); const c = (await cards())[panel]; assert.equal(c.locked, true); await m.waitForTimeout(60); await shot(m, '36-locked');
  await m.keyboard.press('Delete'); await m.keyboard.press('ArrowRight'); await drag(m, on, { x: on.x + 40, y: on.y + 40 }); assert.deepEqual((await cards())[panel], c);
  const all = await Promise.all([btn, gauge].map((i) => mid(card(m, i)))), far = { x: Math.max(...all.map((q) => q.x)), y: Math.max(...all.map((q) => q.y)) };
  await drag(m, on, far); assert.ok(await m.locator('.is-selected').count() >= 1); assert.equal(await card(m, panel).evaluate((e) => e.classList.contains('is-selected')), false);
  await bare(); await m.mouse.click(on.x, on.y); await m.getByRole('button', { name: 'Unlock' }).click(); assert.equal((await cards())[panel].locked, undefined);
});
await step('cards are clipped at the screen edge, and leave when dragged out', async () => {
  await bare(); const f = await card(m, scr).boundingBox(), b = await mid(card(m, gauge));
  await drag(m, b, { x: f.x + f.width - 8, y: f.y + 60 }, ['Alt']); assert.equal((await cards())[gauge].frameId, scr);
  assert.ok(await card(m, gauge).evaluate((e) => /inset/.test(e.firstElementChild.style.clipPath))); await bare(); await shot(m, '37-clipped');
  assert.notEqual(await m.evaluate(([x, y]) => document.elementFromPoint(x, y).closest('[data-card-id]')?.dataset.cardId, [f.x + f.width + 6, f.y + 60]), gauge);
  await m.keyboard.press('Control+z'); assert.equal(await card(m, gauge).evaluate((e) => e.firstElementChild.style.clipPath), '');
  const q = await mid(card(m, btn)); await drag(m, q, { x: q.x, y: f.y + f.height + 40 }, ['Alt']); assert.equal((await cards())[btn].frameId, undefined);
  await m.keyboard.press('Control+z'); assert.equal((await cards())[btn].frameId, scr);
});
await step('a screen moves, duplicates, deletes and undoes with its contents', async () => {
  await bare(); await card(m, scr).locator('.frame-label').click(); const c = await cards(); await m.keyboard.press('Shift+ArrowDown');
  let n = await cards(); for (const id of [scr, panel, btn, gauge]) assert.equal(n[id].y - c[id].y, 10);
  await m.keyboard.press('Control+d'); const frames = await only((k) => k.type === 'frame'); assert.equal(frames.length, 2); assert.equal(frames[1].x - frames[0].x, 1360);
  assert.equal((await only((k) => k.frameId === frames.find((k) => k.id !== scr).id)).length, 3);
  await m.keyboard.press('Delete'); assert.equal((await only((k) => k.type === 'ui')).length, 3); await m.keyboard.press('Control+z'); assert.equal((await only((k) => k.type === 'ui')).length, 6); await m.keyboard.press('Delete');
});
await step('popup on a screen, safe area, size presets, and links between screens', async () => {
  await bare(); await card(m, scr).locator('.frame-label').click(); const pop = await add('f', /Popup/);
  assert.equal((await cards())[pop].frameId, scr); const ok = await add('u', 'Button'); assert.equal((await cards())[ok].frameId, pop);
  assert.ok(await zOf(ok) > await zOf(pop) && await zOf(pop) > await zOf(gauge));
  await card(m, scr).locator('.frame-label').click(); await m.waitForTimeout(60); await m.getByRole('button', { name: 'Show safe area' }).click(); await m.getByRole('button', { name: 'Screen size' }).click(); await shot(m, '38-popup');
  await m.getByRole('menuitemradio', { name: /Full HD/ }).click(); const c = (await cards())[scr]; assert.deepEqual([c.w, c.h, c.safeArea], [1920, 1080, true]);
  await m.keyboard.press('Control+z'); await bare(); await m.getByRole('button', { name: 'Dark mode' }).click(); await m.waitForTimeout(150); await shot(m, '39-dark');
});
await step('dragging from the toolbar menu drops onto a screen, scaled up on a large one', async () => {
  await m.keyboard.press('u'); const it = await mid(m.getByTestId('tool-menu').getByRole('menuitem', { name: 'Badge' })), f = await card(m, scr).boundingBox();
  await drag(m, it, { x: f.x + 60, y: f.y + 40 }); const b = (await only((k) => k.kind === 'badge'))[0]; assert.equal(b.frameId, scr); assert.equal(await m.getByTestId('tool-menu').count(), 0);
});
await step('split view: a bar on one board binds to a Value Box clicked in the other pane', async () => {
  await bare(); const [pop] = await only((k) => k.type === 'frame' && k.frameId === scr); await card(m, pop.id).click({ position: { x: 6, y: 6 } }); await m.keyboard.press('Delete');
  await bare(); await m.keyboard.press('Alt+s'); await m.waitForTimeout(200); const left = m.locator(`[data-pane="0"] [data-card-id="${gauge}"]`);
  await left.dblclick(); await left.dblclick(); await m.getByTestId('ui-editor').getByLabel('Maximum').fill('');
  await m.locator('[data-pane="1"] .card[data-type=value]').first().click(); assert.match(await m.getByTestId('ui-editor').getByLabel('Maximum').inputValue(), /^upgrades\./); await shot(m, '41-split-bind'); await m.keyboard.press('Escape');
});
await m.context().close();
}

if (part === 'flow') {
console.log('Play mode');
const m = await open('flow');
const cards = async () => (await saved(m)).home.cards, bare = async () => { await m.keyboard.press('Escape'); await m.keyboard.press('Escape'); };
const add = async (key, name) => { await m.keyboard.press(key); await m.getByTestId('tool-menu').getByRole('menuitem', { name }).click(); await m.waitForTimeout(80); return m.evaluate(() => document.querySelector('.card.is-selected').dataset.cardId); };
const pick = async (id) => { await bare(); await card(m, id).locator('.frame-label').click(); };
const rename = async (name) => { await m.getByRole('button', { name: 'Rename' }).click(); await m.keyboard.type(name); await m.keyboard.press('Enter'); await m.waitForTimeout(40); };
const onClick = async (name) => { await m.getByTestId('selection-bar').getByRole('button', { name: 'On click', exact: true }).click(); await m.getByTestId('click-menu').getByRole('menuitemradio', { name }).click(); await m.waitForTimeout(40); };
const stage = async () => { const s = m.getByTestId('stage'); return [await s.getAttribute('data-screen'), await s.getAttribute('data-popups')]; };
const hot = (id) => m.locator(`[data-hot="${id}"]`);
let menu, play, game, shop, close, buy, alert, ok;
await step('screens are linked from the On click menu, with arrows to show it', async () => {
  menu = await add('f', /Desktop/); await rename('Menu'); play = await add('u', 'Button');
  await pick(menu); await m.keyboard.press('Control+d'); game = await m.evaluate(() => document.querySelector('.card.is-selected').dataset.cardId); await rename('Game');
  buy = Object.values(await cards()).find((c) => c.frameId === game).id;
  shop = await add('f', /Popup/); await rename('Shop'); close = await add('u', 'Button');
  await bare(); await m.keyboard.press('z'); await m.waitForTimeout(60);
  await card(m, play).click(); await m.getByRole('button', { name: 'On click', exact: true }).click(); await shot(m, '60-click-menu'); assert.ok(await inWindow(m.getByTestId('click-menu'))); await m.keyboard.press('Escape');
  await onClick(/^Game/);
  await bare(); await card(m, close).click(); await onClick(/Go back/); assert.equal((await cards())[close].back, true);
  const k = Object.values((await saved(m)).home.connectors).filter((x) => x.from.cardId === play); assert.deepEqual(k.map((x) => [x.to.cardId, x.arrowEnd]), [[game, true]]);
});
await step('clicking moves between screens; Back, Restart and Esc work, and the board is untouched', async () => {
  await pick(menu); const before = await cards(); await m.keyboard.press('p'); assert.deepEqual(await stage(), [menu, '']); await shot(m, '61-play');
  assert.match(await m.getByTestId('play-title').innerText(), /Menu/); const b = await m.getByTestId('stage').boundingBox(); assert.ok(b.width <= 1280 && b.y >= 52 && Math.abs(b.width / b.height - 16 / 9) < 0.01);
  await hot(play).click(); assert.equal((await stage())[0], game);
  await m.keyboard.press('Backspace'); assert.equal((await stage())[0], menu); assert.ok(await m.getByRole('button', { name: 'Back', exact: true }).isDisabled());
  await hot(play).focus(); await m.keyboard.press('Enter'); assert.equal((await stage())[0], game); await m.keyboard.press('r'); assert.equal((await stage())[0], menu);
  await m.keyboard.press('Delete'); await m.keyboard.press('n'); await m.keyboard.press('Control+z');
  await m.keyboard.press('Escape'); assert.equal(await m.getByTestId('player').count(), 0); assert.deepEqual(await cards(), before);
});
await step('a popup drawn on a screen stays hidden until its button opens it, and closes again', async () => {
  // Move the popup aside so that the button under it can be reached.
  await bare(); await card(m, shop).click({ position: { x: 8, y: 8 } }); await m.keyboard.press('Shift+ArrowUp'); await card(m, shop).click({ position: { x: 8, y: 8 } });
  const f = await card(m, shop).boundingBox(); await drag(m, { x: f.x + 8, y: f.y + 8 }, { x: f.x + 8, y: f.y - 82 }, ['Alt']);
  await bare(); await card(m, buy).click(); await onClick(/Shop/);
  await pick(menu); await m.keyboard.press('p'); await hot(play).click(); assert.deepEqual(await stage(), [game, '']); assert.equal(await m.locator(`.play-cards [data-card-id="${shop}"]`).count(), 0);
  await hot(buy).click(); assert.deepEqual(await stage(), [game, shop]); await shot(m, '62-popup');
  await hot(close).click(); assert.deepEqual(await stage(), [game, '']);
  await hot(buy).click(); await m.mouse.click(120, 860); assert.deepEqual(await stage(), [game, '']);
  await m.keyboard.press('Backspace'); assert.equal((await stage())[0], menu, 'Back reopened the popup'); await m.keyboard.press('Escape');
});
await step('a greyed-out button does nothing and says why, until the numbers allow it', async () => {
  await bare(); await card(m, play).dblclick(); await m.getByTestId('ui-editor').getByLabel('Greyed out when').fill('base_damage < 60'); await m.keyboard.press('Enter');
  await pick(menu); await m.keyboard.press('p'); await m.locator(`[data-off="${play}"]`).click(); assert.equal((await stage())[0], menu); assert.match(await m.getByTestId('play-title').innerText(), /Greyed out while base_damage < 60/); await m.keyboard.press('Escape');
  await setFormula(m, 'v_base', '80'); await pick(menu); await m.keyboard.press('p'); await hot(play).click(); assert.equal((await stage())[0], game); await m.keyboard.press('Escape');
});
await step('a small separate screen opens over the current one, or as a screen when told to', async () => {
  await bare(); alert = await add('f', /Popup/); await rename('Alert'); ok = await add('u', 'Button'); await onClick(/Go back/);
  await bare(); await m.keyboard.press('z'); await m.waitForTimeout(60); await card(m, play).click(); await onClick(/^Alert/);
  await m.keyboard.press('p'); await hot(play).click(); assert.deepEqual(await stage(), [menu, alert]); await shot(m, '63-overlay');
  await hot(ok).click(); assert.deepEqual(await stage(), [menu, '']); await m.keyboard.press('h'); await shot(m, '64-areas'); await m.keyboard.press('Escape');
  const id = Object.values((await saved(m)).home.connectors).find((k) => k.from.cardId === play).id;
  const p1 = await m.evaluate((i) => { const p = document.querySelector(`[data-conn-id="${i}"] .conn-hit`), l = p.getTotalLength(), q = p.getPointAtLength(l * 0.6), t = p.getScreenCTM(); return { x: q.x * t.a + t.e, y: q.y * t.d + t.f }; }, id);
  await bare(); await m.mouse.click(p1.x, p1.y); await shot(m, '65-link-tools'); await m.getByRole('button', { name: /Opens as a popup/ }).click();
  await pick(menu); await m.keyboard.press('p'); await hot(play).click(); assert.deepEqual(await stage(), [alert, '']); await m.keyboard.press('Escape');
});
await step('a screen that leads nowhere is called a dead end; Play is one undo-free button', async () => {
  await bare(); const end = await add('f', /Phone portrait/); await m.getByTestId('selection-bar').getByRole('button', { name: 'Play', exact: true }).click(); assert.equal((await stage())[0], end);
  assert.match(await m.getByTestId('play-title').innerText(), /Dead end/); await shot(m, '66-dead-end'); await m.getByRole('button', { name: 'Close', exact: true }).click(); assert.equal(await m.getByTestId('player').count(), 0);
  await bare(); await m.getByRole('banner').getByRole('button', { name: 'Play' }).click(); assert.equal((await stage())[0], menu); await m.keyboard.press('Escape');
});
await m.context().close();
}

await step('no uncaught page or console errors', async () => assert.deepEqual(errors, []));
await browser.close(); pages.close(); bridge?.kill(); rmSync(dir, { recursive: true, force: true });
console.log(failures ? `\n${failures} failed` : '\nAll passed');
process.exit(failures ? 1 : 0);
