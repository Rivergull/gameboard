import { create } from 'zustand';
import {
  applyOps, computeWorkspace, describeOps, diffWorkspace, touchedCards, transact, uid,
  type Op, type Rect, type Results, type Workspace,
} from '@gameboard/shared';
import { saveAll, saveBoards } from './db.ts';

export interface View { x: number; y: number; z: number }
export interface Change { id: string; label: string; at: number; ops: Op[]; inverse: Op[]; merge?: string }
export type Source = 'browser' | 'ai' | 'disk';
export interface HistoryEntry { id: string; at: number; source: Source; label: string; reverted?: boolean }
export type BridgeStatus = 'offline' | 'connecting' | 'connected' | 'conflict';
export type Modal = 'help' | 'conflict' | 'bridge' | { restore: File } | null;

export interface Settings {
  dark: boolean; grid: boolean; autoLinks: boolean; wheel: 'auto' | 'zoom' | 'pan'; bridgeUrl: string; bridgeAuto: boolean;
}
const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const defaults: Settings = {
  dark: false, grid: false, autoLinks: true, wheel: 'auto', bridgeAuto: isLocal,
  bridgeUrl: isLocal && location.port === '4173' ? location.origin : 'http://127.0.0.1:4173',
};
const loadSettings = (): Settings => {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem('gameboard.settings') ?? '{}') }; } catch { return defaults; }
};

interface State {
  ready: boolean;
  ws: Workspace;
  results: Results;
  boardId: string;
  views: Record<string, View>;
  sel: string[];
  selConn: string | null;
  connectMode: boolean;
  /** Card (or `conn:<id>`) whose text is being edited in place. */
  editing: string | null;
  /** Value Box open in the formula editor, with the uncommitted expression. */
  valueEdit: { id: string; draft: string } | null;
  undo: Change[];
  redo: Change[];
  history: HistoryEntry[];
  pulses: Record<string, number>;
  settings: Settings;
  bridge: BridgeStatus;
  trayOpen: boolean;
  historyOpen: boolean;
  modal: Modal;
  toast: { text: string; undo?: boolean; at: number } | null;
}

const placeholder: Workspace = { manifest: { version: 1, id: 'loading', name: '', rootBoardId: 'home', assets: {} }, boards: {} };

export const useStore = create<State>(() => ({
  ready: false, ws: placeholder, results: new Map(), boardId: 'home', views: {}, sel: [], selConn: null, connectMode: false, editing: null, valueEdit: null,
  undo: [], redo: [], history: [], pulses: {}, settings: loadSettings(), bridge: 'offline', trayOpen: false, historyOpen: false, modal: null, toast: null,
}));
export const get = useStore.getState;
export const set = useStore.setState;

export interface Guide { axis: 'x' | 'y'; at: number; from: number; to: number; gap?: boolean }
export type DropTarget =
  | { kind: 'column'; id: string; index: number }
  | { kind: 'board'; id: string }
  | { kind: 'tray' }
  | { kind: 'trash' }
  | null;
/** High-frequency pointer state, kept apart so dragging re-renders only what moves. */
interface Live {
  drag: { ids: Set<string>; dx: number; dy: number } | null;
  rects: Record<string, Rect>;
  measured: Record<string, { w: number; h: number; dx: number; dy: number }>;
  guides: Guide[];
  drop: DropTarget;
  marquee: Rect | null;
  draft: { from: string; to: { x: number; y: number }; over: string | null } | null;
  hover: string | null;
  tip: { x: number; y: number; title: string; body?: string; error?: boolean } | null;
  ghost: { label: string; x: number; y: number } | null;
}
export const useLive = create<Live>(() => ({ drag: null, rects: {}, measured: {}, guides: [], drop: null, marquee: null, draft: null, hover: null, tip: null, ghost: null }));
export const live = useLive.getState;
export const setLive = useLive.setState;

export const board = () => get().ws.boards[get().boardId]!;
export const toast = (text: string, undo = false) => set({ toast: { text, undo, at: Date.now() } });

export function setSettings(p: Partial<Settings>): void {
  const settings = { ...get().settings, ...p };
  localStorage.setItem('gameboard.settings', JSON.stringify(settings));
  set({ settings });
}

