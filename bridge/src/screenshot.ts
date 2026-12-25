import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { log } from './config.ts';

export interface ShotOptions { boardId: string; frameId?: string; theme?: 'light' | 'dark'; maxSize?: number; scale?: number; inlineBase64?: boolean }
export interface Shot {
  filePath: string; width: number; height: number; pixelScale: number;
  boardBounds: { x: number; y: number; w: number; h: number };
  /** Position of every visible card in PNG pixels. */
  cardBounds: Record<string, { x: number; y: number; w: number; h: number }>;
  base64?: string;
}
interface CaptureInfo { width: number; height: number; scale: number; pad: number; bounds: Shot['boardBounds']; cards: Shot['cardBounds']; error?: string }

let browser: Promise<Browser> | null = null;
let idle: NodeJS.Timeout | undefined;

async function launch(): Promise<Browser> {
  const { chromium } = await import('playwright');
  const tries = [process.env.GAMEBOARD_CHROMIUM ? { executablePath: process.env.GAMEBOARD_CHROMIUM } : {}, { channel: 'chrome' }, { channel: 'msedge' }];
  let first: Error | undefined;
  for (const o of tries) try { return await chromium.launch({ headless: true, ...o }); } catch (e) { first ??= e as Error; }
  throw new Error(`Could not start Chromium for screenshots. Run "npx playwright install chromium" in the project folder.\n${first?.message.split('\n')[0]}`);
}
export async function closeBrowser(): Promise<void> {
  clearTimeout(idle);
  const b = browser;
  browser = null;
  await (await b?.catch(() => null))?.close();
}

export async function screenshot(origin: string, outDir: string, o: ShotOptions): Promise<Shot> {
  clearTimeout(idle);
  browser ??= launch().catch((e) => { browser = null; throw e; });
  const b = await browser;
  b.once('disconnected', () => { browser = null; });
  const dpr = o.scale ?? 2;
  const page = await b.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: dpr });
  try {
    const q = new URLSearchParams({ capture: '1', board: o.boardId, theme: o.theme ?? 'light', max: String(o.maxSize ?? 1600), ...(o.frameId ? { frame: o.frameId } : {}) });
    await page.goto(`${origin}/?${q}`, { waitUntil: 'load', timeout: 20_000 });
    const handle = await page.waitForFunction('window.__capture', undefined, { timeout: 20_000 });
    const info = await handle.jsonValue() as CaptureInfo;
    if (info.error) throw new Error(info.error);
    await page.setViewportSize({ width: info.width, height: info.height });
    const png = await page.screenshot({ type: 'png' });
    const filePath = join(outDir, `${o.frameId ?? o.boardId}.png`);
    writeFileSync(filePath, png);
    const k = info.scale * dpr, { pad } = info;
    const cardBounds = Object.fromEntries(Object.entries(info.cards).map(([id, r]) => [id, {
      x: Math.round((r.x - info.bounds.x + pad) * k), y: Math.round((r.y - info.bounds.y + pad) * k), w: Math.round(r.w * k), h: Math.round(r.h * k),
    }]));
    return { filePath, width: info.width * dpr, height: info.height * dpr, pixelScale: k, boardBounds: info.bounds, cardBounds, ...(o.inlineBase64 ? { base64: png.toString('base64') } : {}) };
  } finally {
    await page.close().catch(() => {});
    idle = setTimeout(() => void closeBrowser().catch((e) => log(e)), 60_000);
    idle.unref();
  }
}
