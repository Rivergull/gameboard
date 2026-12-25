import { ArrowLeft, MousePointerClick, RotateCcw, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { advance, cardsOn, framesOf, goesBack, isDisabled, linkOf, openFrame, rootFrame, type Board, type Card, type Flow, type FlowState, type FrameCard, type Rect } from '@gameboard/shared';
import { CardView } from '../canvas/CardView.tsx';
import { rectOf } from '../canvas/geometry.ts';
import { flowOf } from '../flow.ts';
import { set, toast, useLive, useStore } from '../store.ts';

const BAR = 52, EDGE = 28;

/** Play mode: one screen at a time, true to size, where clicking follows links. It only reads the board, so nothing here can change it. */
export function Player() {
  const start = useStore((s) => s.play), b = useStore((s) => s.ws.boards[s.boardId]), boardId = useStore((s) => s.boardId);
  return start && b ? <Play key={`${boardId}/${start}`} b={b} start={start} /> : null;
}

const close = () => set({ play: null });
const frameOf = (b: Board, id: string) => { const c = b.cards[id]; return c?.type === 'frame' ? c : undefined; };

function begin(b: Board, flow: Flow, id: string): FlowState {
  const f = frameOf(b, id);
  return f && flow.popups.has(id) ? openFrame(b, flow, { screen: rootFrame(b, f).id, popups: [] }, id, 'popup') : { screen: id, popups: [] };
}

function Play({ b, start }: { b: Board; start: string }) {
  const flow = flowOf(b), box = useRef<HTMLDivElement>(null);
  const [past, setPast] = useState<FlowState[]>(() => [begin(b, flow, start)]);
  const [show, setShow] = useState(false), [flash, setFlash] = useState(0), [note, setNote] = useState<string | null>(null);
  const [size, setSize] = useState({ w: innerWidth, h: innerHeight });
  // Someone else may delete a popup or screen meanwhile.
  const top = past.at(-1)!, now: FlowState = { screen: top.screen, popups: top.popups.filter((id) => frameOf(b, id)) }, screen = frameOf(b, now.screen);
  const go = (s: FlowState) => { setPast((p) => advance([...p.slice(0, -1), now], s)); setNote(null); setFlash(0); };
  const back = () => { if (past.length > 1) { setPast(past.slice(0, -1)); setNote(null); } };
  const restart = () => { setPast([begin(b, flow, start)]); setNote(null); };
  const shut = () => go({ screen: now.screen, popups: now.popups.slice(0, -1) });
  const miss = () => setFlash((n) => n + 1);

  const act = useRef({ back, restart });
  act.current = { back, restart };
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current!.focus();
    const size = () => setSize({ w: innerWidth, h: innerHeight });
    // The canvas shortcuts stay quiet while playing.
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) { if (['z', 'y', 'd', 'a', 'g'].includes(e.key.toLowerCase())) e.preventDefault(); e.stopPropagation(); return; }
      const k = e.key.toLowerCase(), run = { escape: close, backspace: () => act.current.back(), arrowleft: () => act.current.back(), r: () => act.current.restart(), h: () => setShow((v) => !v) }[k];
      if (run) { e.preventDefault(); run(); }
      e.stopPropagation();
    };
    addEventListener('resize', size);
    addEventListener('keydown', key, true);
    return () => { removeEventListener('resize', size); removeEventListener('keydown', key, true); before?.focus?.(); };
  }, []);
  useEffect(() => { if (!screen) { close(); toast('That screen is no longer on the board.'); } }, [screen]);
  // A note about a greyed-out button is out of date once the numbers change.
  const results = useStore((x) => x.results);
  useEffect(() => setNote(null), [results]);
  useEffect(() => { if (!flash) return; const t = setTimeout(() => setFlash(0), 700); return () => clearTimeout(t); }, [flash]);
  if (!screen) return null;

  const k = Math.min(1, (size.w - EDGE * 2) / screen.w, (size.h - BAR - EDGE * 2) / screen.h);
  const layers = [screen, ...now.popups.map((id) => frameOf(b, id)!)];
  const leadsOut = layers.some((f) => cardsOn(b, flow, f.id).some((c) => linkOf(b, flow, c) || goesBack(c) || (c.type === 'column' && Object.values(b.cards).some((x) => x.columnId === c.id && flow.links.has(x.id)))));
  /** Where a frame's part of the board sits on the stage: in place on its screen, or centred when it is a separate frame. */
  const shift = (f: FrameCard) => { const r = rootFrame(b, f); return r.id === screen.id ? { x: -r.x, y: -r.y } : { x: Math.round((screen.w - r.w) / 2) - r.x, y: Math.round((screen.h - r.h) / 2) - r.y }; };

  return (
    <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Play mode" data-testid="player" className="player fixed inset-0 z-[60] flex flex-col !outline-none">
      <header className="flex h-[52px] shrink-0 items-center gap-1 px-3 text-[13px]">
        <button className="play-btn" disabled={past.length < 2} title="Back (Backspace)" onClick={back}><ArrowLeft size={16} />Back</button>
        <button className="play-btn" title="Start again (R)" onClick={restart}><RotateCcw size={15} />Restart</button>
        <div className="min-w-0 flex-1 truncate px-3 text-center" aria-live="polite" data-testid="play-title">
          <b className="font-semibold">{layers.map((f) => f.title).join(' › ')}</b>
          <span className="ml-3 text-white/60">{note ?? (leadsOut ? `${screen.w} × ${screen.h}${k < 1 ? ` at ${Math.round(k * 100)}%` : ''}` : 'Dead end: nothing here is linked to another screen.')}</span>
        </div>
        <button className={`play-btn ${show ? 'is-on' : ''}`} aria-pressed={show} title="Show what can be clicked (H)" onClick={() => setShow(!show)}><MousePointerClick size={16} />Clickable areas</button>
        <button className="play-btn" title="Stop playing (Esc)" onClick={close}><X size={17} />Close</button>
      </header>
      <div className="flex min-h-0 flex-1 items-center justify-center" onClick={() => (now.popups.length ? shut() : miss())}>
        <div className={`play-stage ${show || flash ? 'shows-links' : ''}`} style={{ width: screen.w * k, height: screen.h * k }} data-testid="stage" data-screen={screen.id} data-popups={now.popups.join(' ')}>
          <div className="absolute left-0 top-0 origin-top-left" style={{ width: screen.w, height: screen.h, transform: `scale(${k})` }}>
            {layers.map((f, i) => (
              <div key={f.id} className="absolute inset-0 isolate" inert={i < layers.length - 1}>
                {/* A separate popup dims what is behind it. One drawn on its screen is shown exactly as drawn. */}
                {i > 0 && <div className="absolute inset-0" style={rootFrame(b, f).id === screen.id ? undefined : { background: 'rgb(0 0 0 / .45)' }} data-testid="outside" />}
                <Layer b={b} flow={flow} f={f} at={shift(f)} onOpen={(to, as) => go(openFrame(b, flow, now, to, as))} onBack={() => (past.length > 1 ? back() : now.popups.length ? shut() : setNote('This goes back to whichever screen came before.'))} onOff={setNote} onMiss={miss} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

const meet = (a: Rect, b: Rect): Rect => { const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y); return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y }; };

/** One screen or popup: the real cards, untouchable, and clear buttons over the ones that do something. */
function Layer({ b, flow, f, at, onOpen, onBack, onOff, onMiss }: { b: Board; flow: Flow; f: FrameCard; at: { x: number; y: number }; onOpen: (to: string, as: 'screen' | 'popup') => void; onBack: () => void; onOff: (why: string) => void; onMiss: () => void }) {
  const ws = useStore((s) => s.ws), results = useStore((s) => s.results);
  useLive((s) => s.measured);
  const cards = useMemo(() => cardsOn(b, flow, f.id), [b, flow, f.id]);
  // Text heights are read from the page, so look once more after the first paint.
  const [, again] = useState(0);
  useLayoutEffect(() => again((n) => n + 1), [cards]);
  const spots = cards.flatMap((c) => (c.type === 'column' && !c.collapsed ? [c, ...Object.values(b.cards).filter((x) => x.columnId === c.id && !x.unsorted)] : [c]));
  const spot = (c: Card) => {
    let r = rectOf(c.id);
    if (!r) return null;
    const home = c.columnId ? b.cards[c.columnId]! : c;
    for (const o of [...framesOf(b, home), ...(c.type === 'frame' ? [] : [f])]) r = meet(r, o);
    if (r.w <= 0 || r.h <= 0) return null;
    const style = { left: r.x, top: r.y, width: r.w, height: r.h, borderRadius: c.type === 'ui' ? Math.min(c.radius ?? 8, r.h / 2) : undefined };
    const link = linkOf(b, flow, c), back = !link && goesBack(c), whole = c.id === f.id;
    if ((link || back) && isDisabled(ws, results, b, c)) return <div key={c.id} data-off={c.id} className="absolute cursor-not-allowed" style={style} onClick={() => onOff(c.type === 'ui' ? `Greyed out while ${c.disabledWhen!.replace(/^\s*=\s*/, '')}` : '')} />;
    if (link || back) {
      const name = back ? 'Go back' : `Open ${b.cards[link!.to]?.type === 'frame' ? (b.cards[link!.to] as FrameCard).title : 'screen'}`;
      return <button key={c.id} data-hot={c.id} className={`hot ${whole ? 'is-whole' : ''}`} style={style} aria-label={name} title={name} onClick={() => (back ? onBack() : onOpen(link!.to, link!.as))} />;
    }
    // Something solid in front stops clicks from reaching what it covers. Text and icons on a button let them through.
    return c.type === 'frame' || (c.type === 'ui' && c.kind === 'panel') ? <div key={c.id} className="absolute" style={style} onClick={onMiss} /> : null;
  };
  return (
    <div className="absolute left-0 top-0" style={{ transform: `translate(${at.x}px, ${at.y}px)` }}>
      <div inert className="play-cards absolute left-0 top-0 isolate">{cards.map((c, i) => <CardView key={c.id} card={c} layer={i} />)}</div>
      <div className="absolute left-0 top-0 isolate" onClick={(e) => e.stopPropagation()}>{spots.map(spot)}</div>
    </div>
  );
}