// ---------------------------------------------------------------- persistence
const dirty = new Set<string>();
let dirtyManifest = false;
let timer: ReturnType<typeof setTimeout> | undefined;
export const capture = new URLSearchParams(location.search).get('capture') === '1';

export async function flush(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  if (capture || (!dirty.size && !dirtyManifest)) return;
  const ids = [...dirty], m = dirtyManifest;
  dirty.clear();
  dirtyManifest = false;
  try { await saveBoards(get().ws, ids, m); } catch (e) {
    ids.forEach((i) => dirty.add(i));
    dirtyManifest ||= m;
    toast(`Could not save in this browser: ${(e as Error).message}. Save a backup from the Backup menu.`);
  }
}
function persist(ops: Op[]): void {
  for (const o of ops) {
    if (o.t === 'card' || o.t === 'conn') dirty.add(o.b);
    else if (o.t === 'board') dirty.add(o.id);
    else dirtyManifest = true;
  }
  timer ??= setTimeout(() => void flush(), 200);
}
addEventListener('pagehide', () => void flush());
document.addEventListener('visibilitychange', () => { if (document.hidden) void flush(); });

/** Keeps other tabs of the same browser in step. */
const tabs = capture ? null : new BroadcastChannel('gameboard');
type TabMessage = { ops: Op[] } | { reload: true };
tabs?.addEventListener('message', (e: MessageEvent<TabMessage>) => {
  if ('reload' in e.data) location.reload();
  else if (get().ready && get().bridge !== 'connected') adopt(applyOps(get().ws, e.data.ops), e.data.ops);
});

// ---------------------------------------------------------------- changes
/** Set by the bridge client; receives every local change so it can be forwarded. */
export const outbox: { send: ((ops: Op[], label: string) => void) | null } = { send: null };

const affectsValues = (ops: Op[], before: Workspace) => ops.some((o) => o.t === 'conn' || o.t === 'board'
  || (o.t === 'card' && (o.v?.type === 'value' || before.boards[o.b]?.cards[o.id]?.type === 'value')));

/** Swap in a new workspace, recalculating and dropping any UI state that pointed at things now gone. */
function adopt(ws: Workspace, ops: Op[]): void {
  const s = get();
  const boardId = ws.boards[s.boardId] ? s.boardId : ws.manifest.rootBoardId;
  const b = ws.boards[boardId]!;
  const sel = s.sel.filter((id) => b.cards[id]);
  set({
    ws, boardId, sel: sel.length === s.sel.length ? s.sel : sel,
    selConn: s.selConn && b.connectors[s.selConn] ? s.selConn : null,
    editing: s.editing && !s.editing.startsWith('conn:') && !b.cards[s.editing] ? null : s.editing,
    valueEdit: s.valueEdit && !b.cards[s.valueEdit.id] ? null : s.valueEdit,
    results: affectsValues(ops, s.ws) ? computeWorkspace(ws) : s.results,
  });
  if (boardId !== s.boardId) location.hash = `#/board/${boardId}`;
}

function commit(ws: Workspace, ops: Op[], label: string): void {
  // An "Undo" offer only ever means the latest change, so any newer one withdraws it.
  if (get().toast?.undo) set({ toast: null });
  adopt(ws, ops);
  persist(ops);
  tabs?.postMessage({ ops } satisfies TabMessage);
  outbox.send?.(ops, label);
}
const log = (label: string, source: Source, id = uid('h')) => {
  if (get().bridge === 'connected') return; // The bridge keeps the authoritative list.
  set({ history: [{ id, at: Date.now(), source, label }, ...get().history].slice(0, 30) });
};

/** Every user edit goes through here. `merge` folds rapid edits of one thing into a single undo step. */
export function mutate(label: string, recipe: (d: Workspace) => void, merge?: string): void {
  const before = get().ws;
  const after = transact(before, recipe);
  const ops = diffWorkspace(before, after);
  if (!ops.length) return;
  const inverse = diffWorkspace(after, before);
  const undo = get().undo;
  const last = undo[undo.length - 1];
  if (merge && last?.merge === merge && Date.now() - last.at < 1500) {
    set({ undo: [...undo.slice(0, -1), { ...last, at: Date.now(), ops: [...last.ops, ...ops], inverse: [...inverse, ...last.inverse] }], redo: [] });
  } else {
    const c: Change = { id: uid('h'), label, at: Date.now(), ops, inverse, ...(merge ? { merge } : {}) };
    set({ undo: [...undo, c].slice(-200), redo: [] });
    log(label, 'browser', c.id);
  }
  commit(after, ops, label);
}

