import {
  applyOps, assetFile, diffWorkspace, FORMAT, hashWorkspace, OpSchema, uid, WorkspaceSchema, type Asset, type Op, type Workspace,
} from '@gameboard/shared';
import { z } from 'zod';
import { assetBlob, forgetUrl, remote } from './assets.ts';
import { blobIds, kvGet, kvSet, putBlob } from './db.ts';
import { applyRemote, flush, get, outbox, replaceWorkspace, reloadOtherTabs, set, setSettings, toast, type HistoryEntry, type Source } from './store.ts';

/**
 * Client for the local companion server. All changes travel over one WebSocket, and the server echoes
 * ours back in order: until the echo arrives an edit is "pending" and is replayed over remote changes,
 * so both sides settle on the same result.
 */
interface OpsMessage { type: 'ops'; rev: number; ops: Op[]; source: Source; label: string; clientId?: string; batch?: string; hash: string }
interface HistoryMessage { type: 'history'; entries: HistoryEntry[] }
interface SyncBase { hash: string }

const clientId = uid('tab');
let sock: WebSocket | null = null;
let pending: { batch: string; ops: Op[] }[] = [];
let chain: Promise<unknown> = Promise.resolve();
let retry: ReturnType<typeof setTimeout> | undefined;
let settle: ReturnType<typeof setTimeout> | undefined;
let wanted = false;
let remoteWs: Workspace | null = null;

const url = (path: string) => get().settings.bridgeUrl.replace(/\/+$/, '') + path;
const setBase = (hash: string) => kvSet('syncBase', { hash } satisfies SyncBase);

export function connectBridge(): void {
  wanted = true;
  clearTimeout(retry);
  if (sock) return;
  set({ bridge: 'connecting' });
  let s: WebSocket;
  try { s = new WebSocket(url('/ws').replace(/^http/, 'ws') + `?client=${clientId}`); } catch { return lost(); }
  sock = s;
  let early: OpsMessage[] | null = [];
  s.onopen = async () => {
    try {
      const r = await fetch(url('/api/workspace'));
      const body = await r.json() as { workspace: unknown; hash: string; rev: number; history: HistoryEntry[]; format?: number };
      if ((body.format ?? 1) < FORMAT) {
        // It would reject or strip newer cards, and syncing back would then remove them here.
        wanted = false;
        toast('Your local bridge is older than this app, so it was not connected. In the project folder run "git pull", then "npm run bridge", and connect again.');
        s.close();
        return;
      }
      remoteWs = WorkspaceSchema.parse(body.workspace);
      for (const m of early!) if (m.rev > body.rev) remoteWs = applyOps(remoteWs, m.ops);
      early = null;
      await flush();
      set({ history: body.history });
      const local = hashWorkspace(get().ws), theirs = hashWorkspace(remoteWs);
      const base = await kvGet<SyncBase>('syncBase');
      const pristine = await kvGet<string>('pristine');
      if (local === theirs) await online(theirs);
      else if (pristine === local || base?.hash === local) await pull();
      else if (base?.hash === theirs) await push();
      else set({ bridge: 'conflict', modal: 'conflict' });
    } catch (e) {
      console.warn('Bridge handshake failed', e);
      s.close();
    }
  };
  s.onmessage = (e) => {
    const m = JSON.parse(String(e.data)) as OpsMessage | HistoryMessage;
    if (m.type === 'history') { set({ history: m.entries }); return; }
    if (early) { early.push(m); return; }
    if (get().bridge === 'conflict') { if (remoteWs) remoteWs = applyOps(remoteWs, m.ops); return; }
    if (m.clientId === clientId) pending = pending.filter((p) => p.batch !== m.batch);
    else {
      const ops = z.array(OpSchema).safeParse(m.ops);
      if (ops.success) applyRemote(ops.data, m.source, pending.map((p) => p.ops));
    }
    clearTimeout(settle);
    settle = setTimeout(() => void verify(m.hash), 500);
  };
  s.onclose = lost;
}

/** Once traffic settles, both sides must hash the same. If not, take the server's copy. */
async function verify(hash: string): Promise<void> {
  if (pending.length || get().bridge !== 'connected') return;
  if (hashWorkspace(get().ws) === hash) return void setBase(hash);
  const r = await fetch(url('/api/workspace')).catch(() => null);
  if (!r?.ok || pending.length) return;
  const body = await r.json() as { workspace: unknown };
  const ws = WorkspaceSchema.parse(body.workspace);
  applyRemote(diffWorkspace(get().ws, ws), 'browser', []);
  void setBase(hashWorkspace(ws));
}

function lost(): void {
  sock = null;
  outbox.send = null;
  remote.url = remote.upload = null;
  if (get().bridge === 'connected') toast('Bridge disconnected. Your edits keep saving in this browser.');
  pending = [];
  set({ bridge: 'offline', ...(get().modal === 'conflict' ? { modal: null } : {}) });
  clearTimeout(retry);
  if (wanted && get().settings.bridgeAuto) retry = setTimeout(connectBridge, 4000);
}

export function disconnectBridge(): void {
  wanted = false;
  setSettings({ bridgeAuto: false });
  clearTimeout(retry);
  sock?.close();
}

async function online(hash?: string): Promise<void> {
  remote.url = (a) => url(`/assets/${assetFile(a)}`);
  remote.upload = (a, blob) => { chain = chain.then(() => uploadOne(a, blob)).catch((e: Error) => toast(`Image upload to the bridge failed: ${e.message}`)); };
  outbox.send = (ops, label) => {
    const batch = uid('m');
    pending.push({ batch, ops });
    chain = chain.then(() => { sock?.send(JSON.stringify({ type: 'ops', batch, ops, label })); });
  };
  remoteWs = null;
  set({ bridge: 'connected', ...(get().modal === 'conflict' || get().modal === 'bridge' ? { modal: null } : {}) });
  setSettings({ bridgeAuto: true });
  if (hash) await setBase(hash);
}

async function uploadOne(a: Asset, blob: Blob): Promise<void> {
  const r = await fetch(url(`/api/assets/${assetFile(a)}`), { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: blob });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
}

/** Take the workspace folder's version. */
export async function pull(): Promise<void> {
  const ws = remoteWs!;
  const have = await blobIds();
  await online();
  await Promise.all(Object.values(ws.manifest.assets).filter((a) => !have.has(a.id)).map(async (a) => {
    const r = await fetch(url(`/assets/${assetFile(a)}`)).catch(() => null);
    if (r?.ok) { await putBlob(a.id, await r.blob()); forgetUrl(a.id); }
  }));
  await replaceWorkspace(ws);
  await setBase(hashWorkspace(ws));
  reloadOtherTabs();
}

/** Send this browser's version to the workspace folder (the bridge snapshots the old one first). */
export async function push(): Promise<void> {
  const local = get().ws, theirs = remoteWs!;
  const r = await fetch(url('/api/assets'));
  const have = new Set(await r.json() as string[]);
  await online();
  for (const a of Object.values(local.manifest.assets)) {
    if (have.has(a.id)) continue;
    const blob = await assetBlob(a);
    if (blob) remote.upload!(a, blob);
  }
  outbox.send!(diffWorkspace(theirs, local), 'Pushed from browser');
}

export async function revertRemote(id: string, mode: 'change' | 'restore'): Promise<void> {
  const r = await fetch(url(`/api/history/${id}/revert`), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode }) });
  toast(r.ok ? 'Reverted.' : `Could not revert: ${await r.text()}`);
}
