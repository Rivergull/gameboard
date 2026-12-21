import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalSpaceAround, AlignStartHorizontal, AlignStartVertical,
  AlignVerticalSpaceAround, ArrowLeft, ArrowRight, Bold, Columns3, Copy, CornerDownRight, FolderOpen, Frame, Heading, Italic, Link2, List, Minus, MoveHorizontal, PencilLine, Spline,
  Slash, Trash2, Type, Variable, type LucideIcon,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  alignRects, BOARD_ICONS, COLORS, distributeRects, groupIntoColumn, unionRect, type Align, type Card, type Color, type Connector, type Placed, type Positions,
} from '@gameboard/shared';
import { openCard } from '../canvas/CardView.tsx';
import { rectOf, routeOf, viewportEl } from '../canvas/geometry.ts';
import { deleteCards, linkable, linkSelection } from '../canvas/interact.ts';
import { duplicate } from '../clipboard.ts';
import { noteEditor, type Format } from '../cards/Note.tsx';
import { patch } from '../cards/shared.tsx';
import { GLYPHS } from '../icons.tsx';
import { board, get, mutate, openBoard, set, useLive, useStore } from '../store.ts';

export function Btn({ icon: I, label, onClick, active, danger }: { icon: LucideIcon; label: string; onClick: () => void; active?: boolean; danger?: boolean }) {
  return <button className={`icon-btn ${active ? 'is-active' : ''} ${danger ? 'hover:!text-bad' : ''}`} aria-label={label} title={label} aria-pressed={active} onPointerDown={(e) => e.preventDefault()} onClick={onClick}><I size={16} /></button>;
}
const Sep = () => <span className="mx-0.5 h-5 w-px bg-line" />;

function Swatches({ value, onPick, kind }: { value?: Color; onPick: (c: Color) => void; kind: 'tint' | 'solid' | 'line' }) {
  return (
    <div className="flex items-center gap-1 px-1">
      {COLORS.filter((c) => kind === 'tint' || c !== 'white').map((c) => (
        <button key={c} aria-label={c} title={c} aria-pressed={value === c} onPointerDown={(e) => e.preventDefault()} onClick={() => onPick(c)}
          className={`h-[18px] w-[18px] rounded-full border ${value === c ? 'border-ink ring-1 ring-ink' : 'border-black/15'}`} style={{ background: `var(--${kind}-${c})` }} />
      ))}
    </div>
  );
}

function applyPositions(label: string, pos: Positions) {
  const here = get().boardId;
  mutate(label, (d) => { for (const [id, p] of Object.entries(pos)) { const c = d.boards[here]!.cards[id]; if (c && !c.columnId) { c.x = p.x; c.y = p.y; } } });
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
    const cards = sel.map((id) => b.cards[id]).filter((c) => !!c && !c.unsorted);
    const rects = cards.flatMap((c): Placed[] => { const r = rectOf(c!.id); return r ? [{ id: c!.id, ...r }] : []; });
    at = unionRect(rects);
    if (!at) return null;
    if (cards.length > 1) content = <MultiTools rects={rects.filter((r) => !b.cards[r.id]!.columnId)} ids={sel} />;
    else content = <SingleTools id={sel[0]!} editing={editing === sel[0]} />;
  }
  const cx = (at.x + at.w / 2) * view.z + view.x, top = at.y * view.z + view.y - 54, bottom = (at.y + at.h) * view.z + view.y + 14;
  const y = top > 62 ? top : bottom < vp.clientHeight - 60 ? bottom : 70;
  return (
    <div className="panel absolute z-20 flex h-10 items-center gap-0.5 whitespace-nowrap px-1.5" data-chrome data-testid="selection-bar" onPointerDown={(e) => e.stopPropagation()}
      style={{ left: `clamp(84px, ${cx}px, calc(100% - 12px))`, top: y, transform: `translateX(clamp(calc(-1 * (${cx}px - 84px)), -50%, 0px))` }}>
      {content}
    </div>
  );
}

