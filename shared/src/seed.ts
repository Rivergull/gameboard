import { createBoard, intoColumn, putCard, putConnector, transact } from './mutations.ts';
import type { Asset, Workspace } from './types.ts';

/** Demo sprites ship as static files: web/public/seed/<id>.png */
export const SEED_ASSETS: Asset[] = [
  { id: 'seed_tcell', ext: 'png', name: 'tcell.png', w: 512, h: 512 },
  { id: 'seed_macrophage', ext: 'png', name: 'macrophage.png', w: 512, h: 512 },
  { id: 'seed_virus', ext: 'png', name: 'virus.png', w: 512, h: 512 },
  { id: 'seed_bacterium', ext: 'png', name: 'bacterium.png', w: 512, h: 512 },
];

export function emptyWorkspace(id: string, name = 'Game Design'): Workspace {
  return {
    manifest: { version: 1, id, name, rootBoardId: 'home', assets: {} },
    boards: { home: { id: 'home', title: name, slug: 'game_design', parentBoardId: null, color: 'lime', icon: 'layout', cards: {}, connectors: {} } },
  };
}

export function seedWorkspace(id: string): Workspace {
  return transact(emptyWorkspace(id), (ws) => {
    for (const a of SEED_ASSETS) ws.manifest.assets[a.id] = a;
    const H = 'home';
    const img = (id: string, assetId: string, caption: string, x: number, y: number) =>
      putCard(ws, H, { type: 'image', id, assetId, caption, frameless: true, x, y, w: 120, h: 120 });
    const val = (b: string, id: string, label: string, expr: string, x: number, y: number, extra = {}) =>
      putCard(ws, b, { type: 'value', id, label, expr, x, y, w: 180, ...extra });
    const link = (b: string, from: string, to: string, extra = {}) => putConnector(ws, b, { from: { cardId: from }, to: { cardId: to }, ...extra });

    putCard(ws, H, { type: 'note', id: 'n_intro', x: 0, y: 0, w: 300,
      text: '# Immune Defense\nHold the heart against waves of invaders.\n\n---\n**Defenders** hunt what gets through.\n**Invaders** arrive in waves and mutate.' });

    img('i_tcell', 'seed_tcell', 'T-Cell', 400, 0);
    img('i_macro', 'seed_macrophage', 'Macrophage', 560, 0);
    img('i_virus', 'seed_virus', 'Virus', 800, 0);
    img('i_bact', 'seed_bacterium', 'Bacterium', 960, 0);

    val(H, 'v_base', 'Base Damage', '50', 400, 280);
    val(H, 'v_mult', 'Damage Mult', '1.3', 400, 420, { format: { suffix: 'x' } });
    val(H, 'v_final', 'Final Damage', '=base_damage * damage_mult', 700, 350, { format: { suffix: 'DMG' }, w: 200 });
    link(H, 'v_base', 'v_final');
    link(H, 'v_mult', 'v_final');
    link(H, 'i_tcell', 'v_base', { label: 'deals' });
    putCard(ws, H, { type: 'note', id: 'n_live', x: 980, y: 350, w: 270, color: 'yellow',
      text: 'Current Final Damage: **{{final_damage}}**\n\nLearning takes {{upgrades.seconds_to_learn}}' });

    const { board: up, tile } = createBoard(ws, H, 'Upgrades', { board: { id: 'upgrades', color: 'lime', icon: 'network' }, tile: { id: 't_up', x: 80, y: 280 } });
    link(H, tile.id, 'v_base');

    putCard(ws, H, { type: 'column', id: 'col_waves', title: 'Wave plan', x: 0, y: 580, w: 300 });
    const kids = [
      putCard(ws, H, { type: 'note', text: '**Wave 1-3**\nBacteria only. Teach the player to aim.' }),
      putCard(ws, H, { type: 'note', text: '**Wave 4-6**\nViruses join. They ignore the first hit.', color: 'blue' }),
      putCard(ws, H, { type: 'checklist', title: 'Before playtest', items: [
        { id: 'a', text: 'Tune T-Cell damage', done: true }, { id: 'b', text: 'Virus shield sprite', done: false }, { id: 'c', text: 'Wave timer sound', done: false }] }),
    ];
    intoColumn(ws, H, kids.map((k) => k.id), 'col_waves');

    const U = up.id;
    putCard(ws, U, { type: 'note', id: 'n_lp', x: 0, y: 0, w: 260, text: '## Antigen learning\nLP = Learning Points\n\n---\nEach tier adds to the learning rate, up to +20% in total.' });
    val(U, 'v_rate', 'Learning Rate', '10', 340, 0, { format: { suffix: 'LP/s' } });
    val(U, 'v_bonus', 'Rate Bonus', '20%', 340, 140, { format: { percent: true, prefix: '+' } });
    val(U, 'v_total', 'Upgraded Rate', '=learning_rate * (1 + rate_bonus)', 620, 70, { format: { suffix: 'LP/s' }, w: 200 });
    val(U, 'v_need', 'Learning Needed', '200', 620, 230, { format: { suffix: 'LP' }, w: 200 });
    val(U, 'v_time', 'Seconds to Learn', '=ROUND(learning_needed / upgraded_rate, 1)', 920, 150, { format: { suffix: 'sec' }, w: 200 });
    link(U, 'v_rate', 'v_total');
    link(U, 'v_bonus', 'v_total');
    link(U, 'v_total', 'v_time');
    link(U, 'v_need', 'v_time');
    putCard(ws, U, { type: 'checklist', id: 'cl_tiers', x: 0, y: 260, w: 260, title: 'Upgrade tiers', items: [
      { id: 'a', text: '+1% learning rate', done: true }, { id: 'b', text: '+3% learning rate', done: true }, { id: 'c', text: '+5% learning rate', done: false },
      { id: 'd', text: '+10% learning rate', done: false }, { id: 'e', text: '+20% learning rate', done: false }] });
  });
}
