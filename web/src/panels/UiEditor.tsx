import { AlignCenter, AlignLeft, AlignRight, X, type LucideIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { bindExpr, isFormula, resolveText, UI_DEFAULTS, uiState, type UiCard } from '@gameboard/shared';
import { floatX, insets, rectOf, viewportEl } from '../canvas/geometry.ts';
import { fieldHook } from '../canvas/interact.ts';
import { suggestions, Suggest } from '../cards/Note.tsx';
import { patch, stopEditing } from '../cards/shared.tsx';
import { get, set, useLive, useStore } from '../store.ts';
import { namesOf } from '../values.ts';

/** Text, bindings and exact measurements of one interface element. Changes show at once; Escape puts them back. */
export function UiEditor() {
  const id = useStore((s) => s.editing);
  const card = useStore((s) => (s.editing ? s.ws.boards[s.boardId]?.cards[s.editing] : undefined));
  return id && card?.type === 'ui' ? <Panel key={id} card={card} /> : null;
}

const NAME: Record<UiCard['kind'], string> = { panel: 'Panel', button: 'Button', bar: 'Progress bar', badge: 'Badge', text: 'Text', divider: 'Divider' };

function Panel({ card }: { card: UiCard }) {
  const ref = useRef<HTMLDivElement>(null), start = useRef(card);
  const [height, setHeight] = useState(240);
  const ws = useStore((s) => s.ws), results = useStore((s) => s.results), boardId = useStore((s) => s.boardId), view = useStore((s) => s.views[s.boardId]);
  useLive((s) => s.measured);
  const save = (p: Partial<UiCard>) => patch(card.id, p, `Edited ${NAME[card.kind].toLowerCase()}`, `ui-${card.id}`);
  const close = () => stopEditing(card.id);

  useEffect(() => {
    // Clicks elsewhere finish editing, except on a Value Box while a field is waiting for one.
    const away = (e: PointerEvent) => {
      const t = e.target as Element;
      if (ref.current?.contains(t)) return;
      const box = t.closest<HTMLElement>('[data-card-id]');
      if (!(fieldHook.insert && box?.dataset.type === 'value')) close();
    };
    addEventListener('pointerdown', away, true);
    return () => removeEventListener('pointerdown', away, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => { if (ref.current) setHeight(ref.current.offsetHeight); });

  const r = rectOf(card.id), vp = viewportEl();
  if (!r || !vp || !view) return null;
  const W = 300, x = r.x * view.z + view.x, y = r.y * view.z + view.y, w = r.w * view.z, h = r.h * view.z;
  const below = y + h + 12 + height < vp.clientHeight - 8;
  const d = UI_DEFAULTS[card.kind], st = uiState(ws, results, boardId, card, namesOf(ws));
  const k = card.kind, hasText = k !== 'divider';
  return (
    <div ref={ref} className="panel absolute z-30 p-3 text-[13px]" data-chrome data-testid="ui-editor" style={{ left: floatX(x + w / 2, W, vp), top: below ? y + h + 12 : Math.max(insets().top, y - height - 12), width: W }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') close();
        if (e.key === 'Escape') { const { text, value, max, disabledWhen, fontSize, radius, align, w: w0, h: h0 } = start.current; save({ text, value, max, disabledWhen, fontSize, radius, align, w: w0, h: h0 } as Partial<UiCard>); close(); }
      }}>
      <div className="mb-2 flex items-center justify-between"><b className="font-semibold">{NAME[k]}</b><button className="icon-btn -mr-1 -mt-1" aria-label="Close" onClick={close}><X size={15} /></button></div>
      <div className="grid gap-2">
        {k === 'bar' && <div className="grid grid-cols-2 gap-2">
          <Bound label="Current" mode="formula" value={card.value ?? ''} placeholder="player_hp" focus onChange={(v) => save({ value: v })} />
          <Bound label="Maximum" mode="formula" value={card.max ?? ''} placeholder="100%" onChange={(v) => save({ max: v || undefined })} />
        </div>}
        {hasText && <Bound label={k === 'panel' ? 'Title' : k === 'bar' ? 'Text on the bar' : 'Text'} mode="text" value={card.text} placeholder={k === 'bar' ? '{{player_hp}} HP' : 'Type {{ for a live value'} focus={k !== 'bar'} onChange={(v) => save({ text: v })} />}
        {k === 'button' && <Bound label="Greyed out when" mode="formula" value={card.disabledWhen ?? ''} placeholder="gold < upgrade_cost" onChange={(v) => save({ disabledWhen: v || undefined })} />}
        {(k === 'bar' || k === 'button' || (hasText && card.text.includes('{{'))) && (
          <p data-testid="ui-preview" className={`min-h-5 break-words text-[12.5px] leading-5 ${st.error ? 'text-bad' : 'text-muted'}`}>
            {st.error ? `${st.error.code} ${st.error.message}` : [k === 'bar' && `${Math.round((st.fill ?? 0) * 100)}% full`, hasText && card.text.includes('{{') && `Shows “${resolveText(results, boardId, card.text, namesOf(ws))}”`, st.disabled !== undefined && (st.disabled ? 'Greyed out now' : 'Active now')].filter(Boolean).join('. ') || 'Click a Value Box to use it here.'}
          </p>
        )}
        <div className="flex items-end gap-2 border-t border-line pt-2.5">
          <Num label="Width" value={card.w} min={1} max={8000} onChange={(v) => save({ w: v ?? 1 })} />
          <Num label="Height" value={card.h} min={1} max={8000} onChange={(v) => save({ h: v ?? 1 })} />
          {hasText && <Num label="Text" value={card.fontSize ?? d.fontSize} min={4} max={400} onChange={(v) => save({ fontSize: v })} />}
          {k !== 'text' && k !== 'divider' && <Num label="Corners" value={Math.min(card.radius ?? d.radius, Math.round(Math.min(card.w, card.h) / 2))} min={0} max={999} onChange={(v) => save({ radius: v })} />}
        </div>
        {(k === 'text' || k === 'button' || k === 'panel') && (
          <div className="flex gap-1" role="group" aria-label="Text alignment">
            {([['left', AlignLeft], ['center', AlignCenter], ['right', AlignRight]] as ['left' | 'center' | 'right', LucideIcon][]).map(([a, I]) => {
              const on = (card.align ?? (k === 'text' ? 'left' : 'center')) === a;
              return <button key={a} className={`icon-btn ${on ? 'is-active' : ''}`} aria-label={`Align text ${a}`} title={`Align text ${a}`} aria-pressed={on} onClick={() => save({ align: a })}><I size={15} /></button>;
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/** A field that can name Value Boxes: suggests them while typing, and takes a click on one. */
function Bound({ label, value, mode, placeholder, focus, onChange }: { label: string; value: string; mode: 'text' | 'formula'; placeholder: string; focus?: boolean; onChange: (v: string) => void }) {
  const el = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(value), [caret, setCaret] = useState(-1), [pick, setPick] = useState(0);
  const update = (v: string, at?: number) => {
    flushSync(() => { setText(v); setPick(0); setCaret(at ?? el.current!.selectionStart ?? -1); });
    onChange(mode === 'formula' ? bindExpr(v) : v);
    if (at !== undefined) { el.current!.focus({ preventScroll: true }); el.current!.setSelectionRange(at, at); }
  };
  const latest = useRef(update);
  latest.current = update;
  const insert = (id: string, from: string) => {
    const b = get().ws.boards[from]!, c = b.cards[id]!, i = el.current!;
    if (c.type !== 'value') return;
    const name = from === get().boardId ? c.key : `${b.slug}.${c.key}`, v = i.value, a = i.selectionStart ?? v.length, z = i.selectionEnd ?? a;
    if (mode === 'text') return latest.current(`${v.slice(0, a)}{{${name}}}${v.slice(z)}`, a + name.length + 4);
    // A plain number is replaced. After a finished name, a second box is added on.
    if (!isFormula(v) && !/[\p{L}_]/u.test(v)) return latest.current(name, name.length);
    const s = (/[\p{L}\p{N}_)%]\s*$/u.test(v.slice(0, a)) ? ' + ' : '') + name;
    latest.current(v.slice(0, a) + s + v.slice(z), a + s.length);
  };
  useEffect(() => { if (focus) { el.current!.focus({ preventScroll: true }); el.current!.select(); } }, [focus]);
  useEffect(() => () => { fieldHook.insert = null; set({ picking: false }); }, []);

  const m = caret < 0 ? null : mode === 'text' ? /\{\{\s*([\p{L}\p{N}_.]*)$/u.exec(text.slice(0, caret)) : /()([\p{L}_][\p{L}\p{N}_.]*)$/u.exec(text.slice(0, caret));
  const query = m ? (mode === 'text' ? m[1]! : m[2]!).toLowerCase() : null;
  const options = query === null ? [] : suggestions(query).filter((o) => mode === 'text' || o.name !== query);
  const choose = (name: string) => {
    const from = caret - m![0].length, rest = mode === 'text' && text.slice(caret).startsWith('}}') ? 2 : 0, s = mode === 'text' ? `{{${name}}}` : name;
    update(text.slice(0, from) + s + text.slice(caret + rest), from + s.length);
    setCaret(-1);
  };
  return (
    <label className="relative block min-w-0">
      <span className="mb-1 block text-[12px] text-muted">{label}</span>
      <input ref={el} className={`input ${mode === 'formula' ? 'font-mono !text-[12px]' : ''}`} spellCheck={false} autoComplete="off" value={text} placeholder={placeholder} aria-label={label}
        onChange={(e) => update(e.target.value)} onSelect={(e) => { if (caret >= 0) setCaret(e.currentTarget.selectionStart ?? -1); }}
        onFocus={() => { fieldHook.insert = insert; set({ picking: true }); }} onBlur={() => { fieldHook.insert = null; set({ picking: false }); setCaret(-1); }}
        onKeyDown={(e) => {
          if (!options.length) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setPick((pick + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length); }
          else if (e.key === 'Tab' || (e.key === 'Enter' && mode === 'text')) { e.preventDefault(); e.stopPropagation(); choose((options[pick] ?? options[0]!).name); }
          else if (e.key === 'Escape') { e.stopPropagation(); setCaret(-1); }
        }} />
      {options.length > 0 && <Suggest options={options} pick={pick} onPick={choose} />}
    </label>
  );
}

function Num({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number | undefined) => void }) {
  const [text, setText] = useState(String(value));
  const mine = useRef(value);
  useEffect(() => { if (value !== mine.current) { mine.current = value; setText(String(value)); } }, [value]);
  return (
    <label className="min-w-0 flex-1"><span className="mb-1 block text-[12px] text-muted">{label}</span>
      <input className="input !px-1.5 tabular-nums" type="number" min={min} max={max} value={text} aria-label={label} onBlur={() => setText(String(value))}
        onChange={(e) => { setText(e.target.value); const v = Math.round(Number(e.target.value)); if (e.target.value !== '' && v >= min && v <= max) { mine.current = v; onChange(v); } }} />
    </label>
  );
}
