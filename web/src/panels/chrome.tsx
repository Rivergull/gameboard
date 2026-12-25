import {
  AppWindow, Archive, Badge as BadgeIcon, Check, CheckSquare, ChevronRight, CircleHelp, Columns3, Copy, Download, FileJson, FolderInput, Grid3x3, History, Home, Image as ImageIcon, Inbox, LayoutDashboard, Link2, LoaderCircle, Maximize,
  Minus, Monitor, Moon, MoveUpRight, PanelTop, Play, Plug, PlugZap, Plus, RectangleHorizontal, Redo2, Smartphone, SquareMousePointer, Tablet, TextCursor, RotateCcw, Settings2, SquareSplitHorizontal, StickyNote, Sun, Trash2, Undo2, Variable, X, type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { breadcrumbs, FRAME_PRESETS, renameBoard, skillBody, UI_DEFAULTS, type Board, type FramePreset, type UiKind } from '@gameboard/shared';
import skill from '../../../skills/gameboard/SKILL.md?raw';
import { pickImages } from '../assets.ts';
import { exportJson, exportPng, restoreBackup, saveBackup } from '../backup.ts';
import { connectBridge, disconnectBridge, pull, push, revertRemote } from '../bridge.ts';
import { CardView } from '../canvas/CardView.tsx';
import { fitContent, toWorld, zoomAt } from '../canvas/geometry.ts';
import { startPlay } from '../flow.ts';
import { createAt, createFrame, createUi, deleteCards, dropAt, formulaHooks, freeSpot, linkable, linkSelection, TOOL_LABEL, type Tool } from '../canvas/interact.ts';
import { EditableText } from '../cards/shared.tsx';
import { get, live, mutate, openBoard, redo, revertLocal, set, setLive, setSettings, toast, undo, useLive, useStore, type Settings } from '../store.ts';
import { activateAt, toggleSplit } from '../panes.ts';
import { deleteConnector } from './SelectionBar.tsx';

const report = (p: Promise<unknown>) => void p.catch((e: Error) => toast(e.message));

function Menu({ label, icon: I, children, align = 'right' }: { label: string; icon: LucideIcon; children: ReactNode; align?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    addEventListener('pointerdown', close, true);
    addEventListener('keydown', esc);
    return () => { removeEventListener('pointerdown', close, true); removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <button className={`top-btn ${open ? 'bg-hover' : ''}`} aria-expanded={open} aria-haspopup="menu" title={label} onClick={() => setOpen(!open)}><I size={17} /><span className="hidden lg:inline">{label}</span></button>
      {open && <div role="menu" className={`panel absolute top-full mt-1.5 w-72 p-1.5 ${align === 'right' ? 'right-0' : 'left-0'}`} onClick={(e) => { if ((e.target as Element).closest('[data-close]')) setOpen(false); }}>{children}</div>}
    </div>
  );
}
const Item = ({ icon: I, title, note, onClick }: { icon: LucideIcon; title: string; note?: string; onClick: () => void }) => (
  <button role="menuitem" data-close className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left text-[13.5px] hover:bg-hover" onClick={onClick}>
    <I size={16} className="mt-0.5 shrink-0 text-muted" /><span>{title}{note && <span className="block text-[12px] leading-4 text-muted">{note}</span>}</span>
  </button>
);
const Toggle = ({ k, title, note }: { k: 'dark' | 'grid' | 'autoLinks'; title: string; note?: string }) => {
  const on = useStore((s) => s.settings[k]);
  return (
    <label className="flex cursor-pointer items-start gap-2.5 rounded-md px-2.5 py-2 text-[13.5px] hover:bg-hover">
      <input type="checkbox" className="mt-1 accent-[var(--accent)]" checked={on} onChange={(e) => setSettings({ [k]: e.target.checked })} /><span>{title}{note && <span className="block text-[12px] leading-4 text-muted">{note}</span>}</span>
    </label>
  );
};

function Crumb({ b, last, root }: { b: Board; last: boolean; root: boolean }) {
  const [edit, setEdit] = useState(false);
  const over = useLive((s) => s.drop?.kind === 'board' && s.drop.id === b.id);
  const cls = `flex h-8 min-w-0 items-center gap-1.5 rounded-md px-2 text-[14px] ${last ? 'font-semibold' : 'text-ink-2 hover:bg-hover'} ${over ? 'bg-hover ring-2 ring-accent' : ''}`;
  const inner = <>{root ? <Home size={15} className="shrink-0" /> : <i className="h-3.5 w-3.5 shrink-0 rounded" style={{ background: `var(--solid-${b.color})` }} />}</>;
  if (last) return (
    <div className={cls} title="Double-click to rename" onDoubleClick={() => setEdit(true)}>{inner}
      <EditableText value={b.title} editing={edit} selectAll className={edit ? 'min-w-40' : 'truncate'} onDone={() => setEdit(false)} onSave={(v) => mutate('Renamed board', (d) => renameBoard(d, b.id, v.trim() || 'Untitled board'), `title-${b.id}`)} />
    </div>
  );
  return <button className={cls} data-drop="board" data-drop-id={b.id} onClick={() => openBoard(b.id)}>{inner}<span className="truncate">{b.title}</span></button>;
}

export function TopBar() {
  const ws = useStore((s) => s.ws), boardId = useStore((s) => s.boardId);
  const canUndo = useStore((s) => s.undo.length > 0), canRedo = useStore((s) => s.redo.length > 0);
  const bridge = useStore((s) => s.bridge), settings = useStore((s) => s.settings), historyOpen = useStore((s) => s.historyOpen), split = useStore((s) => !!s.split);
  const crumbs = breadcrumbs(ws, boardId), hasScreens = Object.values(ws.boards[boardId]?.cards ?? {}).some((c) => c.type === 'frame' && !c.unsorted);
  const badge = { offline: ['Browser Offline Mode', 'bg-muted', Plug], connecting: ['Connecting to bridge…', 'bg-warn', LoaderCircle], connected: ['Local AI Bridge: Connected', 'bg-good', PlugZap], conflict: ['Choose a version', 'bg-warn', PlugZap] }[bridge] as [string, string, LucideIcon];
  return (
    <header className="absolute inset-x-0 top-0 z-40 flex h-[52px] items-center gap-2 border-b border-line bg-surface pl-3 pr-2" data-chrome>
      <nav aria-label="Boards" className="flex min-w-0 flex-1 items-center">
        {crumbs.map((b, i) => <div key={b.id} className="flex min-w-0 items-center">{i > 0 && <ChevronRight size={14} className="mx-0.5 shrink-0 text-muted" />}<Crumb b={b} root={!i} last={i === crumbs.length - 1} /></div>)}
      </nav>
      <button className="top-btn" onClick={() => set({ modal: bridge === 'conflict' ? 'conflict' : 'bridge' })} title="Local AI Bridge" data-testid="bridge-badge">
        <span className={`h-2 w-2 rounded-full ${badge[1]}`} /><span className="hidden md:inline">{badge[0]}</span>
      </button>
      <span className="mx-1 h-5 w-px bg-line" />
      {hasScreens && <button className="top-btn" aria-label="Play" title="Play: click through your screens (P)" onClick={startPlay}><Play size={16} /><span className="hidden lg:inline">Play</span></button>}
      <button className={`top-btn ${split ? 'bg-hover !text-accent' : ''}`} aria-label="Split view" title={`${split ? 'Close split view' : 'Split view: two boards side by side'} (Alt+S)`} aria-pressed={split} onClick={toggleSplit}><SquareSplitHorizontal size={17} /></button>
      <button className="top-btn" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!canUndo} onClick={undo}><Undo2 size={17} /></button>
      <button className="top-btn" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!canRedo} onClick={redo}><Redo2 size={17} /></button>
      <button className={`top-btn ${historyOpen ? 'bg-hover' : ''}`} aria-label="History" title="History and AI changes" aria-expanded={historyOpen} onClick={() => set({ historyOpen: !historyOpen })}><History size={17} /></button>
      <Menu label="Backup" icon={Archive}>
        <Item icon={Download} title="Save full backup" note="All boards and images in one .gcanvas.zip" onClick={() => report(saveBackup())} />
        <Item icon={FolderInput} title="Restore backup…" note="Replace everything, or add as a sub-board" onClick={pickBackup} />
        <div className="my-1 border-t border-line" />
        <Item icon={ImageIcon} title="Export this board as PNG" onClick={() => report(exportPng())} />
        <Item icon={FileJson} title="Export this board as JSON" onClick={() => report(exportJson())} />
      </Menu>
      <Menu label="View" icon={Settings2}>
        <Toggle k="dark" title="Dark mode" /><Toggle k="grid" title="Snap to grid" note="Shortcut G. Hold Alt while dragging to skip snapping." /><Toggle k="autoLinks" title="Show automatic formula links" note="Dotted arrows added when a formula uses another box" />
        <div className="px-2.5 pb-1.5 pt-2 text-[13.5px]">Scroll wheel
          <div className="mt-1.5 flex gap-1">{([['auto', 'Automatic'], ['zoom', 'Zoom'], ['pan', 'Pan']] as [Settings['wheel'], string][]).map(([v, t]) => <button key={v} className={`pill ${settings.wheel === v ? 'is-active' : ''}`} aria-pressed={settings.wheel === v} onClick={() => setSettings({ wheel: v })}>{t}</button>)}</div>
        </div>
      </Menu>
      <button className="top-btn" aria-label={settings.dark ? 'Light mode' : 'Dark mode'} title={settings.dark ? 'Light mode' : 'Dark mode'} onClick={() => setSettings({ dark: !settings.dark })}>{settings.dark ? <Sun size={17} /> : <Moon size={17} />}</button>
      <button className="top-btn" aria-label="Shortcuts" title="Shortcuts (?)" onClick={() => set({ modal: 'help' })}><CircleHelp size={17} /></button>
    </header>
  );
}
function pickBackup(): void {
  const i = document.createElement('input');
  i.type = 'file';
  i.accept = '.zip,.gcanvas';
  i.onchange = () => { if (i.files?.[0]) set({ modal: { restore: i.files[0] } }); };
  i.click();
}

