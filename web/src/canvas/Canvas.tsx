import { useContext, useEffect, useMemo, useRef } from 'react';
import { paintOrder } from '@gameboard/shared';
import { addImages } from '../assets.ts';
import { get, inPane, PaneContext, set, setLive, useLive, useStore } from '../store.ts';
import { CardView } from './CardView.tsx';
import { Connectors } from './Connectors.tsx';
import { fitContent, setView, toWorld, view, zoomAt } from './geometry.ts';
import { additive, createAt, formulaHooks, GRID, moveDraft, startCardDrag, startMarquee, startPan } from './interact.ts';

/** Mouse wheels move in fixed notches; trackpads send small, often two-axis deltas. One gesture keeps one mode. */
let gesture = { at: 0, zoom: false };
function wheelZooms(e: WheelEvent): boolean {
  if (e.ctrlKey || e.metaKey) return true;
  const mode = get().settings.wheel;
  if (mode !== 'auto') return mode === 'zoom';
  const now = performance.now();
  const legacy = (e as unknown as { wheelDeltaY?: number }).wheelDeltaY ?? 0;
  if (now - gesture.at > 180) gesture.zoom = !e.deltaX && (e.deltaMode !== 0 || (Math.abs(legacy) >= 120 && legacy % 120 === 0 && legacy !== -3 * e.deltaY));
  gesture.at = now;
  return gesture.zoom;
}

/** The card a click means as a whole: Shift/Ctrl/Cmd to select, or either end in link mode. Text being edited, links and resize handles keep their own clicks. */
function wholeCard(e: React.MouseEvent): string | null {
  const t = e.target as Element;
  if (e.button !== 0 || !(get().connectMode || additive(e)) || t.closest('textarea,[data-handle]') || (t.closest('a') && !get().connectMode)) return null;
  return t.closest<HTMLElement>('[data-card-id]')?.dataset.cardId ?? null;
}
/** Stops the click that follows this press from ticking a to-do or pressing a button on the card. */
function swallowClick(): void {
  const stop = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
  addEventListener('click', stop, { capture: true, once: true });
  addEventListener('pointerup', () => setTimeout(() => removeEventListener('click', stop, true)), { capture: true, once: true });
}

