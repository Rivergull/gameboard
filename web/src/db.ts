import { openDB, type IDBPDatabase } from 'idb';
import { WorkspaceSchema, type Board, type Manifest, type Workspace } from '@gameboard/shared';

/** IndexedDB: one record per board, the manifest and sync state in `kv`, images as raw Blobs. */
let dbp: Promise<IDBPDatabase> | null = null;
const db = () => (dbp ??= openDB('gameboard', 1, {
  upgrade(d) { d.createObjectStore('kv'); d.createObjectStore('boards'); d.createObjectStore('assets'); },
}));

export const kvGet = async <T>(k: string): Promise<T | undefined> => (await db()).get('kv', k);
export const kvSet = async (k: string, v: unknown) => { await (await db()).put('kv', v, k); };

export async function loadWorkspace(): Promise<Workspace | null> {
  const d = await db();
  const manifest = await d.get('kv', 'manifest') as Manifest | undefined;
  if (!manifest) return null;
  const boards = await d.getAll('boards') as Board[];
  return WorkspaceSchema.parse({ manifest, boards: Object.fromEntries(boards.map((b) => [b.id, b])) });
}

export async function saveBoards(ws: Workspace, ids: Iterable<string>, manifest: boolean): Promise<void> {
  const tx = (await db()).transaction(['boards', 'kv'], 'readwrite');
  for (const id of ids) {
    const b = ws.boards[id];
    void (b ? tx.objectStore('boards').put(b, id) : tx.objectStore('boards').delete(id));
  }
  if (manifest) void tx.objectStore('kv').put(ws.manifest, 'manifest');
  await tx.done;
}

export async function saveAll(ws: Workspace): Promise<void> {
  const tx = (await db()).transaction(['boards', 'kv'], 'readwrite');
  void tx.objectStore('boards').clear();
  for (const b of Object.values(ws.boards)) void tx.objectStore('boards').put(b, b.id);
  void tx.objectStore('kv').put(ws.manifest, 'manifest');
  await tx.done;
}

export const getBlob = async (id: string): Promise<Blob | undefined> => (await db()).get('assets', id);
export const putBlob = async (id: string, blob: Blob) => { await (await db()).put('assets', blob, id); };
export const blobIds = async () => new Set((await (await db()).getAllKeys('assets')).map(String));
