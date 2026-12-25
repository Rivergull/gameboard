import { useEffect, useState } from 'react';
import { assetFile, extFromMime, placeCard, settle, putCard, uid, type Asset } from '@gameboard/shared';
import { getBlob, putBlob } from './db.ts';
import { capture, get, mutate, set, toast } from './store.ts';

const urls = new Map<string, Promise<string | null>>();
/** Set by the bridge client while connected. */
export const remote: { url: ((a: Asset) => string) | null; upload: ((a: Asset, blob: Blob) => void) | null } = { url: null, upload: null };

export const seedUrl = (id: string) => `${import.meta.env.BASE_URL}seed/${id}.png`;

/** Read an image from IndexedDB, else from the bridge or the bundled demo art (then keep a local copy). */
export async function assetBlob(a: Asset): Promise<Blob | null> {
  const hit = capture ? undefined : await getBlob(a.id);
  if (hit) return hit;
  const tries = [remote.url?.(a), a.id.startsWith('seed_') ? seedUrl(a.id) : undefined];
  for (const u of tries) {
    if (!u) continue;
    try {
      const r = await fetch(u);
      if (!r.ok || !r.headers.get('content-type')?.startsWith('image/')) continue;
      const blob = await r.blob();
      if (!capture) await putBlob(a.id, blob);
      return blob;
    } catch { /* try the next source */ }
  }
  return null;
}

export function assetUrl(a: Asset): Promise<string | null> {
  let p = urls.get(a.id);
  if (!p) {
    p = assetBlob(a).then((b) => { if (!b) urls.delete(a.id); return b && URL.createObjectURL(b); });
    urls.set(a.id, p);
  }
  return p;
}
export const forgetUrl = (id: string) => urls.delete(id);

export function useAssetUrl(a: Asset | undefined, retry: unknown): { url: string | null; missing: boolean } {
  const [s, setS] = useState<{ url: string | null; missing: boolean }>({ url: null, missing: false });
  useEffect(() => {
    let on = true;
    if (!a) { setS({ url: null, missing: true }); return; }
    void assetUrl(a).then((url) => { if (on) setS({ url, missing: !url }); });
    return () => { on = false; };
  }, [a, retry]);
  return s;
}

const naturalSize = (blob: Blob) => new Promise<{ w: number; h: number }>((ok, fail) => {
  const img = new Image();
  const url = URL.createObjectURL(blob);
  img.onload = () => { URL.revokeObjectURL(url); ok({ w: img.naturalWidth || 300, h: img.naturalHeight || 300 }); };
  img.onerror = () => { URL.revokeObjectURL(url); fail(new Error('not a readable image')); };
  img.src = url;
});

export async function registerImage(file: File | Blob, name = 'image'): Promise<Asset> {
  const ext = extFromMime(file.type) ?? (/\.svg$/i.test(name) ? 'svg' : null);
  if (!ext) throw new Error('use PNG, WebP, JPG, GIF or SVG');
  if (file.size > 32 * 1024 * 1024) throw new Error('images are limited to 32 MB');
  const { w, h } = await naturalSize(file);
  const a: Asset = { id: uid('a'), ext, name: name.slice(0, 300), w, h };
  const blob = new Blob([await file.arrayBuffer()], { type: ext === 'svg' ? 'image/svg+xml' : file.type });
  await putBlob(a.id, blob);
  remote.upload?.(a, blob);
  return a;
}

/** Turn dropped, pasted or picked files into image cards laid out in a row from `at`. */
export async function addImages(files: Iterable<File>, at: { x: number; y: number }): Promise<void> {
  const boardId = get().boardId;
  const assets: Asset[] = [];
  for (const f of files) {
    try { assets.push(await registerImage(f, f.name)); } catch (e) { toast(`Skipped ${f.name || 'file'}: ${(e as Error).message}.`); }
  }
  if (!assets.length) return;
  const ids: string[] = [];
  mutate(assets.length > 1 ? `Added ${assets.length} images` : 'Added image', (d) => {
    let x = at.x;
    for (const a of assets) {
      const w = Math.round(Math.min(a.w, 220, (260 * a.w) / a.h));
      d.manifest.assets[a.id] = a;
      const c = putCard(d, boardId, {
        type: 'image', assetId: a.id, w: Math.max(24, w), h: Math.max(8, Math.round((w * a.h) / a.w)),
        frameless: a.ext === 'png' || a.ext === 'webp' || a.ext === 'svg',
        caption: a.name === 'image.png' || a.name === 'image' ? '' : a.name.replace(/\.\w+$/, ''),
      });
      placeCard(d.boards[boardId]!, c.id, x, at.y);
      ids.push(c.id);
      x += c.w + 24;
    }
    settle(d.boards[boardId]!, ids, { keep: false });
  });
  if (get().boardId === boardId) set({ sel: ids });
}

export function pickImages(at: () => { x: number; y: number }): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = 'image/png,image/webp,image/jpeg,image/gif,image/svg+xml';
  input.onchange = () => void addImages(input.files ?? [], at());
  input.click();
}
export { assetFile };