const TOOLS: [Tool, LucideIcon, string][] = [
  ['note', StickyNote, 'N'], ['value', Variable, 'V'], ['image', ImageIcon, 'I'], ['board', LayoutDashboard, 'B'], ['column', Columns3, 'C'], ['line', MoveUpRight, 'L'], ['checklist', CheckSquare, 'T'], ['frame', Monitor, 'F'], ['ui', SquareMousePointer, 'U'],
];
type Preset = (typeof FRAME_PRESETS)[number];
/** One thing the toolbar can add: a plain tool, a screen size or an interface element. */
type Piece = { tool: Tool; label: string; screen?: Preset; ui?: UiKind };
const SCREEN_ICON: Record<FramePreset, LucideIcon> = { desktop: Monitor, fullhd: Monitor, phone: Smartphone, phone_landscape: RectangleHorizontal, tablet: Tablet, popup: AppWindow };
const UI_PIECES: [UiKind, string, LucideIcon][] = [['panel', 'Panel', PanelTop], ['button', 'Button', RectangleHorizontal], ['bar', 'Progress bar', LoaderCircle], ['badge', 'Badge', BadgeIcon], ['text', 'Text', TextCursor], ['divider', 'Divider', Minus]];
const SIZE: Partial<Record<Tool, [number, number]>> = { value: [180, 100], board: [140, 124], column: [280, 120], checklist: [250, 110] };

