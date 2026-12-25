import { useEffect } from 'react';
import { computeWorkspace, framesOf, WorkspaceSchema, type Rect } from '@gameboard/shared';
import { remote, assetFile } from './assets.ts';
import { Canvas } from './canvas/Canvas.tsx';
import { contentBounds, rectOf } from './canvas/geometry.ts';
import { board, set, useStore } from './store.ts';

export interface CaptureInfo { width: number; height: number; scale: number; pad: number; bounds: Rect; cards: Record<string, Rect>; error?: string }
declare global { interface Window { __capture?: CaptureInfo } }

const frame = () => new Promise((r) => requestAnimationFrame(r));

/** Chrome-free render used by the bridge's screenshot tool: ?capture=1&board=<id>. */
async function prepare(): Promise<CaptureInfo> {
  const q = new URLSearchParams(location.search);
  const r = await fetch('/api/workspace');
  const ws = WorkspaceSchema.parse((await r.json() as { workspace: unknown }).workspace);
  const id = q.get('board') ?? ws.manifest.rootBoardId;
  if (!ws.boards[id]) throw new Error(`No board ${id}`);
  remote.url = (a) => `/assets/${assetFile(a)}`;
  document.documentElement.classList.toggle('dark', q.get('theme') === 'dark');
  set({ ws, boardId: id, results: computeWorkspace(ws), views: { [id]: { x: 0, y: 0, z: 1 } }, ready: true });
  // Wait for layout, then for every image: the count must match so late mounts are not missed.
  const want = Object.values(ws.boards[id]!.cards).filter((c) => {
    if (c.type !== 'image' || c.unsorted || !ws.manifest.assets[c.assetId]) return false;
    const col = c.columnId ? ws.boards[id]!.cards[c.columnId] : undefined;
    return !(col?.type === 'column' && col.collapsed);
  }).length;
  for (let i = 0; i < 300; i++) { await frame(); if (document.querySelectorAll('#world img').length >= want) break; }
  await Promise.all([...document.querySelectorAll<HTMLImageElement>('#world img')].map((im) => im.decode().catch(() => undefined)));
  await document.fonts.ready;
  await frame(); await frame();
  const f = q.get('frame'), screen = f ? board().cards[f] : undefined;
  if (f && screen?.type !== 'frame') throw new Error(`No frame ${f} on this board`);
  const pad = screen ? 0 : 48, max = Number(q.get('max')) || 1600;
  const b = (screen && rectOf(screen.id)) ?? contentBounds() ?? { x: 0, y: 0, w: 640, h: 360 };
  const z = Math.min(1, max / (b.w + pad * 2), max / (b.h + pad * 2));
  set({ views: { [id]: { x: pad * z - b.x * z, y: pad * z - b.y * z, z } } });
  await frame(); await frame();
  const cards = Object.fromEntries(Object.values(board().cards).filter((c) => !screen || framesOf(board(), c).some((x) => x.id === f)).flatMap((c) => { const x = rectOf(c.id); return x ? [[c.id, x]] : []; }));
  return { width: Math.ceil((b.w + pad * 2) * z), height: Math.ceil((b.h + pad * 2) * z), scale: z, pad, bounds: b, cards };
}

export function Capture() {
  const ready = useStore((s) => s.ready);
  useEffect(() => { prepare().then((i) => { window.__capture = i; }, (e: Error) => { window.__capture = { width: 1, height: 1, scale: 1, pad: 0, bounds: { x: 0, y: 0, w: 1, h: 1 }, cards: {}, error: e.message }; }); }, []);
  return <div className="capture fixed inset-0 overflow-hidden bg-canvas text-ink">{ready && <Canvas />}</div>;
}
