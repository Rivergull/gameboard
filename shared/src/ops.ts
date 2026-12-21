import { z } from 'zod';
import { AssetSchema, BoardMetaSchema, CardSchema, ConnectorSchema, IdSchema, type Board, type BoardMeta, type Workspace } from './types.ts';
import { hashString, stableStringify } from './util.ts';

/**
 * Entity-level changes. Browser edits, AI edits, undo and history all travel as ops, so two people
 * (or a person and an agent) editing different cards never overwrite each other.
 */
export const OpSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('board'), id: IdSchema, v: BoardMetaSchema.nullable() }),
  z.object({ t: z.literal('card'), b: IdSchema, id: IdSchema, v: CardSchema.nullable() }),
  z.object({ t: z.literal('conn'), b: IdSchema, id: IdSchema, v: ConnectorSchema.nullable() }),
  z.object({ t: z.literal('asset'), id: IdSchema, v: AssetSchema.nullable() }),
  z.object({ t: z.literal('meta'), v: z.object({ id: IdSchema, name: z.string().max(300), rootBoardId: IdSchema }) }),
]);
export type Op = z.infer<typeof OpSchema>;

export const boardMeta = ({ id, title, slug, parentBoardId, color, icon }: Board): BoardMeta => ({ id, title, slug, parentBoardId, color, icon });
const same = (a: unknown, b: unknown) => a === b || (a !== undefined && b !== undefined && stableStringify(a) === stableStringify(b));

export function diffWorkspace(a: Workspace, b: Workspace): Op[] {
  const puts: Op[] = [], dels: Op[] = [];
  if (a.manifest !== b.manifest) {
    const pick = ({ id, name, rootBoardId }: Workspace['manifest']) => ({ id, name, rootBoardId });
    for (const id of Object.keys(b.manifest.assets)) if (!same(a.manifest.assets[id], b.manifest.assets[id])) puts.push({ t: 'asset', id, v: b.manifest.assets[id]! });
    for (const id of Object.keys(a.manifest.assets)) if (!b.manifest.assets[id]) dels.push({ t: 'asset', id, v: null });
    if (!same(pick(a.manifest), pick(b.manifest))) dels.push({ t: 'meta', v: pick(b.manifest) });
  }
  for (const id of Object.keys(b.boards)) {
    const p = a.boards[id], n = b.boards[id]!;
    if (p === n) continue;
    if (!p || !same(boardMeta(p), boardMeta(n))) puts.unshift({ t: 'board', id, v: boardMeta(n) });
    if (p?.cards !== n.cards) {
      for (const cid of Object.keys(n.cards)) if (!same(p?.cards[cid], n.cards[cid])) puts.push({ t: 'card', b: id, id: cid, v: n.cards[cid]! });
      for (const cid of Object.keys(p?.cards ?? {})) if (!n.cards[cid]) dels.push({ t: 'card', b: id, id: cid, v: null });
    }
    if (p?.connectors !== n.connectors) {
      for (const cid of Object.keys(n.connectors)) if (!same(p?.connectors[cid], n.connectors[cid])) puts.push({ t: 'conn', b: id, id: cid, v: n.connectors[cid]! });
      for (const cid of Object.keys(p?.connectors ?? {})) if (!n.connectors[cid]) dels.push({ t: 'conn', b: id, id: cid, v: null });
    }
  }
  for (const id of Object.keys(a.boards)) if (!b.boards[id]) dels.push({ t: 'board', id, v: null });
  return [...puts, ...dels];
}

/** Pure: returns a new workspace that shares every untouched object with the old one. */
export function applyOps(ws: Workspace, ops: Op[]): Workspace {
  if (!ops.length) return ws;
  const out: Workspace = { manifest: ws.manifest, boards: { ...ws.boards } };
  const owned = new Set<string>();
  const board = (id: string): Board | undefined => {
    const b = out.boards[id];
    if (!b || owned.has(id)) return b;
    owned.add(id);
    return (out.boards[id] = { ...b, cards: { ...b.cards }, connectors: { ...b.connectors } });
  };
  for (const op of ops) {
    if (op.t === 'board') {
      if (!op.v) { if (op.id !== out.manifest.rootBoardId) delete out.boards[op.id]; }
      else {
        const b = board(op.id);
        if (b) Object.assign(b, op.v);
        else { out.boards[op.id] = { ...op.v, cards: {}, connectors: {} }; owned.add(op.id); }
      }
    } else if (op.t === 'card' || op.t === 'conn') {
      const b = board(op.b);
      if (!b) continue;
      if (op.t === 'card') { if (op.v) b.cards[op.id] = op.v; else delete b.cards[op.id]; }
      else if (op.v) b.connectors[op.id] = op.v;
      else delete b.connectors[op.id];
    } else if (op.t === 'asset') {
      const assets = { ...out.manifest.assets };
      if (op.v) assets[op.id] = op.v; else delete assets[op.id];
      out.manifest = { ...out.manifest, assets };
    } else if (out.boards[op.v.rootBoardId]) out.manifest = { ...out.manifest, ...op.v };
  }
  return out;
}

export const hashWorkspace = (ws: Workspace) => hashString(stableStringify(ws));

export const touchedCards = (ops: Op[]) => ops.flatMap((o) => ((o.t === 'card' || o.t === 'conn') && o.v ? [o.id] : []));

export function describeOps(ops: Op[], before: Workspace): string {
  const n = { added: 0, edited: 0, deleted: 0, links: 0, boards: 0 };
  for (const o of ops) {
    if (o.t === 'card') n[!o.v ? 'deleted' : before.boards[o.b]?.cards[o.id] ? 'edited' : 'added']++;
    else if (o.t === 'conn') n.links++;
    else if (o.t === 'board') n.boards++;
  }
  const s = (c: number, w: string) => `${c} ${w}${c === 1 ? '' : 's'}`;
  const parts = [
    n.added && `Added ${s(n.added, 'card')}`, n.edited && `Edited ${s(n.edited, 'card')}`, n.deleted && `Deleted ${s(n.deleted, 'card')}`,
    n.links && `Changed ${s(n.links, 'link')}`, n.boards && `Changed ${s(n.boards, 'board')}`,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'Updated workspace';
}