export function activateTool(tool: Tool): void {
  if (tool === 'line' && linkable().length > 1) return linkSelection();
  if (tool === 'line') {
    formulaHooks.commit?.();
    return set({ connectMode: !get().connectMode, sel: [], selConn: null });
  }
  if (tool === 'frame' || tool === 'ui') return set({ menu: get().menu === tool ? null : tool });
  const [w, h] = SIZE[tool] ?? [240, 60];
  if (tool === 'image') return pickImages(() => freeSpot(220, 220));
  createAt(tool, freeSpot(w, h));
}

export function Toolbar() {
  const connecting = useStore((s) => s.connectMode);
  const trashing = useLive((s) => s.drop?.kind === 'trash');
  const menu = useStore((s) => s.menu), bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const away = (e: PointerEvent) => { if (!bar.current?.contains(e.target as Node)) set({ menu: null }); };
    addEventListener('pointerdown', away, true);
    return () => removeEventListener('pointerdown', away, true);
  }, [menu]);
  const add = (p: Piece) => {
    set({ menu: null });
    if (p.screen) createFrame(p.screen); else if (p.ui) createUi(p.ui); else activateTool(p.tool);
  };
  const down = (e: React.PointerEvent, piece: Piece) => {
    const { tool } = piece;
    if (e.button) return;
    e.preventDefault();
    const x0 = e.clientX, y0 = e.clientY;
    let dragging = false;
    const move = (ev: PointerEvent) => {
      if (!dragging && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      if (!dragging) set({ menu: null });
      dragging = true;
      activateAt(ev.clientX, ev.clientY);
      setLive({ ghost: { label: piece.label, x: ev.clientX, y: ev.clientY }, drop: tool === 'line' ? null : keepColumn(dropAt(ev.clientX, ev.clientY, new Set(), new Set([tool]))) });
    };
    const up = (ev: PointerEvent) => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      const drop = keepColumn(live().drop);
      setLive({ ghost: null, drop: null });
      if (!dragging) {
        // A plain tool closes any open menu; Frame and UI toggle their own.
        if (piece.screen || piece.ui) return add(piece);
        if (tool !== 'frame' && tool !== 'ui') set({ menu: null });
        return activateTool(tool);
      }
      if (document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-chrome]')) return;
      const p = toWorld(ev.clientX, ev.clientY);
      if (tool === 'frame') return createFrame(piece.screen ?? FRAME_PRESETS[0], p);
      if (tool === 'ui') return createUi(piece.ui ?? 'panel', p, drop);
      const at = tool === 'line' ? p : { x: p.x - (SIZE[tool]?.[0] ?? 240) / 2, y: p.y - 20 };
      if (tool === 'image') pickImages(() => p); else createAt(tool, at, drop);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  };
  const choice = (p: Piece, I: LucideIcon, note?: string) => (
    <button key={p.label} role="menuitem" className="flex w-full touch-none items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] hover:bg-hover" onPointerDown={(e) => down(e, p)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); add(p); } }}><I size={16} className="shrink-0 text-muted" /><span className="flex-1">{p.label}</span>{note && <span className="tabular-nums text-muted">{note}</span>}</button>
  );
  return (
    <div ref={bar} className="panel absolute left-3 top-1/2 z-[36] flex w-[60px] -translate-y-1/2 flex-col items-center py-1.5" role="toolbar" aria-label="Add to board" data-chrome>
      {menu && (
        <div role="menu" aria-label={menu === 'frame' ? 'Add a screen' : 'Add a UI element'} data-testid="tool-menu" className="panel absolute bottom-12 left-[66px] w-64 p-1.5">
          {menu === 'frame' ? FRAME_PRESETS.map((s) => choice({ tool: 'frame', label: s.label, screen: s }, SCREEN_ICON[s.id], `${s.w} × ${s.h}`))
            : UI_PIECES.map(([ui, label, I]) => choice({ tool: 'ui', label, ui }, I, ui === 'text' ? undefined : `${UI_DEFAULTS[ui].w} × ${UI_DEFAULTS[ui].h}`))}
          <p className="px-2.5 pb-1 pt-1.5 text-[12px] leading-4 text-muted">Click to add, or drag onto the board.</p>
        </div>
      )}
      {TOOLS.map(([t, I, k]) => (
        <button key={t} className={`tool ${(t === 'line' && connecting) || t === menu ? 'is-active' : ''}`} aria-haspopup={t === 'frame' || t === 'ui' ? 'menu' : undefined} aria-expanded={t === 'frame' || t === 'ui' ? menu === t : undefined} title={t === 'line' ? 'Line (L). Links the selected cards, or click one card and then another' : `${TOOL_LABEL[t]} (${k}). Click, or drag onto the board`} onPointerDown={(e) => down(e, { tool: t, label: TOOL_LABEL[t] })}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activateTool(t); } }}><I size={19} strokeWidth={1.75} /><span>{t === 'value' ? 'Value' : t === 'checklist' ? 'To-do' : t === 'frame' ? 'Frame' : t === 'ui' ? 'UI' : TOOL_LABEL[t]}</span></button>
      ))}
      <span className="my-1 h-px w-8 bg-line" />
      <button className={`tool ${trashing ? '!bg-bad !text-white' : ''}`} data-drop="trash" title="Drag cards here, or click to delete the selection (Del)" onClick={deleteSelection}><Trash2 size={19} strokeWidth={1.75} /><span>Trash</span></button>
    </div>
  );
}
const keepColumn = <T extends { kind: string } | null>(d: T) => (d?.kind === 'column' ? d : null);
export function deleteSelection(): void {
  const s = get();
  if (s.selConn) deleteConnector(s.selConn);
  else if (s.sel.length) deleteCards(s.sel);
}

