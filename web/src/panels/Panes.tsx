import { ArrowLeftRight, Check, ChevronDown, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Board } from '@gameboard/shared';
import { Canvas } from '../canvas/Canvas.tsx';
import { fieldHook, formulaHooks } from '../canvas/interact.ts';
import { activate, closePane, MIN_RATIO, setRatio, swapPanes } from '../panes.ts';
import { get, inPane, openBoard, PaneContext, useStore, type PaneId } from '../store.ts';
import { Tray, ZoomPill } from './chrome.tsx';
import { SelectionBar } from './SelectionBar.tsx';
import { UiEditor } from './UiEditor.tsx';
import { ValueEditor } from './ValueEditor.tsx';

const HEADER = 38;

/** The canvas area: one full-window pane, or two side by side under the top bar. */
export function Panes() {
  const split = useStore((s) => s.split), active = useStore((s) => s.pane), history = useStore((s) => s.historyOpen);
  const area = useRef<HTMLDivElement>(null);
  return (
    <div ref={area} className="absolute bottom-0 left-0" style={split ? { top: 52, right: history ? 320 : 0 } : { top: 0, right: 0 }}>
      {([0, 1] as const).filter((p) => split || p === active).map((p) => {
        const left = !split || split.left === p, share = split ? `${split.ratio * 100}%` : '100%';
        return <Pane key={p} id={p} split={!!split} active={p === active} style={left ? { left: 0, width: share } : { left: share, right: 0 }} />;
      })}
      {split && <Divider ratio={split.ratio} area={area} />}
    </div>
  );
}

function Pane({ id, split, active, style }: { id: PaneId; split: boolean; active: boolean; style: React.CSSProperties }) {
  return (
    <PaneContext value={id}>
      <section data-pane={id} data-active={active} aria-label={split ? `Pane${active ? ', active' : ''}` : undefined} className="absolute inset-y-0" style={style}
        onPointerDownCapture={(e) => {
          if (active) return;
          // With a formula open in the other pane, clicking a Value Box here inserts it there.
          const card = (e.target as Element).closest<HTMLElement>('[data-card-id]')?.dataset.cardId, ve = get().valueEdit;
          const here = inPane(id, () => get().boardId);
          if (card && e.button === 0 && ve && ve.id !== card && ve.draft.trimStart().startsWith('=') && get().ws.boards[here]?.cards[card]?.type === 'value') {
            e.preventDefault(); e.stopPropagation();
            formulaHooks.insert?.(card, here);
          } else if (card && e.button === 0 && fieldHook.insert && get().ws.boards[here]?.cards[card]?.type === 'value') {
            e.preventDefault(); e.stopPropagation();
            fieldHook.insert(card, here);
          } else if (!activate(id)) { e.preventDefault(); e.stopPropagation(); }
        }}
        onFocusCapture={() => { if (!active) activate(id); }}
        onDropCapture={() => activate(id)}>
        {split && <PaneHeader id={id} active={active} />}
        <div className="absolute inset-x-0 bottom-0" style={{ top: split ? HEADER : 0 }}>
          <Canvas />
          {active && <><ZoomPill /><Tray /><SelectionBar /><ValueEditor /><UiEditor /></>}
        </div>
      </section>
    </PaneContext>
  );
}

function PaneHeader({ id, active }: { id: PaneId; active: boolean }) {
  return (
    <header data-chrome data-testid="pane-header" className={`absolute inset-x-0 top-0 z-[35] flex items-center gap-0.5 border-b border-line bg-surface pl-1.5 pr-1 ${active ? '' : 'text-ink-2'}`}
      style={{ height: HEADER, boxShadow: active ? 'inset 0 2px 0 var(--accent)' : undefined }}>
      <BoardPicker active={active} />
      <span className="flex-1" />
      <button className="icon-btn" aria-label="Swap panes" title="Swap panes" onClick={swapPanes}><ArrowLeftRight size={15} /></button>
      <button className="icon-btn" aria-label="Close pane" title="Close pane" onClick={() => closePane(id)}><X size={16} /></button>
    </header>
  );
}

const dot = (b: Board) => <i className="h-3 w-3 shrink-0 rounded-[3px]" style={{ background: `var(--solid-${b.color})`, boxShadow: 'inset 0 0 0 1px rgb(0 0 0 / .12)' }} />;

