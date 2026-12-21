import { ChevronDown, ChevronRight, FunctionSquare, ImageOff, Plus, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  columnChildren, renameBoard, uid, type BoardCard, type ChecklistCard, type ColumnCard, type ImageCard, type ValueCard,
} from '@gameboard/shared';
import { useAssetUrl } from '../assets.ts';
import { CardView } from '../canvas/CardView.tsx';
import { measure } from '../canvas/geometry.ts';
import { BoardGlyph } from '../icons.tsx';
import { get, mutate, openBoard, set, useLive, useStore } from '../store.ts';
import { EditableText, patch, stopEditing, tint } from './shared.tsx';

export function ImageBody({ card, editing, selected }: { card: ImageCard; editing: boolean; selected: boolean }) {
  const asset = useStore((s) => s.ws.manifest.assets[card.assetId]);
  const bridge = useStore((s) => s.bridge);
  const { url, missing } = useAssetUrl(asset, bridge);
  const live = useLive((s) => s.rects[card.id]);
  const caption = editing || card.caption || selected;
  return (
    <div className={card.frameless ? '' : 'card-face overflow-hidden'}>
      {/* aspect-ratio keeps the picture in proportion when a column makes it narrower than its own width */}
      <div className="relative w-full" style={{ aspectRatio: `${live?.w ?? card.w} / ${live?.h || card.h || card.w}` }}>
        {url ? <img src={url} alt={card.caption || asset?.name || 'Image'} draggable={false} className="block h-full w-full select-none" style={{ objectFit: 'fill' }} />
          : missing ? <div className="grid h-full w-full place-items-center rounded bg-hover text-muted" title="The image file could not be found"><ImageOff size={20} /></div> : null}
      </div>
      {caption && (
        <div className={`${card.frameless ? 'card-face mt-2' : 'border-t border-line'} px-3 py-2.5`} onDoubleClick={(e) => { e.stopPropagation(); set({ editing: card.id }); }}>
          <EditableText value={card.caption} editing={editing} multiline placeholder="Add a caption" className="text-[13px] leading-[18px]"
            onSave={(v) => patch(card.id, { caption: v }, 'Edited caption', `cap-${card.id}`)} onDone={() => stopEditing(card.id)} />
        </div>
      )}
    </div>
  );
}

export function BoardBody({ card, editing }: { card: BoardCard; editing: boolean }) {
  const b = useStore((s) => s.ws.boards[card.boardId]);
  const dropping = useLive((s) => s.drop?.kind === 'board' && s.drop.id === card.boardId);
  const w = useLive((s) => s.rects[card.id]?.w) ?? card.w;
  if (!b) return null;
  const n = Object.keys(b.cards).length, size = Math.min(120, Math.max(44, w * 0.46));
  return (
    <div className="flex flex-col items-center px-1 pb-1 pt-1.5 text-center" data-drop="board" data-drop-id={card.boardId} style={{ minHeight: card.h || undefined }}>
      <div className={`grid shrink-0 place-items-center shadow-card transition-transform ${dropping ? 'scale-110 ring-2 ring-accent' : ''}`}
        style={{ width: size, height: size, borderRadius: size * 0.22, background: `var(--solid-${b.color})`, color: `var(--ink-${b.color})` }}>
        <BoardGlyph icon={b.icon} size={size * 0.5} />
      </div>
      <EditableText value={b.title} editing={editing} selectAll placeholder="Untitled board" className="mt-2 w-full text-center text-[14px] font-semibold leading-[18px]"
        onSave={(v) => mutate('Renamed board', (d) => renameBoard(d, card.boardId, v.trim() || 'Untitled board'), `title-${card.boardId}`)} onDone={() => stopEditing(card.id)} />
      <div className="mt-0.5 text-[12px] text-muted">{n} {n === 1 ? 'card' : 'cards'}</div>
    </div>
  );
}
export const openBoardCard = (card: BoardCard) => openBoard(card.boardId);

