import { createContext, useContext } from 'react';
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

/** Split view has two panes, 0 and 1. Each has its own board, camera and selection. */
export type PaneId = 0 | 1;
interface PaneState {
  boardId: string;
  views: Record<string, View>;
  sel: string[];
  selConn: string | null;
  connectMode: boolean;
  /** Card (or `conn:<id>`) whose text is being edited in place. */
  editing: string | null;
  /** Value Box open in the formula editor, with the uncommitted expression. */
  valueEdit: { id: string; draft: string } | null;
}
/** The pane fields at the top level belong to the active pane; `other` holds those of the second one. */
interface State extends PaneState {
  pane: PaneId;
  other: PaneState;
  /** `left` is the pane shown on the left, `ratio` its share of the width. Null in single view. */
  split: { ratio: number; left: PaneId } | null;
  ready: boolean;
  ws: Workspace;
  results: Results;
  undo: Change[];
  redo: Change[];
  history: HistoryEntry[];
  pulses: Record<string, number>;
  settings: Settings;
  bridge: BridgeStatus;
  trayOpen: boolean;
  /** Toolbar menu showing its choices. */
  menu: 'frame' | 'ui' | null;
  /** A field that takes Value Box names has the keyboard, so clicking a box inserts it. */
  picking: boolean;
  historyOpen: boolean;
  /** Frame that play mode started from, while it is on. */
  play: string | null;
  modal: Modal;
  toast: { text: string; undo?: boolean; at: number } | null;
}

const placeholder: Workspace = { manifest: { version: 1, id: 'loading', name: '', rootBoardId: 'home', assets: {} }, boards: {} };

const freshPane = (): PaneState => ({ boardId: 'home', views: {}, sel: [], selConn: null, connectMode: false, editing: null, valueEdit: null });
const paneOf = ({ boardId, views, sel, selConn, connectMode, editing, valueEdit }: PaneState): PaneState => ({ boardId, views, sel, selConn, connectMode, editing, valueEdit });

const store = create<State>(() => ({
  ...freshPane(), pane: 0, other: freshPane(), split: null, ready: false, ws: placeholder, results: new Map(),
  undo: [], redo: [], history: [], pulses: {}, settings: loadSettings(), bridge: 'offline', trayOpen: false, menu: null, picking: false, historyOpen: false, play: null, modal: null, toast: null,
}));
/** Which pane a component is in. Outside the panes it is null, which means the active one. */
export const PaneContext = createContext<PaneId | null>(null);
let scope: PaneId | null = null;
/** Run synchronous code against a given pane: get, set, live and all geometry then refer to it. */
export function inPane<T>(p: PaneId | null, fn: () => T): T {
  const before = scope;
  scope = p;
  try { return fn(); } finally { scope = before; }
}
export const currentPane = (): PaneId => scope ?? store.getState().pane;

const merged = new WeakMap<State, State>();
/** The state as one pane sees it. */
function seenBy(s: State, p: PaneId | null): State {
  if (p === null || p === s.pane) return s;
  let m = merged.get(s);
  if (!m) merged.set(s, (m = { ...s, ...s.other }));
  return m;
}
export const get = (): State => seenBy(store.getState(), scope);
export function set(p: Partial<State>): void {
  const s = store.getState();
  if (scope === null || scope === s.pane) return store.setState(p);
  const mine: Record<string, unknown> = {}, shared: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) (k in s.other ? mine : shared)[k] = v;
  store.setState({ ...shared, other: { ...s.other, ...mine } });
}
export function useStore<T>(pick: (s: State) => T): T {
  const p = useContext(PaneContext);
  return store((s) => pick(seenBy(s, p)));
}
export const onState = store.subscribe;
/** Make the second pane the active one. Use `activate` in panes.ts, which finishes any editing first. */
export function swapActive(): void {
  const s = store.getState();
  store.setState({ ...s.other, other: paneOf(s), pane: s.pane ? 0 : 1 });
}

export interface Guide { axis: 'x' | 'y'; at: number; from: number; to: number; gap?: boolean }
export type DropTarget =
  | { kind: 'column'; id: string; index: number }
  | { kind: 'board'; id: string }
  | { kind: 'tray' }
  | { kind: 'trash' }
  | { kind: 'pane'; id: PaneId }
  | null;