/** Every board, nested ones indented under their parent. */
function BoardPicker({ active }: { active: boolean }) {
  const boards = useStore((s) => s.ws.boards), root = useStore((s) => s.ws.manifest.rootBoardId), boardId = useStore((s) => s.boardId);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const press = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    addEventListener('pointerdown', press, true);
    addEventListener('keydown', key, true);
    return () => { removeEventListener('pointerdown', press, true); removeEventListener('keydown', key, true); };
  }, [open]);
  const here = boards[boardId];
  if (!here) return null;
  const rows: { b: Board; depth: number }[] = [];
  const walk = (b: Board | undefined, depth: number) => {
    if (!b) return;
    rows.push({ b, depth });
    Object.values(boards).filter((x) => x.parentBoardId === b.id && x.id !== b.id).sort((x, y) => x.title.localeCompare(y.title)).forEach((x) => walk(x, depth + 1));
  };
  if (open) walk(boards[root], 0);
  const parent = here.parentBoardId ? boards[here.parentBoardId] : undefined;
  return (
    <div className="flex min-w-0 items-center text-[13px]" ref={ref}>
      {parent && <><button className="hidden max-w-32 truncate rounded px-1.5 py-1 text-muted hover:bg-hover hover:text-ink sm:block" title={`Open ${parent.title}`} onClick={() => openBoard(parent.id)}>{parent.title}</button><span className="hidden text-muted sm:inline">/</span></>}
      <button className={`flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1.5 hover:bg-hover ${active ? 'font-semibold' : ''}`} aria-haspopup="menu" aria-expanded={open} title="Choose a board for this pane" data-testid="board-picker" onClick={() => setOpen(!open)}>
        {dot(here)}<span className="truncate">{here.title}</span><ChevronDown size={14} className="shrink-0 text-muted" />
      </button>
      {open && (
        <div role="menu" data-scroll className="panel absolute left-1.5 top-full mt-1 max-h-[min(420px,60vh)] w-64 max-w-[calc(100vw-24px)] overflow-y-auto p-1.5">
          {rows.map(({ b, depth }) => (
            <button key={b.id} role="menuitemradio" aria-checked={b.id === boardId} className="flex h-8 w-full items-center gap-2 rounded-md pr-2 text-left hover:bg-hover" style={{ paddingLeft: 8 + depth * 16 }}
              onClick={() => { setOpen(false); openBoard(b.id); }}>
              {dot(b)}<span className="min-w-0 flex-1 truncate">{b.title}</span>{b.id === boardId && <Check size={14} className="shrink-0 text-accent" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Divider({ ratio, area }: { ratio: number; area: React.RefObject<HTMLDivElement | null> }) {
  return (
    <div role="separator" aria-orientation="vertical" aria-label="Resize panes" aria-valuenow={Math.round(ratio * 100)} aria-valuemin={MIN_RATIO * 100} aria-valuemax={100 - MIN_RATIO * 100} tabIndex={0}
      title="Drag to resize, double-click for equal halves" data-testid="divider" className="group absolute inset-y-0 z-10 w-[11px] -translate-x-1/2 cursor-col-resize touch-none !outline-none" style={{ left: `${ratio * 100}%` }}
      onDoubleClick={() => setRatio(0.5)}
      onKeyDown={(e) => { const d = e.key === 'ArrowLeft' ? -0.02 : e.key === 'ArrowRight' ? 0.02 : 0; if (d) { e.preventDefault(); e.stopPropagation(); setRatio(ratio + d); } }}
      onPointerDown={(e) => {
        if (e.button) return;
        const el = e.currentTarget, box = area.current!.getBoundingClientRect(), off = e.clientX - (box.left + box.width * ratio);
        el.setPointerCapture(e.pointerId);
        document.body.classList.add('splitting');
        const move = (ev: PointerEvent) => setRatio((ev.clientX - off - box.left) / box.width);
        const end = () => { document.body.classList.remove('splitting'); el.removeEventListener('pointermove', move); el.removeEventListener('lostpointercapture', end); };
        el.addEventListener('pointermove', move);
        el.addEventListener('lostpointercapture', end);
      }}>
      <i className="absolute inset-y-0 left-[5px] w-px bg-line transition-colors group-hover:left-1 group-hover:w-[3px] group-hover:bg-accent group-focus-visible:left-1 group-focus-visible:w-[3px] group-focus-visible:bg-accent" />
    </div>
  );
}