export function undo(): void {
  const stack = get().undo;
  const c = stack[stack.length - 1];
  if (!c) return;
  set({ undo: stack.slice(0, -1), redo: [...get().redo, c] });
  commit(applyOps(get().ws, c.inverse), c.inverse, `Undo: ${c.label}`);
}
export function redo(): void {
  const stack = get().redo;
  const c = stack[stack.length - 1];
  if (!c) return;
  set({ redo: stack.slice(0, -1), undo: [...get().undo, c] });
  commit(applyOps(get().ws, c.ops), c.ops, `Redo: ${c.label}`);
}
/** Offline history: undo one change on its own, itself undoable. */
export function revertLocal(id: string): void {
  const c = get().undo.find((u) => u.id === id);
  if (!c) return toast('That change is no longer available to revert.');
  const before = get().ws;
  const after = applyOps(before, c.inverse);
  const ops = diffWorkspace(before, after);
  if (!ops.length) return toast('Nothing left to revert.');
  const label = `Reverted: ${c.label}`;
  const r: Change = { id: uid('h'), label, at: Date.now(), ops, inverse: diffWorkspace(after, before) };
  set({ undo: [...get().undo, r], redo: [], history: get().history.map((h) => (h.id === id ? { ...h, reverted: true } : h)) });
  log(label, 'browser', r.id);
  commit(after, ops, label);
}

/** A change made elsewhere (AI, disk, another browser). `pending` are our unacknowledged edits, replayed on top. */
export function applyRemote(ops: Op[], source: Source, pending: Op[][]): void {
  let ws = applyOps(get().ws, ops);
  for (const p of pending) ws = applyOps(ws, p);
  adopt(ws, ops);
  persist(ops);
  if (source === 'browser') return;
  const at = Date.now();
  const pulses = Object.fromEntries(touchedCards(ops).map((id) => [id, at]));
  if (Object.keys(pulses).length) {
    set({ pulses: { ...get().pulses, ...pulses } });
    setTimeout(() => set({ pulses: Object.fromEntries(Object.entries(get().pulses).filter(([, t]) => t > at)) }), 3200);
  }
  if (ops.some((o) => o.t === 'card' && o.b === get().boardId && o.v?.unsorted)) set({ trayOpen: true });
}

export async function replaceWorkspace(ws: Workspace): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  dirty.clear();
  dirtyManifest = false;
  const boardId = ws.boards[get().boardId] ? get().boardId : ws.manifest.rootBoardId;
  set({ ws, boardId, results: computeWorkspace(ws), undo: [], redo: [], sel: [], selConn: null, editing: null, valueEdit: null });
  if (!capture) await saveAll(ws);
}
export const reloadOtherTabs = () => tabs?.postMessage({ reload: true } satisfies TabMessage);

/** Replace everything as one ordinary, undoable, synced change. */
export function replaceAsChange(ws: Workspace, label: string): void {
  const before = get().ws;
  const ops = diffWorkspace(before, ws);
  if (!ops.length) return;
  const c: Change = { id: uid('h'), label, at: Date.now(), ops, inverse: diffWorkspace(ws, before) };
  set({ undo: [...get().undo, c], redo: [] });
  log(label, 'browser', c.id);
  commit(applyOps(before, ops), ops, label);
}
export { describeOps };

export function openBoard(id: string): void {
  if (!get().ws.boards[id]) return;
  if (location.hash !== `#/board/${id}`) location.hash = `#/board/${id}`;
}
export function syncRoute(): void {
  const id = /^#\/board\/([\w-]+)/.exec(location.hash)?.[1];
  const s = get();
  const boardId = id && s.ws.boards[id] ? id : s.ws.manifest.rootBoardId;
  if (id !== boardId) history.replaceState(null, '', `#/board/${boardId}`);
  if (boardId === s.boardId && s.ready) return;
  setLive({ measured: {}, rects: {}, drag: null, guides: [], hover: null, tip: null });
  set({ boardId, sel: [], selConn: null, editing: null, valueEdit: null, connectMode: false });
}
