import JSZip from 'jszip';
import {
  assetFile, AssetSchema, BoardSchema, IdSchema, importWorkspace, ManifestSchema, MIME, normalizeWorkspace, toTray, uid, type Asset, type Workspace,
} from '@gameboard/shared';
import { toBlob } from 'html-to-image';
import { assetBlob, forgetUrl, remote } from './assets.ts';
import { putBlob } from './db.ts';
import { contentBounds, viewportEl } from './canvas/geometry.ts';
import { board, get, mutate, openBoard, replaceAsChange, set, setLive, toast } from './store.ts';

const safeName = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'gameboard';
const stamp = () => new Date().toISOString().slice(0, 10);

type Picker = (o: object) => Promise<{ createWritable(): Promise<{ write(b: Blob): Promise<void>; close(): Promise<void> }> }>;

/** Native save dialog where available, ordinary download elsewhere. The picker must open before slow work. */
async function save(name: string, ext: string, mime: string, make: () => Promise<Blob>): Promise<boolean> {
  const pick = (window as unknown as { showSaveFilePicker?: Picker }).showSaveFilePicker;
  if (pick) {
    try {
      const h = await pick({ suggestedName: name, types: [{ description: 'GameBoard', accept: { [mime]: [ext] } }] });
      const w = await h.createWritable();
      await w.write(await make());
      await w.close();
      return true;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return false;
      if ((e as Error).name !== 'SecurityError' && (e as Error).name !== 'NotAllowedError') throw e;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(await make());
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  return true;
}

export async function buildBackup(ws: Workspace): Promise<{ blob: Blob; missing: string[] }> {
  const zip = new JSZip();
  const used = new Set(Object.values(ws.boards).flatMap((b) => Object.values(b.cards).flatMap((c) => (c.type === 'image' ? [c.assetId] : []))));
  const assets = Object.fromEntries(Object.entries(ws.manifest.assets).filter(([id]) => used.has(id)));
  zip.file('manifest.json', JSON.stringify({ ...ws.manifest, assets }, null, 2));
  for (const b of Object.values(ws.boards)) zip.file(`boards/${b.id}.json`, JSON.stringify(b, null, 2));
  const missing: string[] = [];
  for (const a of Object.values(assets)) {
    const blob = await assetBlob(a);
    if (blob) zip.file(`assets/${assetFile(a)}`, await blob.arrayBuffer(), { compression: 'STORE' });
    else missing.push(a.name);
  }
  return { blob: await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }), missing };
}

export async function saveBackup(): Promise<void> {
  let missing: string[] = [];
  const { ws } = get();
  const ok = await save(`${safeName(ws.manifest.name)}-${stamp()}.gcanvas.zip`, '.zip', 'application/zip', async () => {
    const r = await buildBackup(ws);
    missing = r.missing;
    return r.blob;
  });
  if (ok) toast(missing.length ? `Backup saved, but ${missing.length} image(s) could not be read: ${missing.join(', ')}` : 'Backup saved.');
}

export async function readBackup(file: Blob): Promise<{ ws: Workspace; blobs: { asset: Asset; blob: Blob }[] }> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer()).catch(() => { throw new Error('This file is not a zip backup.'); });
  const m = zip.file('manifest.json');
  if (!m) throw new Error('This zip has no manifest.json, so it is not a GameBoard backup.');
  const manifest = ManifestSchema.parse(JSON.parse(await m.async('string')));
  const boards: Workspace['boards'] = {};
  for (const f of zip.file(/^boards\/[^/]+\.json$/)) {
    const b = BoardSchema.parse(JSON.parse(await f.async('string')));
    boards[IdSchema.parse(b.id)] = b;
  }
  if (!boards[manifest.rootBoardId]) throw new Error('The backup is missing its main board.');
  const blobs: { asset: Asset; blob: Blob }[] = [];
  for (const a of Object.values(manifest.assets)) {
    const asset = AssetSchema.parse(a);
    const f = zip.file(`assets/${assetFile(asset)}`);
    if (f) blobs.push({ asset, blob: new Blob([await f.async('arraybuffer')], { type: MIME[asset.ext] }) });
  }
  return { ws: normalizeWorkspace({ manifest, boards }), blobs };
}

export async function restoreBackup(file: Blob, mode: 'replace' | 'import'): Promise<void> {
  const { ws, blobs } = await readBackup(file);
  const have = get().ws.manifest.assets;
  for (const { asset, blob } of blobs) {
    await putBlob(asset.id, blob);
    forgetUrl(asset.id);
    if (!have[asset.id]) remote.upload?.(asset, blob);
  }
  if (mode === 'replace') {
    replaceAsChange(ws, 'Restored backup');
    openBoard(ws.manifest.rootBoardId);
    toast('Backup restored.', true);
    return;
  }
  let tile = '';
  const target = get().boardId;
  mutate('Imported backup', (d) => { tile = importWorkspace(d, target, ws); toTray(d.boards[target]!, tile); });
  set({ trayOpen: true, sel: [] });
  toast('Imported. The new board is in the Unsorted tray.', true);
}

export async function exportJson(): Promise<void> {
  const b = board();
  await save(`${safeName(b.title)}.json`, '.json', 'application/json', async () => new Blob([JSON.stringify(b, null, 2)], { type: 'application/json' }));
}

/** Render the current board to PNG at 2x (less for very large boards, to stay within canvas limits). */
export async function exportPng(): Promise<void> {
  set({ sel: [], selConn: null, editing: null, valueEdit: null });
  setLive({ hover: null, tip: null });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const world = viewportEl()!.querySelector<HTMLElement>('.world')!;
  const r = contentBounds();
  if (!r) return toast('This board is empty.');
  // Labels that keep their size on screen are drawn at 100%, whatever the zoom.
  const iz = world.style.getPropertyValue('--iz');
  world.style.setProperty('--iz', '1');
  const pad = 40, w = Math.ceil(r.w + pad * 2), h = Math.ceil(r.h + pad * 2);
  await save(`${safeName(board().title)}.png`, '.png', 'image/png', async () => {
    const blob = await toBlob(world, {
      width: w, height: h, pixelRatio: Math.min(2, 8000 / Math.max(w, h)),
      backgroundColor: getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim(),
      style: { transform: `translate(${pad - r.x}px, ${pad - r.y}px)`, width: `${w}px`, height: `${h}px`, left: '0', top: '0' },
      filter: (n) => !(n instanceof Element && n.hasAttribute('data-noexport')),
    });
    if (!blob) throw new Error('Could not render the board.');
    return blob;
  }).finally(() => world.style.setProperty('--iz', iz));
}
export const newWorkspaceId = () => uid('w');
