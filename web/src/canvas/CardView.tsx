import { memo, useContext, useEffect, useRef } from 'react';
import { groupMembers, lineage, parseCached, type Card } from '@gameboard/shared';
import { BoardBody, ChecklistBody, ColumnBody, ImageBody, openBoardCard, ValueBody } from '../cards/bodies.tsx';
import { FrameBody, UiBody } from '../cards/mockup.tsx';
import { Note } from '../cards/Note.tsx';
import { board, get, inPane, live, PaneContext, set, setLive, toast, useLive, useStore } from '../store.ts';
import { findValue, hideTip, showValueTip } from '../values.ts';
import { clipOf, measure, sizes } from './geometry.ts';
import { startCardDrag, startResize, type Handle } from './interact.ts';

const HANDLES: Handle[] = ['nw', 'ne', 'sw', 'se'];

export function openCard(card: Card): void {
  if (card.type === 'board') return openBoardCard(card);
  if (card.locked) { if (card.type !== 'frame') toast('This card is locked. Unlock it to edit (Ctrl+Shift+L).'); return; }
  if (card.type === 'value') return set({ sel: [card.id], valueEdit: { id: card.id, draft: card.expr } });
  if (card.type === 'checklist' || card.type === 'column') return;
  set({ sel: [card.id], editing: card.id });
}

export const CardView = memo(function CardView({ card, child = false, tray = false, layer = 0 }: { card: Card; child?: boolean; tray?: boolean; layer?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const { id } = card;
  const pane = useContext(PaneContext);
  const selected = useStore((s) => s.sel.includes(id));
  const alone = useStore((s) => s.sel.length === 1 && s.sel[0] === id && !s.valueEdit);
  const editing = useStore((s) => s.editing === id);
  const pulse = useStore((s) => s.pulses[id]);
  const picking = useStore((s) => { const v = s.valueEdit ?? s.other.valueEdit ?? null; return card.type === 'value' && (s.picking || (!!v && v.id !== id && v.draft.trimStart().startsWith('='))); });
  const drag = useLive((s) => (s.drag?.ids.has(id) ? s.drag : null));
  const rect = useLive((s) => s.rects[id]);
  const holdsDrag = useLive((s) => card.type === 'column' && !!s.drag && !s.drag.ids.has(id) && [...s.drag.ids].some((x) => get().ws.boards[get().boardId]?.cards[x]?.columnId === id));
  const linkTarget = useLive((s) => !!s.draft && (s.draft.over === id || s.draft.from === id));
  const relation = useRelation(card);
  // Cut off at the edge of its frame, except while being dragged or typed in. Both stores can move that edge.
  const cut = () => (card.frameId && !child && !tray ? inPane(pane, () => clipOf(id)) : '');
  useStore(cut); useLive(cut);
  const clip = editing ? '' : cut();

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
    : { transform: `translate(${x}px, ${y}px)`, width: rect?.w ?? card.w, zIndex: layer + (drag || holdsDrag ? 10000 : 0) };
  const outline = linkTarget || selected ? 'is-selected' : relation ? `is-${relation}` : '';

  return (
    <div ref={ref} data-card-id={id} data-type={card.type} {...(child ? { 'data-child': '1' } : {})} {...(card.type === 'column' ? { 'data-column-root': '1' } : {})}
      className={`card group/card ${flat ? 'relative w-full' : 'absolute left-0 top-0'} ${outline} ${drag ? 'is-dragging' : ''} ${picking ? 'is-pickable' : ''} ${clip ? 'is-clipped' : ''} ${card.locked ? 'is-locked' : ''}`}
      style={style}
      onPointerDown={(e) => {
        if (e.button !== 0 || document.body.classList.contains('space')) return;
        if ((e.target as Element).closest('a,button,input,textarea')) return;
        e.stopPropagation();
        startCardDrag(e, id);
      }}
      onDoubleClick={(e) => { e.stopPropagation(); 
        const s = get();
        if (s.valueEdit || s.picking) return;
        // The first double-click on a group picks out one card; the next one opens it.
        if (!tray && !child && s.sel.length > 1 && groupMembers(board(), id).length > 1) return set({ sel: [id] });
        openCard(card);
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        if (tray || inPane(pane, () => live().drag || live().hover === id)) return;
        inPane(pane, () => setLive({ hover: id }));
        if (card.type === 'value') showValueTip(e.currentTarget, findValue(inPane(pane, get).boardId, card.key), card.key);
      }}
      onPointerLeave={() => { inPane(pane, () => { if (live().hover === id) setLive({ hover: null }); }); if (card.type === 'value') hideTip(); }}>
      <div style={clip ? { clipPath: clip } : undefined}>
      {card.type === 'note' ? <Note card={card} editing={editing} />
        : card.type === 'image' ? <ImageBody card={card} editing={editing} selected={alone} />
        : card.type === 'board' ? <BoardBody card={card} editing={editing} />
        : card.type === 'column' ? <ColumnBody card={card} editing={editing} />
        : card.type === 'checklist' ? <ChecklistBody card={card} editing={editing} />
        : card.type === 'frame' ? <FrameBody card={card} editing={editing} tray={tray} />
        : card.type === 'ui' ? <UiBody card={card} />
        : <ValueBody card={card} />}
      </div>
      {pulse && <div key={pulse} className="ai-pulse" data-noexport><span>AI updated</span></div>}
      {!tray && !editing && alone && !child && !card.locked && (
        <div data-noexport className="contents">
          {HANDLES.map((h) => <div key={h} className={`handle handle-${h}`} data-handle={h} onPointerDown={(e) => startResize(e, id, h)} />)}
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
let memo1: { results: unknown; by: Map<string, ReturnType<typeof lineage>> } | null = null;
export function lineageOf(id: string) {
  const { results } = get();
  if (memo1?.results !== results) memo1 = { results, by: new Map() };
  let l = memo1.by.get(id);
  if (!l) memo1.by.set(id, (l = lineage(results, id)));
  return l;
}
