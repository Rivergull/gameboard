import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalSpaceAround, AlignStartHorizontal, AlignStartVertical,
  AlignVerticalSpaceAround, ArrowDown, ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUp, ArrowUpToLine, Bold, Columns3, Copy, CornerDownRight, Droplet, FolderOpen, Frame, Group, Heading, Italic, Layers, Link2, Lock, LockOpen, Proportions, ScanLine, List, Minus, MousePointerClick, MoveHorizontal, PencilLine, PictureInPicture2, Play, Spline,
  Slash, Trash2, Type, Ungroup, Variable, type LucideIcon,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  alignRects, BOARD_ICONS, editCard, COLORS, distributeRects, FRAME_PRESETS, framesOf, groupIntoColumn, layerOfCard, placeCard, screensOf, settle, topLevel, unionRect,
  type Align, type Card, type Color, type Connector, type FrameCard, type Placed, type Positions, type UiColor,
} from '@gameboard/shared';
import { flowOf, setClick, setOpens, startPlay } from '../flow.ts';
import { arrangeable, canGroup, canUngroup, groupSelection, moveLayer, toggleLock, ungroupSelection } from '../arrange.ts';
import { openCard } from '../canvas/CardView.tsx';
import { floatX, insets, rectOf, routeOf, viewportEl } from '../canvas/geometry.ts';
import { deleteCards, linkable, linkSelection } from '../canvas/interact.ts';
import { duplicate } from '../clipboard.ts';
import { noteEditor, type Format } from '../cards/Note.tsx';
import { uiColor } from '../cards/mockup.tsx';
import { patch } from '../cards/shared.tsx';
import { GLYPHS } from '../icons.tsx';
import { board, get, mutate, openBoard, set, useLive, useStore } from '../store.ts';

export function Btn({ icon: I, label, onClick, active, danger }: { icon: LucideIcon; label: string; onClick: () => void; active?: boolean; danger?: boolean }) {
  return <button className={`icon-btn ${active ? 'is-active' : ''} ${danger ? 'hover:!text-bad' : ''}`} aria-label={label} title={label} aria-pressed={active} onPointerDown={(e) => e.preventDefault()} onClick={onClick}><I size={16} /></button>;
}
const Sep = () => <span className="mx-0.5 h-5 w-px bg-line" />;

/** Open state for a small menu that closes on Escape or a press anywhere else. */
function usePopover(): [boolean, (v: boolean) => void, RefObject<HTMLDivElement | null>] {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const press = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    // Only the menu closes: the selection behind it stays.
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    addEventListener('pointerdown', press, true);
    addEventListener('keydown', key, true);
    return () => { removeEventListener('pointerdown', press, true); removeEventListener('keydown', key, true); };
  }, [open]);
  return [open, setOpen, ref];
}

/** Where a menu opens from the toolbar: on the far side from the card, so the card stays visible, unless there is no room there. */
function useMenuPlace(open: boolean, ref: RefObject<HTMLDivElement | null>) {
  const pop = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: 0, top: 0 });
  useLayoutEffect(() => {
    if (!open) return;
    const b = ref.current!.getBoundingClientRect(), { offsetWidth: w, offsetHeight: h } = pop.current!;
    const ceiling = viewportEl()!.getBoundingClientRect().top + insets().top;
    const below = !!ref.current!.closest('[data-below]'), roomAbove = b.top - h - 12 >= ceiling, roomBelow = b.bottom + h + 20 <= innerHeight;
    const x = Math.min(innerWidth - w - 8, Math.max(84, b.left + b.width / 2 - w / 2));
    setAt({ left: x - b.left, top: (below && roomBelow) || !roomAbove ? b.height + 12 : -h - 12 });
  }, [open, ref]);
  return { pop, at };
}

