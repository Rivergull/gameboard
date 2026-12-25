import type { Server } from 'node:http';
import { join } from 'node:path';
import { FORMAT, WorkspaceSchema, assetFile, type Asset, type Op, type Workspace } from '@gameboard/shared';
import { HOST, log, PORT } from './config.ts';
import { screenshot, type Shot, type ShotOptions } from './screenshot.ts';
import { WorkspaceStore, type HistoryEntry } from './store.ts';

/** What the MCP tools need, whether they run inside the bridge or in a separate stdio process. */
export interface Backend {
  snapshot(): Promise<Workspace>;
  commit(ops: Op[], label: string): Promise<void>;
  saveAsset(a: Asset, bytes: Buffer): Promise<void>;
  assetPath(a: Asset): string;
  history(): Promise<HistoryEntry[]>;
  revert(id: string, mode: 'change' | 'restore'): Promise<{ label: string; ops: number }>;
  screenshot(o: ShotOptions): Promise<Shot>;
}

export class LocalBackend implements Backend {
  protected store: WorkspaceStore;
  protected origin: () => Promise<string>;
  constructor(store: WorkspaceStore, origin: () => Promise<string>) { this.store = store; this.origin = origin; }
  async snapshot() {
    if (!this.store.reload()) throw new Error(`A workspace file was edited and cannot be read. Fix it and try again. ${this.store.broken}`);
    return this.store.ws;
  }
  async commit(ops: Op[], label: string) { this.store.commit(ops, { source: 'ai', label }); }
  async saveAsset(a: Asset, bytes: Buffer) { this.store.saveAsset(a, bytes); }
  assetPath(a: Asset) { return this.store.assetPath(a); }
  async history() { return this.store.history; }
  async revert(id: string, mode: 'change' | 'restore') { return this.store.revert(id, mode, 'ai'); }
  async screenshot(o: ShotOptions) { return screenshot(await this.origin(), join(this.store.dir, 'snapshots'), o); }
}

class HttpBackend implements Backend {
  private dir: string;
  private base: string;
  constructor(dir: string, base: string) { this.dir = dir; this.base = base; }
  private async call<T>(path: string, body?: unknown): Promise<T> {
    const r = await fetch(this.base + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(await r.text());
    return r.json() as Promise<T>;
  }
  async snapshot() { return WorkspaceSchema.parse((await this.call<{ workspace: unknown }>('/api/workspace')).workspace); }
  async commit(ops: Op[], label: string) { await this.call('/api/ops', { ops, label, source: 'ai' }); }
  async saveAsset(a: Asset, bytes: Buffer) {
    const r = await fetch(`${this.base}/api/assets/${assetFile(a)}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(bytes) });
    if (!r.ok) throw new Error(await r.text());
  }
  assetPath(a: Asset) { return join(this.dir, 'assets', assetFile(a)); }
  history() { return this.call<HistoryEntry[]>('/api/history'); }
  revert(id: string, mode: 'change' | 'restore') { return this.call<{ label: string; ops: number }>(`/api/history/${encodeURIComponent(id)}/revert`, { mode, source: 'ai' }); }
  screenshot(o: ShotOptions) { return this.call<Shot>('/api/screenshot', o); }
}

/**
 * For the stdio server. If `npm run bridge` is up on the same folder, everything goes through it so open
 * browser tabs update live. Otherwise it works on the files directly. Decided afresh on every call.
 */
export function autoBackend(dir: string, serve: (s: WorkspaceStore) => Promise<{ server: Server; origin: string }>): Backend {
  let store: WorkspaceStore | null = null, own: Promise<{ origin: string }> | null = null;
  const base = `http://${HOST}:${PORT}`;
  const pick = async (): Promise<Backend> => {
    let old = false;
    try {
      const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(800) });
      const h = await r.json() as { app?: string; dir?: string; format?: number };
      old = h.app === 'gameboard' && h.dir === dir && (h.format ?? 1) < FORMAT;
      if (h.app === 'gameboard' && h.dir === dir && !old) return new HttpBackend(dir, base);
      if (!old) log(`Port ${PORT} is used by something else or another workspace, so editing files directly.`);
    } catch { /* bridge not running */ }
    if (old) throw new Error('The running GameBoard bridge is an older version. Ask the person to stop it and run "npm run bridge" again.');
    store ??= new WorkspaceStore(dir);
    return new LocalBackend(store, async () => (await (own ??= serve(store!).catch((e) => { own = null; throw e; }))).origin);
  };
  const via = <K extends 'snapshot' | 'commit' | 'saveAsset' | 'history' | 'revert' | 'screenshot'>(k: K) =>
    (async (...a: unknown[]) => { const b = await pick(); return (b[k] as (...x: unknown[]) => unknown)(...a); }) as Backend[K];
  return {
    snapshot: via('snapshot'), commit: via('commit'), saveAsset: via('saveAsset'), history: via('history'), revert: via('revert'), screenshot: via('screenshot'),
    assetPath: (a) => join(dir, 'assets', assetFile(a)),
  };
}