export function ZoomPill() {
  const z = useStore((s) => s.views[s.boardId]?.z ?? 1);
  return (
    <div className="panel absolute bottom-4 left-1/2 z-20 flex h-9 -translate-x-1/2 items-center px-1 text-[13px]" data-chrome>
      <button className="icon-btn" aria-label="Zoom out" onClick={() => zoomAt(z / 1.2)}><Minus size={15} /></button>
      <button className="h-7 w-14 rounded tabular-nums hover:bg-hover" title="Reset to 100% (Ctrl+0)" onClick={() => zoomAt(1)}>{Math.round(z * 100)}%</button>
      <button className="icon-btn" aria-label="Zoom in" onClick={() => zoomAt(z * 1.2)}><Plus size={15} /></button>
      <span className="mx-1 h-4 w-px bg-line" />
      <button className="icon-btn" aria-label="Fit content" title="Fit content (Z)" onClick={() => fitContent()}><Maximize size={14} /></button>
      <GridButton />
    </div>
  );
}
function GridButton() {
  const on = useStore((s) => s.settings.grid);
  return <button className={`icon-btn ${on ? 'is-active' : ''}`} aria-label="Snap to grid" title="Snap to grid (G)" aria-pressed={on} onClick={() => setSettings({ grid: !on })}><Grid3x3 size={14} /></button>;
}