export function ColumnBody({ card, editing }: { card: ColumnCard; editing: boolean }) {
  const b = useStore((s) => s.ws.boards[s.boardId]!);
  const kids = useMemo(() => columnChildren(b, card.id), [b, card.id]);
  const drop = useLive((s) => (s.drop?.kind === 'column' && s.drop.id === card.id ? s.drop.index : -1));
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (ref.current) measure([ref.current]); });
  const Chevron = card.collapsed ? ChevronRight : ChevronDown;
  return (
    <div ref={ref} className="card-face column-face" data-drop="column" data-drop-id={card.id} style={{ ...tint(card.color), minHeight: card.collapsed ? undefined : card.h || undefined }}>
      <div className="flex h-[46px] items-center gap-1 px-2.5" onDoubleClick={(e) => { e.stopPropagation(); set({ editing: card.id }); }}>
        <button className="icon-btn !h-6 !w-6" aria-label={card.collapsed ? 'Expand column' : 'Collapse column'} onPointerDown={(e) => e.stopPropagation()}
          onClick={() => patch(card.id, { collapsed: !card.collapsed }, card.collapsed ? 'Expanded column' : 'Collapsed column')}><Chevron size={15} /></button>
        <EditableText value={card.title} editing={editing} selectAll placeholder="Column" className="min-w-0 flex-1 truncate text-[14px] font-semibold"
          onSave={(v) => patch(card.id, { title: v }, 'Renamed column', `col-${card.id}`)} onDone={() => stopEditing(card.id)} />
        <span className="px-1 text-[12px] text-muted">{kids.length} {kids.length === 1 ? 'card' : 'cards'}</span>
      </div>
      {!card.collapsed && (
        <div className="flex flex-col px-2.5 pb-2.5">
          {kids.map((k, i) => (
            <div key={k.id} className="contents">
              {drop === i && <InsertLine />}
              {i > 0 && <div className="h-2.5" />}
              <CardView card={k} child />
            </div>
          ))}
          {drop >= kids.length && kids.length > 0 && <InsertLine />}
          {!kids.length && <div className={`grid h-14 place-items-center rounded border border-dashed text-[12px] ${drop >= 0 ? 'border-accent text-accent' : 'border-line text-muted'}`}>Drop cards here</div>}
        </div>
      )}
    </div>
  );
}
const InsertLine = () => <div className="relative z-10 h-0"><div className="absolute inset-x-0 top-[3px] h-[3px] rounded-full bg-accent" /></div>;

