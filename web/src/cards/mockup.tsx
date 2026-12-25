import { useMemo, type CSSProperties } from 'react';
import { UI_DEFAULTS, uiState, type FrameCard, type UiCard, type UiColor, type UiKind } from '@gameboard/shared';
import { InlineText } from '../markdown.tsx';
import { set, useLive, useStore } from '../store.ts';
import { namesOf } from '../values.ts';
import { EditableText, patch, stopEditing, tint } from './shared.tsx';

/** A screen to design on. What it holds are ordinary cards drawn after it, clipped to its edge. */
export function FrameBody({ card, editing, tray }: { card: FrameCard; editing: boolean; tray: boolean }) {
  const live = useLive((s) => s.rects[card.id]), into = useLive((s) => s.into === card.id);
  const w = Math.round(live?.w ?? card.w), h = Math.round(live?.h ?? card.h);
  if (tray) return <div className="card-face px-3 py-2.5 text-[13px]"><b className="block truncate font-semibold">{card.title}</b><span className="text-[12px] text-muted">Screen frame, {w} × {h}</span></div>;
  return (
    <div className={`frame-face ${into ? 'is-into' : ''}`} style={{ height: h, ...tint(card.color) }}>
      <div className={`frame-label ${card.frameId ? 'is-nested' : ''} ${editing ? 'is-editing' : ''}`} onDoubleClick={(e) => { e.stopPropagation(); if (!card.locked) set({ editing: card.id }); }}>
        <EditableText value={card.title} editing={editing} selectAll placeholder="Screen" className={editing ? 'min-w-24' : 'truncate'}
          onSave={(v) => patch(card.id, { title: v.trim() || 'Screen' }, 'Renamed screen', `frame-${card.id}`)} onDone={() => stopEditing(card.id)} />
        <span className="shrink-0 font-normal text-muted">{w} × {h}</span>
      </div>
      {card.safeArea && <div className="safe-area" title="Safe area: keep important elements inside" />}
    </div>
  );
}

const DEFAULT_COLOR: Partial<Record<UiKind, UiColor>> = { button: 'blue', bar: 'green', badge: 'yellow' };
export const uiColor = (c: UiCard): UiColor | undefined => c.color ?? DEFAULT_COLOR[c.kind];

export function UiBody({ card }: { card: UiCard }) {
  const ws = useStore((s) => s.ws), results = useStore((s) => s.results), boardId = useStore((s) => s.boardId);
  const live = useLive((s) => s.rects[card.id]);
  const state = useMemo(() => uiState(ws, results, boardId, card, namesOf(ws)), [ws, results, boardId, card]);
  const d = UI_DEFAULTS[card.kind], color = uiColor(card), h = live?.h ?? card.h;
  const box: CSSProperties = { height: h, fontSize: card.fontSize ?? d.fontSize, borderRadius: card.radius ?? d.radius, textAlign: card.align };
  const paint = color && { background: `var(--solid-${color})`, color: `var(--ink-${color})` };
  const text = <InlineText text={card.text} boardId={boardId} />;
  const error = state.error && <span className="ui-error" title={state.error.message}>{state.error.code}</span>;

  switch (card.kind) {
    case 'panel': return <div className="ui-el ui-panel" style={{ ...box, ...paint }}>{card.text && <div className="ui-title">{text}</div>}</div>;
    case 'button': return <div className={`ui-el ui-center ui-button ${state.disabled ? 'is-disabled' : ''}`} data-disabled={state.disabled || undefined} style={{ ...box, ...paint, justifyContent: flex(card) }}>{error ?? <span>{text}</span>}</div>;
    case 'badge': return <div className="ui-el ui-center ui-badge" style={{ ...box, ...paint }}><span>{text}</span></div>;
    case 'text': return <div className="ui-el ui-text" style={{ ...box, color: color && `var(--text-${color})` }}>{card.text ? <span>{text}</span> : <span className="placeholder" data-noexport>Text</span>}</div>;
    case 'divider': return <div className="ui-el" style={{ ...box, background: color ? `var(--solid-${color})` : 'color-mix(in srgb, var(--ink) 30%, transparent)' }} />;
    case 'bar': {
      const pct = (state.fill ?? 0) * 100;
      return (
        <div className="ui-el ui-bar" style={box} role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} data-fill={Math.round(pct * 10) / 10}>
          {!error && <div className="ui-fill" style={{ width: `${pct}%`, background: `var(--solid-${color})` }} />}
          {error ? <div className="ui-center absolute inset-0">{error}</div> : card.text && (
            <>
              <div className="ui-center absolute inset-0"><span>{text}</span></div>
              {/* The same text again in the fill's own ink, showing only over the filled part. */}
              <div aria-hidden className="ui-center absolute inset-0" style={{ color: `var(--ink-${color})`, clipPath: `inset(0 ${100 - pct}% 0 0)` }}><span>{text}</span></div>
            </>
          )}
        </div>
      );
    }
  }
}
const flex = (c: UiCard) => (c.align === 'left' ? 'flex-start' : c.align === 'right' ? 'flex-end' : undefined);