export function Tray() {
  const open = useStore((s) => s.trayOpen), b = useStore((s) => s.ws.boards[s.boardId]), historyOpen = useStore((s) => s.historyOpen);
  const over = useLive((s) => s.drop?.kind === 'tray');
  const cards = Object.values(b?.cards ?? {}).filter((c) => c.unsorted);
  const split = useStore((s) => !!s.split);
  const right = historyOpen && !split ? 'right-[332px]' : 'right-3', top = split ? 'top-3' : 'top-16';
  if (!open) return <button data-chrome data-drop="tray" className={`panel absolute z-20 flex h-9 items-center gap-1.5 px-3 text-[13px] ${right} ${top} ${over ? 'ring-2 ring-accent' : ''} ${cards.length ? 'font-semibold' : 'text-ink-2'}`} onClick={() => set({ trayOpen: true })}><Inbox size={15} />{cards.length} Unsorted</button>;
  return (
    <aside className={`panel absolute bottom-16 z-20 flex w-[264px] flex-col ${right} ${top} ${over ? 'ring-2 ring-accent' : ''}`} data-chrome data-drop="tray" data-scroll aria-label="Unsorted tray">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-line pl-3.5 pr-1.5 text-[13.5px] font-semibold">{cards.length} Unsorted<button className="icon-btn" aria-label="Close tray" onClick={() => set({ trayOpen: false })}><X size={15} /></button></div>
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {cards.map((c) => <CardView key={c.id} card={c} tray />)}
        {!cards.length && <p className="px-1 pt-2 text-[13px] leading-5 text-muted">Cards that need a home wait here: things an AI adds without a position, and cards you drop onto another board. Drag them onto the canvas.</p>}
      </div>
    </aside>
  );
}