const PALETTE: UiColor[] = [...COLORS, 'black'];
/** One droplet showing the current colour; a click opens the palette. */
function ColorDrop({ value, onPick, kind, label = 'Colour' }: { value?: UiColor; onPick: (c: UiColor) => void; kind: 'tint' | 'solid' | 'line' | 'ui' | 'text'; label?: string }) {
  const [open, setOpen, ref] = usePopover();
  const { pop, at } = useMenuPlace(open, ref);
  const mock = kind === 'ui' || kind === 'text', shade = (c: UiColor) => `var(--${kind === 'ui' ? 'solid' : kind}-${c})`;
  return (
    <div className="relative" ref={ref}>
      <button className={`icon-btn ${open ? 'is-active' : ''}`} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} data-testid="color-drop" onPointerDown={(e) => e.preventDefault()} onClick={() => setOpen(!open)}>
        <Droplet size={18} strokeWidth={1.6} className="text-ink-2" fill={value ? shade(value) : kind === 'line' ? 'var(--wire)' : 'none'} />
      </button>
      {open && (
        <div ref={pop} role="menu" aria-label={label} data-testid="color-menu" className="panel absolute z-10 grid w-max grid-cols-6 gap-2 p-2.5" style={at}>
          {(mock ? PALETTE : COLORS).filter((c) => kind === 'tint' || mock || c !== 'white').map((c) => (
            <button key={c} role="menuitemradio" aria-label={c} title={c} aria-checked={value === c} className="swatch" style={{ background: shade(c) }}
              onPointerDown={(e) => e.preventDefault()} onClick={() => { setOpen(false); onPick(c); }} />
          ))}
        </div>
      )}
    </div>
  );
}

/** Stacking, grouping and locking in one menu. */
function Arrange() {
  const [open, setOpen, ref] = usePopover();
  const { pop, at } = useMenuPlace(open, ref);
  const ids = arrangeable();
  if (!ids.length) return null;
  const locked = ids.every((id) => board().cards[id]!.locked);
  const row = (icon: LucideIcon, label: string, keys: string, run: () => void) => {
    const I = icon;
    return <button key={label} role="menuitem" className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] hover:bg-hover" onPointerDown={(e) => e.preventDefault()} onClick={() => { run(); if (!keys.endsWith(']') && !keys.endsWith('[')) setOpen(false); }}><I size={15} className="text-muted" /><span className="flex-1">{label}</span><kbd>{keys}</kbd></button>;
  };
  return (
    <div className="relative" ref={ref}>
      <button className={`icon-btn ${open ? 'is-active' : ''}`} aria-label="Arrange" title="Arrange: layers, group, lock" aria-haspopup="menu" aria-expanded={open} onPointerDown={(e) => e.preventDefault()} onClick={() => setOpen(!open)}><Layers size={16} /></button>
      {open && (
        <div ref={pop} role="menu" aria-label="Arrange" data-testid="arrange-menu" className="panel absolute z-10 w-60 p-1.5" style={at}>
          {row(ArrowUpToLine, 'Bring to front', ']', () => moveLayer('front'))}{row(ArrowUp, 'Bring forward', 'Ctrl ]', () => moveLayer('forward'))}
          {row(ArrowDown, 'Send backward', 'Ctrl [', () => moveLayer('backward'))}{row(ArrowDownToLine, 'Send to back', '[', () => moveLayer('back'))}
          <div className="my-1 border-t border-line" />
          {canGroup() && row(Group, 'Group', 'Ctrl G', groupSelection)}{canUngroup() && row(Ungroup, 'Ungroup', 'Ctrl Shift G', ungroupSelection)}
          {row(locked ? LockOpen : Lock, locked ? 'Unlock' : 'Lock', 'Ctrl Shift L', toggleLock)}
        </div>
      )}
    </div>
  );
}

function applyPositions(label: string, pos: Positions) {
  const here = get().boardId;
  mutate(label, (d) => { const b = d.boards[here]!, ids = topLevel(b, Object.keys(pos)).filter((id) => !b.cards[id]!.columnId && !b.cards[id]!.locked); for (const id of ids) placeCard(b, id, pos[id]!.x, pos[id]!.y); settle(b, ids); });
}

