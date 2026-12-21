import { memo, useEffect, useRef } from 'react';
import { lineage, parseCached, type Card, type Side } from '@gameboard/shared';
import { BoardBody, ChecklistBody, ColumnBody, ImageBody, openBoardCard, ValueBody } from '../cards/bodies.tsx';
import { Note } from '../cards/Note.tsx';
import { get, live, set, setLive, useLive, useStore } from '../store.ts';
import { findValue, hideTip, showValueTip } from '../values.ts';
import { measure, sizes } from './geometry.ts';
import { startCardDrag, startConnect, startResize, type Handle } from './interact.ts';

const HANDLES: Handle[] = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'];
const SIDES: Side[] = ['top', 'right', 'bottom', 'left'];

export function openCard(card: Card): void {
  if (card.type === 'board') return openBoardCard(card);
  if (card.type === 'value') return set({ sel: [card.id], valueEdit: { id: card.id, draft: card.expr } });
  if (card.type === 'checklist' || card.type === 'column') return;
  set({ sel: [card.id], editing: card.id });
}

export const CardView = memo(function CardView({ card, child = false, tray = false }: { card: Card; child?: boolean; tray?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const { id } = card;
  const selected = useStore((s) => s.sel.includes(id));
  const alone = useStore((s) => s.sel.length === 1 && s.sel[0] === id && !s.valueEdit);
  const editing = useStore((s) => s.editing === id);
  const pulse = useStore((s) => s.pulses[id]);
  const picking = useStore((s) => card.type === 'value' && !!s.valueEdit && s.valueEdit.id !== id && s.valueEdit.draft.trimStart().startsWith('='));
  const drag = useLive((s) => (s.drag?.ids.has(id) ? s.drag : null));
  const rect = useLive((s) => s.rects[id]);
  const holdsDrag = useLive((s) => card.type === 'column' && !!s.drag && !s.drag.ids.has(id) && [...s.drag.ids].some((x) => get().ws.boards[get().boardId]?.cards[x]?.columnId === id));
  const linkTarget = useLive((s) => s.draft?.over === id);
  const relation = useRelation(card);

  useEffect(() => {
    const el = ref.current!;
    if (tray) return;
    measure([el]);
    sizes.observe(el);
    return () => sizes.unobserve(el);
  }, [tray]);

  const x = (rect?.x ?? card.x) + (drag?.dx ?? 0), y = (rect?.y ?? card.y) + (drag?.dy ?? 0);
  const flat = child || tray;
  const style = flat
    ? { transform: drag ? `translate(${drag.dx}px, ${drag.dy}px)` : undefined, zIndex: drag ? 9999 : undefined }
    : { transform: `translate(${x}px, ${y}px)`, width: rect?.w ?? card.w, zIndex: drag || holdsDrag ? 9999 : card.type === 'column' ? 0 : card.z ?? 1 };
  const outline = linkTarget || selected ? 'is-selected' : relation ? `is-${relation}` : '';

  return (
    <div ref={ref} data-card-id={id} data-type={card.type} {...(child ? { 'data-child': '1' } : {})} {...(card.type === 'column' ? { 'data-column-root': '1' } : {})}
      className={`card group/card ${flat ? 'relative w-full' : 'absolute left-0 top-0'} ${outline} ${drag ? 'is-dragging' : ''} ${picking ? 'is-pickable' : ''}`}
      style={style}
      onPointerDown={(e) => {
        if (e.button !== 0 || document.body.classList.contains('space')) return;
        if ((e.target as Element).closest('a,button,input,textarea')) return;
        e.stopPropagation();
        startCardDrag(e, id);
      }}
      onDoubleClick={(e) => { e.stopPropagation(); if (!get().valueEdit) openCard(card); }}
      onPointerOver={(e) => {
        e.stopPropagation();
        if (tray || live().drag || live().hover === id) return;
        setLive({ hover: id });
        if (card.type === 'value') showValueTip(e.currentTarget, findValue(get().boardId, card.key), card.key);
      }}
      onPointerLeave={() => { if (live().hover === id) setLive({ hover: null }); if (card.type === 'value') hideTip(); }}>
      {card.type === 'note' ? <Note card={card} editing={editing} />
        : card.type === 'image' ? <ImageBody card={card} editing={editing} selected={alone} />
        : card.type === 'board' ? <BoardBody card={card} editing={editing} />
        : card.type === 'column' ? <ColumnBody card={card} editing={editing} />
        : card.type === 'checklist' ? <ChecklistBody card={card} editing={editing} />
        : <ValueBody card={card} />}
      {pulse && <div key={pulse} className="ai-pulse" data-noexport><span>AI updated</span></div>}
      {!tray && !editing && (
        <div data-noexport className="contents">
          {alone && !child && HANDLES.map((h) => <div key={h} className={`handle handle-${h}`} data-handle={h} onPointerDown={(e) => startResize(e, id, h)} />)}
          {SIDES.map((s) => <div key={s} className={`anchor anchor-${s}`} data-anchor={s} title="Drag to link" onPointerDown={(e) => startConnect(e, id)}><i /></div>)}
        </div>
      )}
    </div>
  );
});

/** Blue for what feeds the focused Value Box, emerald for what it feeds. */
function useRelation(card: Card): 'up' | 'down' | null {
  const hover = useLive((s) => (card.type === 'value' ? s.hover : null));
  return useStore((s) => {
    if (card.type !== 'value') return null;
    if (s.valueEdit && s.valueEdit.id !== card.id) {
      // While a formula is being typed, show what the draft reads rather than what was last saved.
      const p = parseCached(s.valueEdit.draft);
      if ('ast' in p && p.refs.some((r) => findValue(s.boardId, r)?.card.id === card.id)) return 'up';
    }
    const focus = s.valueEdit?.id ?? (hover && s.results.has(hover) ? hover : s.sel.length === 1 ? s.sel[0] : undefined);
    if (!focus || focus === card.id || !s.results.has(focus)) return null;
    const l = lineageOf(focus);
    return l.up.has(card.id) && !s.valueEdit ? 'up' : l.down.has(card.id) ? 'down' : null;
  });
}
let memo1: { results: unknown; id: string; value: ReturnType<typeof lineage> } | null = null;
export function lineageOf(id: string) {
  const { results } = get();
  if (memo1?.results !== results || memo1.id !== id) memo1 = { results, id, value: lineage(results, id) };
  return memo1.value;
}