const ago = (t: number) => { const s = Math.max(0, (Date.now() - t) / 1000); return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : new Date(t).toLocaleDateString(); };
export function HistoryDrawer() {
  const open = useStore((s) => s.historyOpen), items = useStore((s) => s.history), connected = useStore((s) => s.bridge === 'connected');
  const [aiOnly, setAiOnly] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => { if (!open) return; const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, [open]);
  if (!open) return null;
  const list = items.filter((h) => !aiOnly || h.source === 'ai');
  return (
    <aside className="absolute bottom-0 right-0 top-[52px] z-30 flex w-[320px] flex-col border-l border-line bg-surface" data-chrome data-scroll aria-label="History">
      <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-line pl-4 pr-2">
        <h2 className="flex-1 text-[14px] font-semibold">History</h2>
        <button className={`pill ${aiOnly ? 'is-active' : ''}`} aria-pressed={aiOnly} onClick={() => setAiOnly(!aiOnly)}>AI changes</button>
        <button className="icon-btn" aria-label="Close history" onClick={() => set({ historyOpen: false })}><X size={15} /></button>
      </div>
      <ol className="flex-1 overflow-y-auto">
        {list.map((h) => (
          <li key={h.id} className="group/h border-b border-line px-4 py-2.5 text-[13px]">
            <div className={h.reverted ? 'text-muted line-through' : ''}>{h.label}</div>
            <div className="mt-1 flex items-center gap-2 text-[12px] text-muted">
              <span className={h.source === 'ai' ? 'font-medium text-ai' : ''}>{{ ai: 'AI', browser: 'You', disk: 'File edit' }[h.source]}</span><span>{ago(h.at)}</span><span className="flex-1" />
              {connected && <button className="link opacity-0 focus:opacity-100 group-hover/h:opacity-100" title="Return the whole workspace to how it was just before this change" onClick={() => report(revertRemote(h.id, 'restore'))}>Restore before</button>}
              {!h.reverted && <button className="link inline-flex items-center gap-1" title="Undo only this change" onClick={() => (connected ? report(revertRemote(h.id, 'change')) : revertLocal(h.id))}><RotateCcw size={11} />Revert</button>}
            </div>
          </li>
        ))}
        {!list.length && <li className="p-4 text-[13px] leading-5 text-muted">{aiOnly ? 'No AI changes yet. Connect the Local AI Bridge and ask your agent to edit a board.' : 'Changes you make show up here.'}</li>}
      </ol>
    </aside>
  );
}