/** The card selected last receives the links, so the button's tooltip names it. */
function nameOf(c: Card): string {
  const s = c.type === 'value' ? c.label || c.key : c.type === 'board' ? get().ws.boards[c.boardId]?.title : c.type === 'image' ? c.caption : c.type === 'note' ? c.text.split('\n')[0]!.replace(/^#+\s*/, '') : c.title;
  return s ? `“${s.length > 40 ? `${s.slice(0, 39)}…` : s}”` : `the last selected ${c.type}`;
}

function MultiTools({ rects, ids }: { rects: Placed[]; ids: string[] }) {
  const align = (how: Align, label: string, icon: LucideIcon) => <Btn icon={icon} label={label} onClick={() => applyPositions(label, alignRects(rects, how))} />;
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
      <Btn icon={Columns3} label="Group into column" onClick={() => {
        const u = unionRect(rects)!, here = get().boardId, order = [...rects].sort((a, c) => a.y - c.y || a.x - c.x).map((r) => r.id).filter((id) => board().cards[id]!.type !== 'column');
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
  const [menu, setMenu] = useState(false);
  const c = useStore((s) => s.ws.boards[s.boardId]?.cards[id]);
  const sub = useStore((s) => (c?.type === 'board' ? s.ws.boards[c.boardId] : undefined));
  if (!c) return null;
  if (c.type === 'note' && editing) {
    const f = (k: Format, icon: LucideIcon, label: string) => <Btn icon={icon} label={label} onClick={() => noteEditor.format?.(k)} />;
    return <>{f('heading', Heading, 'Heading')}{f('bold', Bold, 'Bold (Ctrl+B)')}{f('italic', Italic, 'Italic (Ctrl+I)')}{f('list', List, 'Bullet list')}{f('divider', Minus, 'Divider line')}{f('value', Variable, 'Insert live value')}</>;
  }
  const setBoard = (p: object) => mutate('Styled board', (d) => Object.assign(d.boards[sub!.id]!, p));
  return (
    <>
      {c.type === 'board' && <Btn icon={FolderOpen} label="Open board" onClick={() => openBoard(c.boardId)} />}
      <Btn icon={c.type === 'value' || c.type === 'note' ? PencilLine : Type} label={{ image: 'Edit caption', board: 'Rename', column: 'Rename', checklist: 'Rename', note: 'Edit text', value: 'Edit value or formula' }[c.type]}
        onClick={() => (c.type === 'value' || c.type === 'note' ? openCard(c) : set({ editing: id }))} />
      {c.type === 'image' && <Btn icon={Frame} label={c.frameless ? 'Show frame' : 'Remove frame'} active={!c.frameless} onClick={() => patch(id, { frameless: !c.frameless }, 'Toggled frame')} />}
      {c.type === 'board' && sub && (
        <div className="relative">
          <button className="icon-btn !w-auto px-2 text-[13px]" aria-expanded={menu} onClick={() => setMenu(!menu)}>Icon</button>
          {menu && (
            <div className="panel absolute left-1/2 top-full z-10 mt-2 grid w-[236px] -translate-x-1/2 grid-cols-6 gap-1 p-2">
              {BOARD_ICONS.map((i) => { const G = GLYPHS[i]; return <button key={i} aria-label={i} title={i} className={`icon-btn ${sub.icon === i ? 'is-active' : ''}`} onClick={() => { setBoard({ icon: i }); setMenu(false); }}><G size={17} /></button>; })}
            </div>
          )}
        </div>
      )}
      {c.type !== 'image' && <><Sep />{c.type === 'board' ? <Swatches kind="solid" value={sub?.color} onPick={(color) => setBoard({ color })} /> : <Swatches kind="tint" value={c.color ?? 'white'} onPick={(color) => patch(id, { color: color === 'white' ? (null as never) : color }, 'Changed colour')} />}</>}
      <Sep />
      <Btn icon={Copy} label="Duplicate (Ctrl+D)" onClick={() => duplicate([id])} />
      <Btn icon={Trash2} label="Delete" danger onClick={() => deleteCards([id])} />
    </>
  );
}

function ConnectorTools({ k }: { k: Connector }) {
  const here = get().boardId;
  const up = (p: Partial<Connector>, label = 'Styled link') => mutate(label, (d) => { const c = d.boards[here]!.connectors[k.id]; if (c) Object.assign(c, p); });
  return (
    <>
      <Btn icon={Slash} label="Straight" active={k.style === 'straight'} onClick={() => up({ style: 'straight' })} />
      <Btn icon={Spline} label="Curve" active={k.style === 'curve'} onClick={() => up({ style: 'curve' })} />
      <Btn icon={CornerDownRight} label="Elbow" active={k.style === 'elbow'} onClick={() => up({ style: 'elbow' })} />
      <Sep />
      <Btn icon={ArrowLeft} label="Arrow at start" active={!!k.arrowStart} onClick={() => up({ arrowStart: !k.arrowStart })} />
      <Btn icon={ArrowRight} label="Arrow at end" active={!!k.arrowEnd} onClick={() => up({ arrowEnd: !k.arrowEnd })} />
      <Btn icon={MoveHorizontal} label="Reverse direction" onClick={() => up({ from: k.to, to: k.from }, 'Reversed link')} />
      <button className={`icon-btn ${k.dashed ? 'is-active' : ''}`} aria-label="Dashed" title="Dashed" aria-pressed={!!k.dashed} onClick={() => up({ dashed: !k.dashed })}><svg width="16" height="16"><path d="M1 8h14" stroke="currentColor" strokeWidth="1.8" strokeDasharray="3.4 2.6" /></svg></button>
      <Btn icon={Type} label="Label" onClick={() => set({ editing: `conn:${k.id}` })} />
      <Sep /><Swatches kind="line" value={k.color} onPick={(color) => up({ color })} /><Sep />
      <Btn icon={Trash2} label="Delete" danger onClick={() => deleteConnector(k.id)} />
    </>
  );
}
export function deleteConnector(id: string): void {
  const here = get().boardId;
  mutate('Deleted link', (d) => { delete d.boards[here]!.connectors[id]; });
}