export function SelectionBar() {
  const sel = useStore((s) => s.sel), selConn = useStore((s) => s.selConn), ws = useStore((s) => s.ws), boardId = useStore((s) => s.boardId);
  const view = useStore((s) => s.views[s.boardId]), editing = useStore((s) => s.editing), valueEdit = useStore((s) => s.valueEdit);
  const busy = useLive((s) => !!s.drag || !!s.marquee || !!s.draft || Object.keys(s.rects).length > 0 || !!s.ghost);
  useLive((s) => s.measured);
  const b = ws.boards[boardId], vp = viewportEl();
  if (!b || !vp || !view || busy || valueEdit) return null;

  let content: ReactNode = null, at: { x: number; y: number; w: number; h: number } | null = null;
  const conn = selConn ? b.connectors[selConn] : undefined;
  if (conn) {
    const r = routeOf(conn);
    if (!r) return null;
    at = { x: r.mid.x, y: r.mid.y - 14, w: 0, h: 28 };
    content = <ConnectorTools k={conn} />;
  } else {
    if (editing && b.cards[editing]?.type === 'ui') return null;
    const cards = sel.map((id) => b.cards[id]).filter((c) => !!c && !c.unsorted);
    const rects = cards.flatMap((c): Placed[] => { const r = rectOf(c!.id); return r ? [{ id: c!.id, ...r }] : []; });
    at = unionRect(rects);
    if (!at) return null;
    if (cards.every((c) => c!.locked)) content = <LockedTools ids={sel} />;
    else if (cards.length > 1) content = <MultiTools rects={rects.filter((r) => !b.cards[r.id]!.columnId)} ids={sel} grouped={!canGroup() && !!cards[0]!.groupId} />;
    else content = <SingleTools id={sel[0]!} editing={editing === sel[0]} />;
  }
  const lo = insets().top, cx = (at.x + at.w / 2) * view.z + view.x, top = at.y * view.z + view.y - (cardsHaveLabel(b.cards, sel) ? 72 : 54), bottom = (at.y + at.h) * view.z + view.y + 14;
  const y = top >= lo ? top : bottom < vp.clientHeight - 60 ? bottom : lo + 6;
  return <Bar cx={cx} y={y} vp={vp} below={top < lo}>{content}</Bar>;
}

/** A frame's name sits just above it, so the toolbar goes higher. */
const cardsHaveLabel = (cards: Record<string, Card>, sel: string[]) => sel.some((id) => cards[id]?.type === 'frame');

function Bar({ cx, y, vp, below, children }: { cx: number; y: number; vp: HTMLElement; below: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => { setW(ref.current!.offsetWidth); });
  return (
    <div ref={ref} className="panel absolute z-20 flex h-10 items-center gap-0.5 whitespace-nowrap px-1.5" data-chrome data-testid="selection-bar" data-below={below || undefined} onPointerDown={(e) => e.stopPropagation()}
      style={{ left: floatX(cx, w, vp), top: y }}>
      {children}
    </div>
  );
}