/** High-frequency pointer state, kept apart so dragging re-renders only what moves. */
interface Live {
  drag: { ids: Set<string>; dx: number; dy: number } | null;
  rects: Record<string, Rect>;
  measured: Record<string, { w: number; h: number; dx: number; dy: number }>;
  guides: Guide[];
  drop: DropTarget;
  /** Frame the dragged card would land in. */
  into: string | null;
  marquee: Rect | null;
  draft: { from: string; to: { x: number; y: number }; over: string | null } | null;
  hover: string | null;
  tip: { x: number; y: number; title: string; body?: string; error?: boolean } | null;
  ghost: { label: string; x: number; y: number } | null;
}
const liveStore = () => create<Live>(() => ({ drag: null, rects: {}, measured: {}, guides: [], drop: null, into: null, marquee: null, draft: null, hover: null, tip: null, ghost: null }));
const lives = [liveStore(), liveStore()] as const;
export const live = (): Live => lives[currentPane()].getState();
export const setLive = (p: Partial<Live>): void => lives[currentPane()].setState(p);
export function useLive<T>(pick: (s: Live) => T): T {
  const p = useContext(PaneContext), active = store((s) => s.pane);
  return lives[p ?? active](pick);
}
export const hideTip = () => lives.forEach((l) => { if (l.getState().tip) l.setState({ tip: null }); });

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

/** Drop whatever a pane points at that no longer exists. */
function pruned(s: PaneState, ws: Workspace): PaneState {
  const boardId = ws.boards[s.boardId] ? s.boardId : ws.manifest.rootBoardId;
  const b = ws.boards[boardId]!;
  const sel = s.sel.filter((id) => b.cards[id]);
  return {
    boardId, views: s.views, connectMode: s.connectMode, sel: sel.length === s.sel.length ? s.sel : sel,
    selConn: s.selConn && b.connectors[s.selConn] ? s.selConn : null,
    editing: s.editing && !s.editing.startsWith('conn:') && !b.cards[s.editing] ? null : s.editing,
    valueEdit: s.valueEdit && !b.cards[s.valueEdit.id] ? null : s.valueEdit,
  };
}
/** Swap in a new workspace, recalculating and dropping any UI state that pointed at things now gone. */
function adopt(ws: Workspace, ops: Op[]): void {
  const s = store.getState(), mine = pruned(s, ws);
  store.setState({ ...mine, other: pruned(s.other, ws), ws, results: affectsValues(ops, s.ws) ? computeWorkspace(ws) : s.results });
  if (mine.boardId !== s.boardId) showHash(mine.boardId);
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
  const s = store.getState(), reset = { sel: [], selConn: null, editing: null, valueEdit: null };
  store.setState({ ...pruned(s, ws), ...reset, other: { ...pruned(s.other, ws), ...reset }, ws, results: computeWorkspace(ws), undo: [], redo: [] });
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

// ---------------------------------------------------------------- navigation
const hashOf = (id: string) => `#/board/${id}`;
/** The address follows the active pane without adding a step to the browser's Back button. */
export const showHash = (id: string) => { if (!capture && location.hash !== hashOf(id)) history.replaceState(null, '', hashOf(id)); };
function show(boardId: string): void {
  setLive({ measured: {}, rects: {}, drag: null, guides: [], into: null, hover: null, tip: null, draft: null });
  set({ boardId, sel: [], selConn: null, editing: null, valueEdit: null, connectMode: false });
}
/** Open a board in the active pane. */
export function openBoard(id: string): void {
  if (!get().ws.boards[id]) return;
  if (location.hash !== hashOf(id)) history.pushState(null, '', hashOf(id));
  if (get().boardId !== id) show(id);
}
export function syncRoute(): void {
  const id = /^#\/board\/([\w-]+)/.exec(location.hash)?.[1];
  const s = get();
  const boardId = id && s.ws.boards[id] ? id : s.ws.manifest.rootBoardId;
  if (id !== boardId) showHash(boardId);
  if (boardId !== s.boardId || !s.ready) show(boardId);
}