const KEYS: [string, string][] = [
  ['Double-click', 'New note, open board, or edit card'], ['Space + drag', 'Pan (also middle mouse, or two fingers)'], ['Scroll wheel', 'Zoom at the cursor'], ['Z', 'Fit content'], ['Ctrl 0', 'Zoom to 100%'],
  ['N V I B C T', 'Note, Value, Image, Board, Column, To-do'], ['L', 'Link the selected cards into the last one, or pick two cards to link'], ['Ctrl or Shift click', 'Add to or remove from selection'], ['Alt while dragging', 'Skip snapping'], ['G', 'Snap to grid'], ['Alt S', 'Split view: two boards side by side'],
  ['F', 'Add a screen frame'], ['U', 'Add a UI element'], ['] and [', 'Bring to front, send to back (one step with Ctrl)'], ['Ctrl G', 'Group. Ungroup with Ctrl Shift G'], ['Ctrl Shift L', 'Lock or unlock'],
  ['P', 'Play: click through screens. Esc stops, Backspace goes back, H shows what is clickable'],
  ['Arrows', 'Nudge 1 px, with Shift 10 px'], ['Enter', 'Edit the selected card'], ['Ctrl D', 'Duplicate'], ['Ctrl C, Ctrl V', 'Copy and paste cards, images or text'], ['Ctrl Z, Ctrl Shift Z', 'Undo and redo'], ['Delete', 'Delete selection'],
];
/** For chats in the browser. Agents connected through the bridge get the same guide by themselves. The button reports back itself, since toasts sit behind an open dialog. */
function CopyGuide() {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  useEffect(() => { if (state === 'idle') return; const t = setTimeout(() => setState('idle'), 3000); return () => clearTimeout(t); }, [state]);
  const copy = async () => { try { await navigator.clipboard.writeText(skillBody(skill)); setState('done'); } catch { setState('failed'); } };
  return (
    <div className="mt-4 flex items-center justify-between gap-4 border-t border-line pt-4">
      <p className="text-[12.5px] leading-5 text-muted" role="status">{state === 'done' ? 'Copied. Paste it into your AI chat.' : state === 'failed' ? 'Your browser blocked copying. Allow clipboard access and try again.' : 'Agents connected over MCP get the GameBoard guide by themselves. For an AI chat in the browser, copy it and paste it in.'}</p>
      <button className="btn shrink-0" onClick={() => void copy()}>{state === 'done' ? <Check size={15} /> : <Copy size={15} />}Copy AI Guide</button>
    </div>
  );
}
function Dialog({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current!.showModal(); }, []);
  return (
    <dialog ref={ref} data-chrome className={`panel m-auto ${wide ? 'w-[620px]' : 'w-[460px]'} max-w-[calc(100vw-32px)] p-5 text-ink backdrop:bg-black/35`} onCancel={(e) => { e.preventDefault(); onClose(); }}
      onKeyDown={(e) => e.stopPropagation()} onPointerDown={(e) => { if (e.target === ref.current && e.nativeEvent.offsetY < 0) onClose(); }}>
      <div className="mb-3 flex items-center justify-between"><h2 className="text-[17px] font-semibold">{title}</h2><button className="icon-btn" aria-label="Close" onClick={onClose}><X size={16} /></button></div>
      <div className="text-[14px] leading-6">{children}</div>
    </dialog>
  );
}

export function Modals() {
  const modal = useStore((s) => s.modal), bridge = useStore((s) => s.bridge), bridgeUrl = useStore((s) => s.settings.bridgeUrl);
  const [busy, setBusy] = useState(false);
  const close = () => set({ modal: null });
  const run = (p: Promise<unknown>) => { setBusy(true); void p.then(close, (e: Error) => toast(e.message)).finally(() => setBusy(false)); };
  if (!modal) return null;
  if (modal === 'help') return (
    <Dialog title="Shortcuts" onClose={close} wide><dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-[13.5px] sm:grid-cols-2">{KEYS.map(([k, t]) => <div key={k} className="flex items-baseline gap-2"><dt className="shrink-0"><kbd>{k}</kbd></dt><dd className="leading-5 text-ink-2">{t}</dd></div>)}</dl><CopyGuide /></Dialog>
  );
  if (modal === 'conflict') return (
    <Dialog title="Two versions of this workspace" onClose={close}>
      <p>This browser and the <code>workspace</code> folder have both changed since they last matched. Which one should win?</p>
      <div className="mt-4 grid gap-2">
        <button className="choice" disabled={busy} onClick={() => run(pull())}><b>Use the folder version</b><span>Replaces the boards in this browser.</span></button>
        <button className="choice" disabled={busy} onClick={() => run(push())}><b>Use this browser’s version</b><span>Replaces the folder. The old version stays in the bridge history.</span></button>
      </div>
      <div className="mt-4 flex items-center justify-between"><button className="btn" onClick={() => report(saveBackup())}><Download size={15} />Back up this browser first</button><button className="btn" onClick={() => { disconnectBridge(); close(); }}>Stay offline</button></div>
    </Dialog>
  );
  if (modal === 'bridge') return (
    <Dialog title="Local AI Bridge" onClose={close}>
      {bridge === 'connected' ? <p>Connected. Changes sync both ways with the <code>workspace</code> folder, and AI edits appear here as they happen.</p>
        : <p>Without the bridge, everything is saved in this browser. To let Claude Code, agy or Gemini CLI see and edit your boards, run this in the project folder, then connect:</p>}
      {bridge !== 'connected' && <pre className="my-3 rounded-md bg-hover px-3 py-2 font-mono text-[13px]">npm run bridge</pre>}
      <label className="mt-3 block text-[13px] text-muted">Bridge address<input className="input mt-1 !h-9" value={bridgeUrl} disabled={bridge !== 'offline'} onChange={(e) => setSettings({ bridgeUrl: e.target.value })} /></label>
      <div className="mt-4 flex justify-end gap-2">
        {bridge === 'offline' ? <button className="btn btn-primary" onClick={() => { setSettings({ bridgeAuto: true }); connectBridge(); }}><Link2 size={15} />Connect</button>
          : <button className="btn" onClick={disconnectBridge}>{bridge === 'connecting' ? 'Cancel' : 'Disconnect'}</button>}
      </div>
      {bridge === 'offline' && <p className="mt-3 text-[12.5px] leading-5 text-muted">Your browser may ask permission to reach devices on your local network. Works best in Chrome and Edge.</p>}
      <CopyGuide />
    </Dialog>
  );
  return (
    <Dialog title="Restore backup" onClose={close}>
      <p className="break-words"><b className="font-semibold">{modal.restore.name}</b></p>
      <div className="mt-3 grid gap-2">
        <button className="choice" disabled={busy} onClick={() => run(restoreBackup(modal.restore, 'import'))}><b>Import as new sub-board</b><span>Keeps everything you have and adds the backup to this board.</span></button>
        <button className="choice" disabled={busy} onClick={() => run(restoreBackup(modal.restore, 'replace'))}><b>Replace workspace</b><span>Swaps all boards for the backup. You can undo this.</span></button>
      </div>
    </Dialog>
  );
}

