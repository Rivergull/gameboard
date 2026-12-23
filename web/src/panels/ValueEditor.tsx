import { AlertTriangle, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { computeWorkspace, editCard, isFormula, transact, type ValueCard, type ValueFormat } from '@gameboard/shared';
import { formulaHooks } from '../canvas/interact.ts';
import { floatX, insets, rectOf, viewportEl } from '../canvas/geometry.ts';
import { suggestions, Suggest } from '../cards/Note.tsx';
import { patch } from '../cards/shared.tsx';
import { get, set, useLive, useStore } from '../store.ts';

/** Excel's cell editor, floating under the box: type a value or formula, or click other boxes to reference them. */
export function ValueEditor() {
  const ve = useStore((s) => s.valueEdit);
  const card = useStore((s) => (s.valueEdit ? s.ws.boards[s.boardId]?.cards[s.valueEdit.id] : undefined));
  if (!ve || card?.type !== 'value') return null;
  return <Panel key={card.id} card={card} draft={ve.draft} />;
}

function Panel({ card, draft }: { card: ValueCard; draft: string }) {
  const input = useRef<HTMLInputElement>(null), panel = useRef<HTMLDivElement>(null);
  const [label, setLabel] = useState(card.label);
  const [key, setKey] = useState(card.key);
  const [caret, setCaret] = useState(-1);
  const [pick, setPick] = useState(0);
  const [height, setHeight] = useState(300);
  const ws = useStore((s) => s.ws), boardId = useStore((s) => s.boardId), results = useStore((s) => s.results);
  const view = useStore((s) => s.views[s.boardId]);
  useLive((s) => s.measured);
  useEffect(() => setKey(card.key), [card.key]);
  useEffect(() => setLabel(card.label), [card.label]);

  const preview = useMemo(() => computeWorkspace(transact(ws, (d) => editCard(d, boardId, card.id, { expr: draft }))).get(card.id), [ws, boardId, card.id, draft]);
  const inputs = (results.get(card.id)?.inputs ?? []).map((id) => ({ c: ws.boards[boardId]!.cards[id] as ValueCard, r: results.get(id)! })).filter((x) => x.c);

  const setDraft = (v: string, at?: number) => {
    flushSync(() => { set({ valueEdit: { id: card.id, draft: v } }); if (at !== undefined) setCaret(at); });
    if (at === undefined) return;
    input.current?.focus({ preventScroll: true });
    input.current?.setSelectionRange(at, at);
  };
  const insert = (text: string, replaceFrom?: number) => {
    const el = input.current!, v = get().valueEdit!.draft;
    const a = replaceFrom ?? el.selectionStart ?? v.length, b = el.selectionEnd ?? v.length;
    const next = v.slice(0, a) + text + v.slice(b);
    setDraft(next, a + text.length);
  };
  const commit = (close = true) => {
    const v = get().valueEdit;
    if (!v || v.id !== card.id) return;
    const now = get().ws.boards[get().boardId]?.cards[card.id] as ValueCard | undefined;
    if (close) set({ valueEdit: null });
    if (now && now.expr !== v.draft.trim()) patch(card.id, { expr: v.draft.trim() }, `Set ${now.label || now.key}`);
  };
  const latest = useRef({ commit, insert });
  latest.current = { commit, insert };

  useEffect(() => {
    formulaHooks.commit = () => latest.current.commit();
    formulaHooks.insert = (id, from = get().boardId) => {
      const b = get().ws.boards[from]!, c = b.cards[id] as ValueCard;
      const v = get().valueEdit!.draft, el = input.current!, at = el.selectionStart ?? v.length;
      // Clicking a second box right after another adds them, so quick clicks still make a valid formula.
      const glue = /[\p{L}\p{N}_)%]\s*$/u.test(v.slice(0, at)) ? ' + ' : '';
      latest.current.insert(glue + (from === get().boardId ? c.key : `${b.slug}.${c.key}`));
    };
    input.current!.focus({ preventScroll: true });
    input.current!.select();
    return () => { formulaHooks.commit = formulaHooks.insert = null; };
  }, []);

  const word = caret >= 0 && isFormula(draft) ? /[\p{L}_][\p{L}\p{N}_.]*$/u.exec(draft.slice(0, caret))?.[0] : undefined;
  const options = useMemo(() => (word ? suggestions(word.toLowerCase(), card.id).filter((o) => o.name !== word.toLowerCase()) : []), [word, card.id]);
  const choose = (name: string) => insert(name, caret - word!.length);

  useLayoutEffect(() => { if (panel.current) setHeight(panel.current.offsetHeight); });
  const r = rectOf(card.id), vp = viewportEl();
  if (!r || !vp || !view) return null;
  const W = 340, x = r.x * view.z + view.x, y = r.y * view.z + view.y, w = r.w * view.z, h = r.h * view.z;
  const below = y + h + 12 + height < vp.clientHeight - 8;
  const left = floatX(x + w / 2, W, vp);
  const top = below ? y + h + 12 : Math.max(insets().top, y - height - 12);

  const keys = inputs.map((i) => i.c.key);
  const starters: [string, string][] = keys.length >= 2 ? [
    ['Multiply', `=${keys.join(' * ')}`], ['Add', `=${keys.join(' + ')}`], ['Base × (1 + %)', `=${keys[0]} * (1 + ${keys.slice(1).join(' + ')})`], ['SUM(INPUTS)', '=SUM(INPUTS)'],
  ] : [];
  const fmt = (p: Partial<ValueFormat>) => {
    const f = Object.fromEntries(Object.entries({ ...card.format, ...p }).filter(([, v]) => v !== undefined && v !== '' && v !== false)) as ValueFormat;
    patch(card.id, { format: Object.keys(f).length ? f : (null as never) }, 'Changed format', `fmt-${card.id}`);
  };
  return (
    <div ref={panel} className="panel absolute z-30 p-3 text-[13px]" style={{ left, top, width: W }} data-chrome data-testid="value-editor" onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') set({ valueEdit: null }); }}>
      <div className="flex items-end gap-2">
        <Labelled text="Label"><input className="input" value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.currentTarget.blur(); input.current!.focus(); } }}
          onBlur={() => { if (label !== card.label) patch(card.id, { label: label.trim() || 'Value' }, 'Renamed Value Box'); }} /></Labelled>
        <Labelled text="Key"><input className="input font-mono !text-[12px]" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.currentTarget.blur(); input.current!.focus(); } }}
          onBlur={() => { if (key !== card.key) { patch(card.id, { key }, 'Renamed key'); setKey((get().ws.boards[boardId]?.cards[card.id] as ValueCard)?.key ?? key); } }} /></Labelled>
        <button className="icon-btn shrink-0" aria-label="Save and close" onClick={() => commit()}><X size={15} /></button>
      </div>

      <div className="relative mt-2.5">
        <label className="mb-1 block text-[12px] text-muted" htmlFor="expr">Value or formula</label>
        <input id="expr" ref={input} spellCheck={false} autoComplete="off" className="input !h-9 font-mono !text-[13.5px]" placeholder="50, 20% or =base * mult" value={draft}
          onChange={(e) => { setDraft(e.target.value); setCaret(e.target.selectionStart ?? -1); setPick(0); }} onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? -1)}
          onKeyDown={(e) => {
            if (options.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setPick((pick + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length); }
            else if (options.length && (e.key === 'Tab' || (e.key === 'Enter' && !preview?.value && preview?.error?.code === '#REF!'))) { e.preventDefault(); choose((options[pick] ?? options[0]!).name); }
            else if (options.length && e.key === 'Escape') { e.stopPropagation(); setCaret(-1); }
            else if (e.key === 'Enter') { e.preventDefault(); commit(); }
          }} />
        {options.length > 0 && <Suggest options={options} pick={pick} onPick={choose} />}
      </div>

      <div className={`mt-1.5 flex min-h-5 items-start gap-1.5 text-[12.5px] ${preview?.error ? 'text-bad' : 'text-muted'}`} data-testid="preview">
        {preview?.error ? <><AlertTriangle size={13} className="mt-[3px] shrink-0" /><span>{preview.error.code} {preview.error.message}</span></>
          : preview?.empty ? <span>Start with = to combine other boxes.</span> : <span>Result: <b className="font-semibold text-ink">{preview?.display}</b></span>}
      </div>

      {inputs.length > 0 && (
        <div className="mt-2">
          <div className="mb-1 text-[12px] text-muted">Connected inputs</div>
          <div className="flex flex-wrap gap-1.5">
            {inputs.map(({ c, r: res }) => (
              <button key={c.id} className="pill pill-up font-mono" onPointerDown={(e) => { e.preventDefault(); if (!isFormula(draft)) setDraft(`=${c.key}`, c.key.length + 1); else formulaHooks.insert!(c.id); }}>{c.key} ({res.display || '0'})</button>
            ))}
          </div>
          {starters.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {starters.map(([name, f]) => <button key={name} className="pill" onPointerDown={(e) => { e.preventDefault(); setDraft(f, f.length); }}>{name}</button>)}
            </div>
          )}
        </div>
      )}
      {isFormula(draft) && <p className="mt-2 text-[12px] text-muted">Click any Value Box on the canvas to insert it.</p>}

      <div className="mt-2.5 flex items-end gap-2 border-t border-line pt-2.5">
        <Labelled text="Prefix"><input className="input" value={card.format?.prefix ?? ''} maxLength={16} onChange={(e) => fmt({ prefix: e.target.value })} /></Labelled>
        <Labelled text="Suffix"><input className="input" value={card.format?.suffix ?? ''} maxLength={16} placeholder="DMG" onChange={(e) => fmt({ suffix: e.target.value })} /></Labelled>
        <Labelled text="Decimals"><input className="input" type="number" min={0} max={10} placeholder="Auto" value={card.format?.decimals ?? ''} onChange={(e) => fmt({ decimals: e.target.value === '' ? undefined : Math.max(0, Math.min(10, Math.trunc(Number(e.target.value)))) })} /></Labelled>
        <label className="flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap"><input type="checkbox" className="accent-[var(--accent)]" checked={!!card.format?.percent} onChange={(e) => fmt({ percent: e.target.checked })} />As %</label>
      </div>
    </div>
  );
}
const Labelled = ({ text, children }: { text: string; children: React.ReactNode }) => (
  <label className="min-w-0 flex-1"><span className="mb-1 block text-[12px] text-muted">{text}</span>{children}</label>
);
