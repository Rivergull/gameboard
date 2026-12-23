import { memo, useContext } from 'react';
import type { Connector } from '@gameboard/shared';
import { EditableText } from '../cards/shared.tsx';
import { get, inPane, mutate, PaneContext, set, useLive, useStore } from '../store.ts';
import { rectOf, routeOf } from './geometry.ts';
import { startEndDrag } from './interact.ts';
import { route, type P, type Route } from './route.ts';

const arrow = (tip: P, angle: number, size = 9) => {
  const p = (a: number) => `${tip.x - Math.cos(angle + a) * size} ${tip.y - Math.sin(angle + a) * size}`;
  return `M${p(0.45)}L${tip.x} ${tip.y}L${p(-0.45)}`;
};

/** All links on the board. Re-renders with the pointer while something moves; each path is cheap to compute. */
export function Connectors() {
  const pane = useContext(PaneContext);
  const boardId = useStore((s) => s.boardId);
  const b = useStore((s) => s.ws.boards[boardId]);
  const showAuto = useStore((s) => s.settings.autoLinks);
  const selConn = useStore((s) => s.selConn);
  const sel = useStore((s) => s.sel);
  const editing = useStore((s) => s.editing);
  const pulses = useStore((s) => s.pulses);
  useLive((s) => s.drag); useLive((s) => s.rects); useLive((s) => s.measured);
  const hover = useLive((s) => s.hover);
  const draft = useLive((s) => s.draft);
  if (!b) return null;
  const items = inPane(pane, () => Object.values(b.connectors).filter((k) => !k.auto || showAuto || k.id === selConn)
    .map((k) => ({ k, r: routeOf(k) })).filter((x): x is { k: Connector; r: Route } => !!x.r));
  const focus = hover ?? (sel.length === 1 ? sel[0] : null);
  const [from, over] = inPane(pane, () => [draft && rectOf(draft.from), draft?.over && rectOf(draft.over)]);
  const dr = draft && from ? route({ rect: from }, over ? { rect: over } : draft.to, 'straight') : null;
  return (
    <>
      <svg className="pointer-events-none absolute left-0 top-0 overflow-visible" width="1" height="1" aria-hidden>
        {items.map(({ k, r }) => {
          const data = 'cardId' in k.from && 'cardId' in k.to && b.cards[k.from.cardId]?.type === 'value' && b.cards[k.to.cardId]?.type === 'value';
          const dir = data && focus ? ('cardId' in k.to && k.to.cardId === focus ? 'up' : 'cardId' in k.from && k.from.cardId === focus ? 'down' : '') : '';
          return <Line key={k.id} k={k} d={r.d} r={r} selected={k.id === selConn} dir={dir} data={data} pulse={!!pulses[k.id]} />;
        })}
        {dr && <><path d={dr.d} className="conn conn-draft" /><path d={arrow(dr.end, dr.endAngle)} className="conn conn-draft" /></>}
      </svg>
      {items.map(({ k, r }) => {
        const on = editing === `conn:${k.id}`;
        if (!k.label && !on) return null;
        return (
          <div key={k.id} className="conn-label" style={{ transform: `translate(${r.mid.x}px, ${r.mid.y}px) translate(-50%, -50%)`, minWidth: on ? 90 : undefined }}
            onPointerDown={(e) => { e.stopPropagation(); set({ selConn: k.id, sel: [] }); }} onDoubleClick={(e) => { e.stopPropagation(); set({ editing: `conn:${k.id}` }); }}>
            <EditableText value={k.label ?? ''} editing={on} selectAll placeholder="Label" className="text-center text-[12.5px] leading-4"
              onSave={(v) => { const here = get().boardId; mutate('Labelled link', (d) => { const c = d.boards[here]?.connectors[k.id]; if (c) { if (v.trim()) c.label = v.trim(); else delete c.label; } }, `lab-${k.id}`); }}
              onDone={() => { if (get().editing === `conn:${k.id}`) set({ editing: null }); }} />
          </div>
        );
      })}
      {items.filter(({ k }) => k.id === selConn).map(({ k, r }) => (
        <div key={k.id} data-noexport>
          {(['from', 'to'] as const).map((w) => { const p = w === 'from' ? r.start : r.end; return <div key={w} className="conn-end" data-end={w} style={{ transform: `translate(${p.x}px, ${p.y}px)` }} onPointerDown={(e) => startEndDrag(e, k.id, w)} />; })}
        </div>
      ))}
    </>
  );
}

const Line = memo(function Line({ k, r, d, selected, dir, data, pulse }: { k: Connector; r: Route; d: string; selected: boolean; dir: string; data: boolean; pulse: boolean }) {
  const cls = `conn ${data ? 'conn-data' : ''} ${k.auto ? 'conn-auto' : ''} ${selected ? 'conn-selected' : dir ? `conn-${dir}` : ''} ${pulse ? 'conn-pulse' : ''}`;
  const color = k.color && !selected && !dir ? { stroke: `var(--line-${k.color})` } : undefined;
  return (
    <g data-conn-id={k.id}>
      <path d={d} className="conn-hit" onPointerDown={(e) => { if (e.button) return; e.stopPropagation(); set({ selConn: k.id, sel: [] }); }}
        onDoubleClick={(e) => { e.stopPropagation(); set({ selConn: k.id, editing: `conn:${k.id}` }); }} />
      <path d={d} className={cls} style={{ ...color, strokeDasharray: k.dashed ? '7 6' : undefined }} />
      {k.arrowEnd && <path d={arrow(r.end, r.endAngle)} className={cls} style={color} />}
      {k.arrowStart && <path d={arrow(r.start, r.startAngle + Math.PI)} className={cls} style={color} />}
    </g>
  );
});