export function Overlays() {
  const t = useStore((s) => s.toast), tip = useLive((s) => s.tip), ghost = useLive((s) => s.ghost), connecting = useStore((s) => s.connectMode), linking = useLive((s) => !!s.draft), split = useStore((s) => !!s.split), editing = useStore((s) => !!s.valueEdit);
  useEffect(() => { if (!t) return; const x = setTimeout(() => set({ toast: null }), t.undo ? 7000 : 4500); return () => clearTimeout(x); }, [t]);
  return (
    <>
      <div aria-live="polite" className="pointer-events-none absolute bottom-16 left-1/2 z-50 -translate-x-1/2">
        {t && <div className="pointer-events-auto flex max-w-[480px] items-center gap-3 rounded-lg bg-[#262b3a] px-4 py-2.5 text-[13.5px] text-white shadow-pop" data-chrome>{t.text}{t.undo && <button className="font-semibold underline underline-offset-2" onClick={() => { undo(); set({ toast: null }); }}>Undo</button>}</div>}
      </div>
      {connecting && <div className={`pointer-events-none absolute left-1/2 z-20 -translate-x-1/2 rounded-full ${split ? 'top-[100px]' : 'top-16'} bg-[#262b3a] px-4 py-1.5 text-[13px] text-white`} data-chrome>{linking ? 'Now click the card to link it to.' : 'Click the card to link from.'} Esc to stop.</div>}
      {tip && !editing && <div role="tooltip" className="pointer-events-none fixed z-50 max-w-sm -translate-x-1/2 rounded-md bg-[#262b3a] px-3 py-2 text-[12.5px] leading-5 text-white shadow-pop" style={{ left: tip.x, top: tip.y }}><div className={`break-words font-mono ${tip.error ? 'text-[#ffb4a8]' : ''}`}>{tip.title}</div>{tip.body && <div className="text-white/80">{tip.body}</div>}</div>}
      {ghost && <div className="pointer-events-none fixed z-50 rounded-md border border-accent bg-surface px-4 py-2.5 text-[13px] shadow-pop" style={{ left: ghost.x + 8, top: ghost.y + 8 }}>{ghost.label}</div>}
    </>
  );
}