export function ChecklistBody({ card, editing }: { card: ChecklistCard; editing: boolean }) {
  const [focus, setFocus] = useState<string | null>(null);
  const done = card.items.filter((i) => i.done).length, total = card.items.length;
  const save = (items: ChecklistCard['items'], label: string, merge?: string) => patch(card.id, { items }, label, merge);
  const add = (after: number) => {
    const it = { id: uid('i'), text: '', done: false };
    save([...card.items.slice(0, after + 1), it, ...card.items.slice(after + 1)], 'Added to-do');
    setFocus(it.id);
  };
  return (
    <div className="card-face px-3.5 pb-3 pt-3" style={{ ...tint(card.color), minHeight: card.h || undefined }}>
      <div className="flex items-baseline gap-2" onDoubleClick={(e) => { e.stopPropagation(); set({ editing: card.id }); }}>
        <EditableText value={card.title} editing={editing} selectAll placeholder="To-do" className="min-w-0 flex-1 text-[14px] font-semibold"
          onSave={(v) => patch(card.id, { title: v }, 'Renamed checklist', `cl-${card.id}`)} onDone={() => stopEditing(card.id)} />
        <span className="text-[12px] tabular-nums text-muted">{done}/{total}</span>
      </div>
      <div className="mb-2 mt-2 h-1 overflow-hidden rounded-full bg-hover" role="progressbar" aria-label="Progress" aria-valuenow={done} aria-valuemin={0} aria-valuemax={total}>
        <div className="h-full rounded-full bg-good transition-[width]" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </div>
      {card.items.map((it, i) => (
        <div key={it.id} className="group/item flex items-start gap-2 py-1">
          <input type="checkbox" checked={it.done} aria-label={it.text || 'To-do'} className="mt-[3px] h-3.5 w-3.5 shrink-0 accent-[var(--good)]" onPointerDown={(e) => e.stopPropagation()}
            onChange={() => save(card.items.map((x) => (x.id === it.id ? { ...x, done: !x.done } : x)), it.done ? 'Unchecked to-do' : 'Checked to-do')} />
          <ItemText text={it.text} done={it.done} focus={focus === it.id} onFocused={() => setFocus(null)} onEnter={() => add(i)}
            onSave={(v) => save(get().ws.boards[get().boardId]!.cards[card.id] ? (get().ws.boards[get().boardId]!.cards[card.id] as ChecklistCard).items.map((x) => (x.id === it.id ? { ...x, text: v } : x)) : [], 'Edited to-do', `it-${it.id}`)}
            onEmptyDelete={() => { save(card.items.filter((x) => x.id !== it.id), 'Removed to-do'); setFocus(card.items[i - 1]?.id ?? null); }} />
          <button aria-label="Remove to-do" className="icon-btn !h-5 !w-5 opacity-0 focus:opacity-100 group-hover/item:opacity-100" onPointerDown={(e) => e.stopPropagation()}
            onClick={() => save(card.items.filter((x) => x.id !== it.id), 'Removed to-do')}><X size={12} /></button>
        </div>
      ))}
      <button data-noexport className="mt-1 flex items-center gap-1.5 rounded text-[12.5px] text-muted hover:text-ink" onPointerDown={(e) => e.stopPropagation()} onClick={() => add(card.items.length - 1)}><Plus size={13} /> Add item</button>
    </div>
  );
}
function ItemText({ text, done, focus, onFocused, onEnter, onSave, onEmptyDelete }: {
  text: string; done: boolean; focus: boolean; onFocused: () => void; onEnter: () => void; onSave: (v: string) => void; onEmptyDelete: () => void;
}) {
  const [on, setOn] = useState(false);
  useEffect(() => { if (focus) { setOn(true); onFocused(); } }, [focus, onFocused]);
  const cls = `min-w-0 flex-1 text-[13.5px] leading-5 ${done ? 'text-muted line-through' : ''}`;
  if (!on) return <div className={`${cls} ${text ? '' : 'placeholder'} cursor-text break-words`} onDoubleClick={(e) => { e.stopPropagation(); setOn(true); }} onClick={() => { if (!text) setOn(true); }}>{text || 'New item'}</div>;
  return (
    <div className="min-w-0 flex-1" onKeyDownCapture={(e) => {
      const v = (e.target as HTMLTextAreaElement).value;
      if (e.key === 'Enter' && v) { (e.target as HTMLTextAreaElement).blur(); setTimeout(onEnter); e.preventDefault(); e.stopPropagation(); }
      if (e.key === 'Backspace' && !v) { e.preventDefault(); e.stopPropagation(); setOn(false); onEmptyDelete(); }
    }}>
      <EditableText value={text} editing className={cls} placeholder="New item" onSave={onSave} onDone={() => setOn(false)} />
    </div>
  );
}

export function ValueBody({ card }: { card: ValueCard }) {
  const r = useStore((s) => s.results.get(card.id));
  const formula = card.expr.trimStart().startsWith('=');
  const text = r?.display || '—';
  return (
    <div className="card-face px-4 pb-3 pt-3" style={{ ...tint(card.color), minHeight: card.h || undefined }}>
      <div className="truncate text-[13px] leading-[18px] text-ink-2">{card.label || card.key}</div>
      <div data-testid="value" className={`my-0.5 break-words text-[26px] font-semibold leading-[34px] tabular-nums tracking-[-0.01em] ${r?.error ? 'text-bad' : r?.empty ? 'text-muted' : ''}`}>{text}</div>
      <div className="flex items-center gap-1.5 font-mono text-[11px] leading-4 text-muted">
        {formula && <FunctionSquare size={12} className="shrink-0" aria-label="Formula" />}<span className="truncate">{card.key}</span>
      </div>
    </div>
  );
}