/** The card selected last receives the links, so the button's tooltip names it. */
function nameOf(c: Card): string {
  const s = c.type === 'value' ? c.label || c.key : c.type === 'board' ? get().ws.boards[c.boardId]?.title : c.type === 'image' ? c.caption : c.type === 'note' ? c.text.split('\n')[0]!.replace(/^#+\s*/, '') : c.type === 'ui' ? c.text : c.title;
  return s ? `“${s.length > 40 ? `${s.slice(0, 39)}…` : s}”` : `the last selected ${c.type === 'ui' ? c.kind : c.type}`;
}

function LockedTools({ ids }: { ids: string[] }) {
  return (
    <>
      <button className="icon-btn !w-auto gap-1.5 px-2 text-[13px] font-medium" title="Unlock (Ctrl+Shift+L)" onPointerDown={(e) => e.preventDefault()} onClick={toggleLock}><LockOpen size={15} />Unlock</button>
      <Sep /><Arrange /><Btn icon={Copy} label="Duplicate (Ctrl+D)" onClick={() => duplicate(ids)} />
    </>
  );
}

function MultiTools({ rects, ids, grouped }: { rects: Placed[]; ids: string[]; grouped: boolean }) {
  const align = (how: Align, label: string, icon: LucideIcon) => <Btn icon={icon} label={label} onClick={() => applyPositions(label, alignRects(rects, how))} />;
  const b = board(), paintable = ids.filter((id) => b.cards[id] && b.cards[id]!.type !== 'image');
  const colors = new Set(paintable.map((id) => { const c = b.cards[id]!; return c.type === 'board' ? get().ws.boards[c.boardId]?.color : c.type === 'ui' ? uiColor(c) : c.color ?? 'white'; }));
  const shared = colors.size === 1 ? [...colors][0] : undefined;
  const paint = (picked: UiColor) => {
    const here = get().boardId, color = picked as Color; // This palette has no black.
    mutate('Changed colour', (d) => {
      for (const id of paintable) {
        const c = d.boards[here]!.cards[id];
        // Board tiles have no white, so they keep their colour when the rest go back to white.
        if (c?.type === 'board') { if (color !== 'white') d.boards[c.boardId]!.color = color; }
        else if (c?.type === 'ui') c.color = color;
        else if (c) editCard(d, here, id, { color: color === 'white' ? (null as never) : color });
      }
    });
  };
  if (grouped) return (
    <>
      <button className="icon-btn !w-auto gap-1.5 px-2 text-[13px] font-medium" title="Ungroup (Ctrl+Shift+G)" onPointerDown={(e) => e.preventDefault()} onClick={ungroupSelection}><Ungroup size={16} />Ungroup</button>
      <Sep />{paintable.length > 0 && <ColorDrop kind="tint" value={shared} label="Colour of selected cards" onPick={paint} />}<Arrange /><Sep />
      <Btn icon={Copy} label="Duplicate" onClick={() => duplicate(ids)} /><Btn icon={Trash2} label="Delete" danger onClick={() => deleteCards(ids)} />
    </>
  );
  const links = linkable(), last = links.length > 1 ? board().cards[links[links.length - 1]!] : undefined;
  return (
    <>
      {last && <><button className="icon-btn !w-auto gap-1.5 px-2 text-[13px] font-medium" title={`${links.length > 2 ? `Link the other ${links.length - 1} cards` : 'Link'} to ${nameOf(last)} (L)`} onPointerDown={(e) => e.preventDefault()} onClick={linkSelection}><Link2 size={16} />Link</button><Sep /></>}
      {align('left', 'Align left', AlignStartVertical)}{align('center', 'Align centre', AlignCenterVertical)}{align('right', 'Align right', AlignEndVertical)}
      {align('top', 'Align top', AlignStartHorizontal)}{align('middle', 'Align middle', AlignCenterHorizontal)}{align('bottom', 'Align bottom', AlignEndHorizontal)}
      <Sep />
      <Btn icon={AlignHorizontalSpaceAround} label="Distribute horizontally" onClick={() => applyPositions('Distributed horizontally', distributeRects(rects, 'horizontal'))} />
      <Btn icon={AlignVerticalSpaceAround} label="Distribute vertically" onClick={() => applyPositions('Distributed vertically', distributeRects(rects, 'vertical'))} />
      <Sep />
      {paintable.length > 0 && <><ColorDrop kind="tint" value={shared} label="Colour of selected cards" onPick={paint} /></>}<Arrange /><Sep />
      <Btn icon={Columns3} label="Group into column" onClick={() => {
        const u = unionRect(rects)!, here = get().boardId, order = [...rects].sort((a, c) => a.y - c.y || a.x - c.x).map((r) => r.id).filter((id) => !['column', 'frame'].includes(board().cards[id]!.type) && !board().cards[id]!.locked);
        if (!order.length) return;
        let id = '';
        mutate('Grouped into column', (d) => { id = groupIntoColumn(d, here, order, u).id; });
        set({ sel: [id], editing: id });
      }} />
      <Btn icon={Copy} label="Duplicate" onClick={() => duplicate(ids)} />
      <Btn icon={Trash2} label="Delete" danger onClick={() => deleteCards(ids)} />
    </>
  );
}

function SingleTools({ id, editing }: { id: string; editing: boolean }) {
  const [menu, setMenu, menuRef] = usePopover();
  const c = useStore((s) => s.ws.boards[s.boardId]?.cards[id]);
  const sub = useStore((s) => (c?.type === 'board' ? s.ws.boards[c.boardId] : undefined));
  if (!c) return null;
  if (c.type === 'note' && editing) {
    const f = (k: Format, icon: LucideIcon, label: string) => <Btn icon={icon} label={label} onClick={() => noteEditor.format?.(k)} />;
    return <>{f('heading', Heading, 'Heading')}{f('bold', Bold, 'Bold (Ctrl+B)')}{f('italic', Italic, 'Italic (Ctrl+I)')}{f('list', List, 'Bullet list')}{f('divider', Minus, 'Divider line')}{f('value', Variable, 'Insert live value')}</>;
  }
  const setBoard = (p: object) => mutate('Styled board', (d) => Object.assign(d.boards[sub!.id]!, p));
  if (c.type === 'frame') return <FrameTools c={c} />;
  return (
    <>
      {c.type === 'board' && <Btn icon={FolderOpen} label="Open board" onClick={() => openBoard(c.boardId)} />}
      <Btn icon={c.type === 'value' || c.type === 'note' || c.type === 'ui' ? PencilLine : Type} label={{ image: 'Edit caption', board: 'Rename', column: 'Rename', checklist: 'Rename', note: 'Edit text', value: 'Edit value or formula', ui: 'Edit text, bindings and size' }[c.type]}
        onClick={() => (c.type === 'value' || c.type === 'note' ? openCard(c) : set({ editing: id }))} />
      {c.type === 'image' && <Btn icon={Frame} label={c.frameless ? 'Show frame' : 'Remove frame'} active={!c.frameless} onClick={() => patch(id, { frameless: !c.frameless }, 'Toggled frame')} />}
      {c.type === 'board' && sub && (
        <div className="relative" ref={menuRef}>
          <button className="icon-btn !w-auto px-2 text-[13px]" aria-expanded={menu} onClick={() => setMenu(!menu)}>Icon</button>
          {menu && (
            <div className="panel absolute left-1/2 top-full z-10 mt-2 grid w-[236px] -translate-x-1/2 grid-cols-6 gap-1 p-2">
              {BOARD_ICONS.map((i) => { const G = GLYPHS[i]; return <button key={i} aria-label={i} title={i} className={`icon-btn ${sub.icon === i ? 'is-active' : ''}`} onClick={() => { setBoard({ icon: i }); setMenu(false); }}><G size={17} /></button>; })}
            </div>
          )}
        </div>
      )}
      {c.type !== 'image' && <><Sep />{c.type === 'board' ? <ColorDrop kind="solid" value={sub?.color} onPick={(color) => setBoard({ color })} /> : c.type === 'ui' ? <ColorDrop kind={c.kind === 'text' ? 'text' : 'ui'} value={uiColor(c)} onPick={(color) => patch(id, { color }, 'Changed colour')} /> : <ColorDrop kind="tint" value={c.color ?? 'white'} onPick={(color) => patch(id, { color: color === 'white' ? (null as never) : color }, 'Changed colour')} />}</>}
      {c.type === 'image' && <Sep />}<OnClick c={c} /><Arrange />
      <Sep />
      <Btn icon={Copy} label="Duplicate (Ctrl+D)" onClick={() => duplicate([id])} />
      <Btn icon={Trash2} label="Delete" danger onClick={() => deleteCards([id])} />
    </>
  );
}

function FrameTools({ c }: { c: FrameCard }) {
  const [menu, setMenu, menuRef] = usePopover();
  const { pop, at } = useMenuPlace(menu, menuRef);
  return (
    <>
      <button className="icon-btn !w-auto gap-1.5 px-2 text-[13px] font-medium" title="Play from this screen (P)" onClick={startPlay}><Play size={15} />Play</button><OnClick c={c} /><Sep />
      <Btn icon={Type} label="Rename" onClick={() => set({ editing: c.id })} />
      <div className="relative" ref={menuRef}>
        <button className={`icon-btn ${menu ? 'is-active' : ''}`} aria-label="Screen size" title="Screen size" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Proportions size={16} /></button>
        {menu && (
          <div ref={pop} role="menu" aria-label="Screen size" className="panel absolute z-10 w-60 p-1.5" style={at}>
            {FRAME_PRESETS.map((p) => (
              <button key={p.id} role="menuitemradio" aria-checked={c.w === p.w && c.h === p.h} className={`flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-[13px] hover:bg-hover ${c.w === p.w && c.h === p.h ? 'font-semibold text-accent' : ''}`}
                onClick={() => { patch(c.id, { w: p.w, h: p.h }, 'Resized screen'); setMenu(false); }}><span className="flex-1">{p.label}</span><span className="tabular-nums text-muted">{p.w} × {p.h}</span></button>
            ))}
          </div>
        )}
      </div>
      <Btn icon={ScanLine} label={c.safeArea ? 'Hide safe area' : 'Show safe area'} active={!!c.safeArea} onClick={() => patch(c.id, { safeArea: c.safeArea ? (null as never) : true }, 'Toggled safe area')} />
      <Sep /><ColorDrop kind="tint" value={c.color ?? 'white'} onPick={(color) => patch(c.id, { color: color === 'white' ? (null as never) : color }, 'Changed colour')} /><Arrange /><Sep />
      <Btn icon={Copy} label="Duplicate (Ctrl+D)" onClick={() => duplicate([c.id])} />
      <Btn icon={Trash2} label="Delete" danger onClick={() => deleteCards([c.id])} />
    </>
  );
}

/** What a click on this element does in play mode. */
function OnClick({ c }: { c: Card }) {
  const [open, setOpen, ref] = usePopover();
  const { pop, at } = useMenuPlace(open, ref);
  const b = useStore((s) => s.ws.boards[s.boardId])!, flow = flowOf(b), here = layerOfCard(b, flow.popups, c);
  if (!here) return null;
  const link = flow.links.get(c.id), back = c.type === 'ui' && !!c.back && !link;
  // Every other screen, and the frames drawn on each of them.
  const inside = framesOf(b, c.columnId ? b.cards[c.columnId]! : c).map((f) => f.id);
  const kids = (id: string) => Object.values(b.cards).filter((f): f is FrameCard => f.type === 'frame' && f.frameId === id && !f.unsorted);
  const rows: { f: FrameCard; depth: number }[] = [];
  const walk = (f: FrameCard, depth: number) => { if (f.id !== c.id && f.id !== here.id) rows.push({ f, depth }); kids(f.id).forEach((k) => walk(k, depth + 1)); };
  screensOf(b).forEach((f) => walk(f, 0));
  const targets = rows.filter(({ f }) => !inside.includes(f.id) || flow.popups.has(here.id));
  const row = (key: string, on: boolean, text: string, run: () => void, note?: string, depth = 0) => (
    <button key={key} role="menuitemradio" aria-checked={on} className={`flex w-full items-center gap-2 rounded-md py-1.5 pr-2.5 text-left text-[13px] hover:bg-hover ${on ? 'font-semibold text-accent' : ''}`} style={{ paddingLeft: 10 + depth * 14 }}
      onPointerDown={(e) => e.preventDefault()} onClick={() => { run(); setOpen(false); }}><span className="min-w-0 flex-1 truncate">{text}</span>{note && <span className="shrink-0 font-normal text-muted">{note}</span>}</button>
  );
  return (
    <div className="relative" ref={ref}>
      <button className={`icon-btn ${open || link || back ? 'is-active' : ''}`} aria-label="On click" title="On click: what this opens in play mode" aria-haspopup="menu" aria-expanded={open} onPointerDown={(e) => e.preventDefault()} onClick={() => setOpen(!open)}><MousePointerClick size={16} /></button>
      {open && (
        <div ref={pop} role="menu" aria-label="On click" data-testid="click-menu" data-scroll className="panel absolute z-10 max-h-[340px] w-64 overflow-y-auto p-1.5" style={at}>
          <p className="px-2.5 pb-1 pt-0.5 text-[12px] text-muted">On click, open</p>
          {targets.map(({ f, depth }) => row(f.id, link?.to === f.id, f.title, () => setClick(c.id, f.id), link?.to === f.id ? (link.as === 'popup' ? 'popup' : 'screen') : undefined, depth))}
          {!targets.length && <p className="px-2.5 py-1.5 text-[13px] leading-5 text-muted">Add a second screen to link to (F).</p>}
          <div className="my-1 border-t border-line" />
          {c.type === 'ui' && row('back', back, 'Go back, or close the popup', () => setClick(c.id, 'back'))}
          {row('none', !link && !back, 'Nothing', () => setClick(c.id, null))}
        </div>
      )}
    </div>
  );
}

function ConnectorTools({ k }: { k: Connector }) {
  const here = get().boardId;
  const up = (p: Partial<Connector>, label = 'Styled link') => mutate(label, (d) => { const c = d.boards[here]!.connectors[k.id]; if (c) Object.assign(c, p); });
  const flow = flowOf(board()), link = [...flow.links.values(), ...flow.extra].find((l) => l.connector === k.id), popup = link?.as === 'popup';
  return (
    <>
      {link && !flow.popups.has(link.to) && <><Btn icon={PictureInPicture2} label={popup ? 'Opens as a popup in play mode. Click to open as a full screen' : 'Opens as a full screen in play mode. Click to open as a popup'} active={popup} onClick={() => setOpens(k.id, popup ? 'screen' : 'popup')} /><Sep /></>}
      <Btn icon={Slash} label="Straight" active={k.style === 'straight'} onClick={() => up({ style: 'straight' })} />
      <Btn icon={Spline} label="Curve" active={k.style === 'curve'} onClick={() => up({ style: 'curve' })} />
      <Btn icon={CornerDownRight} label="Elbow" active={k.style === 'elbow'} onClick={() => up({ style: 'elbow' })} />
      <Sep />
      <Btn icon={ArrowLeft} label="Arrow at start" active={!!k.arrowStart} onClick={() => up({ arrowStart: !k.arrowStart })} />
      <Btn icon={ArrowRight} label="Arrow at end" active={!!k.arrowEnd} onClick={() => up({ arrowEnd: !k.arrowEnd })} />
      <Btn icon={MoveHorizontal} label="Reverse direction" onClick={() => up({ from: k.to, to: k.from }, 'Reversed link')} />
      <button className={`icon-btn ${k.dashed ? 'is-active' : ''}`} aria-label="Dashed" title="Dashed" aria-pressed={!!k.dashed} onClick={() => up({ dashed: !k.dashed })}><svg width="16" height="16"><path d="M1 8h14" stroke="currentColor" strokeWidth="1.8" strokeDasharray="3.4 2.6" /></svg></button>
      <Btn icon={Type} label="Label" onClick={() => set({ editing: `conn:${k.id}` })} />
      <Sep /><ColorDrop kind="line" value={k.color} label="Line colour" onPick={(color) => up({ color: color as Color })} /><Sep />
      <Btn icon={Trash2} label="Delete" danger onClick={() => deleteConnector(k.id)} />
    </>
  );
}
export function deleteConnector(id: string): void {
  const here = get().boardId;
  mutate('Deleted link', (d) => { delete d.boards[here]!.connectors[id]; });
}