export function Canvas() {
  const ref = useRef<HTMLDivElement>(null);
  const pane = useContext(PaneContext) ?? 0;
  const first = useStore((s) => !s.split || s.split.left === pane);
  const boardId = useStore((s) => s.boardId);
  const b = useStore((s) => s.ws.boards[boardId]);
  const v = useStore((s) => s.views[boardId]);
  const grid = useStore((s) => s.settings.grid);
  const connecting = useStore((s) => s.connectMode);
  const guides = useLive((s) => s.guides);
  const marquee = useLive((s) => s.marquee);

  useEffect(() => { if (!inPane(pane, get).views[boardId]) requestAnimationFrame(() => inPane(pane, () => fitContent())); }, [boardId, pane]);

  useEffect(() => {
    const el = ref.current!;
    const wheel = (e: WheelEvent) => inPane(pane, () => {
      if ((e.target as Element).closest('[data-scroll]')) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1, w = view();
      if (wheelZooms(e)) {
        const step = Math.max(-60, Math.min(60, e.deltaY * unit));
        zoomAt(w.z * Math.exp(-step * (e.ctrlKey && Math.abs(e.deltaY) < 40 ? 0.01 : 0.003)), e.clientX, e.clientY);
      } else if (e.shiftKey && !e.deltaX) setView({ ...w, x: w.x - e.deltaY * unit });
      else setView({ ...w, x: w.x - e.deltaX * unit, y: w.y - e.deltaY * unit });
    });
    el.addEventListener('wheel', wheel, { passive: false });

    // Two-finger pan and pinch on touch screens.
    const touches = new Map<number, { x: number; y: number }>();
    const mid = () => { const [a, c] = [...touches.values()] as [{ x: number; y: number }, { x: number; y: number }]; return { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2, d: Math.hypot(a.x - c.x, a.y - c.y) }; };
    const down = (e: PointerEvent) => { if (e.pointerType === 'touch') { touches.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (touches.size === 2) { e.stopPropagation(); dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); } } };
    const move = (e: PointerEvent) => inPane(pane, () => {
      if (!touches.has(e.pointerId)) return;
      if (touches.size !== 2) { touches.set(e.pointerId, { x: e.clientX, y: e.clientY }); return; }
      const p = mid();
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const q = mid(), w = view();
      setView({ ...w, x: w.x + q.x - p.x, y: w.y + q.y - p.y });
      if (p.d) zoomAt(view().z * (q.d / p.d), q.x, q.y);
    });
    const up = (e: PointerEvent) => touches.delete(e.pointerId);
    el.addEventListener('pointerdown', down, true);
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
    return () => {
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('pointerdown', down, true);
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
    };
  }, [pane]);

  useEffect(() => {
    if (!connecting) return;
    addEventListener('pointermove', moveDraft);
    return () => { removeEventListener('pointermove', moveDraft); inPane(pane, () => setLive({ draft: null })); };
  }, [connecting, pane]);

  // Negative layers hold screens and columns, so links run over them but under everything else. Elements
  // stay in one DOM order and only their z-index changes, so restacking never disturbs focus.
  const layer = useMemo(() => {
    const o = b ? paintOrder(b) : { base: [], rest: [] };
    return new Map([...o.base.map((c, i) => [c.id, i - o.base.length] as const), ...o.rest.map((c, i) => [c.id, i + 1] as const)]);
  }, [b]);
  if (!b) return null;
  const z = v?.z ?? 1, dot = GRID * z * (z < 0.5 ? 4 : 1);
  return (
    <div ref={ref} id={first ? 'viewport' : 'viewport-2'} data-viewport={pane} data-testid="canvas" className={`viewport absolute inset-0 touch-none overflow-hidden bg-canvas ${connecting ? 'connecting' : ''}`}
      style={grid ? { backgroundImage: 'radial-gradient(var(--grid-dot) 1px, transparent 1px)', backgroundSize: `${dot}px ${dot}px`, backgroundPosition: `${(v?.x ?? 0) - dot / 2}px ${(v?.y ?? 0) - dot / 2}px` } : undefined}
      onPointerDownCapture={(e) => {
        if (e.button === 1 || (e.button === 0 && document.body.classList.contains('space'))) { e.preventDefault(); e.stopPropagation(); startPan(e); return; }
        const id = wholeCard(e);
        if (id) { e.stopPropagation(); swallowClick(); startCardDrag(e, id); }
      }}
      onMouseDownCapture={(e) => { if (wholeCard(e)) e.preventDefault(); /* no text selection */ }}
      onContextMenu={(e) => { if (e.ctrlKey || e.metaKey) e.preventDefault(); /* Ctrl+click on a Mac */ }}
      onDoubleClickCapture={(e) => { if (get().connectMode || additive(e)) e.stopPropagation(); }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        (document.activeElement as HTMLElement | null)?.blur();
        formulaHooks.commit?.();
        if (get().connectMode) return setLive({ draft: null });
        startMarquee(e);
      }}
      onDoubleClick={(e) => { if (e.target === e.currentTarget || (e.target as Element).classList.contains('world')) createAt('note', toWorld(e.clientX, e.clientY)); }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); if (e.dataTransfer.files.length) void addImages(e.dataTransfer.files, toWorld(e.clientX, e.clientY)); }}>
      <div id={first ? 'world' : 'world-2'} className="world absolute left-0 top-0 h-0 w-0 origin-top-left" style={{ transform: `translate(${v?.x ?? 0}px, ${v?.y ?? 0}px) scale(${z})`, ['--iz' as string]: 1 / z, visibility: v ? undefined : 'hidden' }}>
        <Connectors />
        {Object.values(b.cards).map((c) => { const at = layer.get(c.id); return at === undefined ? null : <CardView key={c.id} card={c} layer={at} />; })}
        <svg className="pointer-events-none absolute left-0 top-0 z-[30000] overflow-visible" width="1" height="1" data-noexport>
          {guides.map((g, i) => {
            const p = g.axis === 'x' ? { x1: g.at, x2: g.at, y1: g.from, y2: g.to } : { y1: g.at, y2: g.at, x1: g.from, x2: g.to };
            const t = 5 / z, cap = (at: number) => (g.axis === 'x' ? { x1: g.at - t, x2: g.at + t, y1: at, y2: at } : { y1: g.at - t, y2: g.at + t, x1: at, x2: at });
            return <g key={i} className={g.gap ? 'guide guide-gap' : 'guide'}><line {...p} />{g.gap && <><line {...cap(g.from)} /><line {...cap(g.to)} /></>}</g>;
          })}
          {marquee && <rect className="marquee" x={marquee.x} y={marquee.y} width={marquee.w} height={marquee.h} />}
        </svg>
      </div>
      {!Object.keys(b.cards).length && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center" data-noexport>
          <p className="max-w-xs text-center text-[14px] leading-6 text-muted">This board is empty. Double-click to write a note, drop images from your PC, or drag something in from the toolbar.</p>
        </div>
      )}
    </div>
  );
}
export const clearFocus = () => set({ sel: [], selConn: null });
