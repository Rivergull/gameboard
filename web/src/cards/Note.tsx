import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import type { NoteCard } from '@gameboard/shared';
import { Markdown } from '../markdown.tsx';
import { get, useStore } from '../store.ts';
import { patch, stopEditing, tint, useAutosize, useDraft } from './shared.tsx';

export type Format = 'heading' | 'bold' | 'italic' | 'list' | 'divider' | 'value';
/** The open note editor registers here so the floating toolbar can format its text. */
export const noteEditor: { format: ((f: Format) => void) | null } = { format: null };

export function Note({ card, editing }: { card: NoteCard; editing: boolean }) {
  const boardId = useStore((s) => s.boardId);
  return (
    <div className="card-face px-4 py-3.5" style={{ ...tint(card.color), minHeight: card.h || undefined }}>
      {editing ? <Editor card={card} /> : card.text ? <Markdown text={card.text} boardId={boardId} /> : <div className="md placeholder">Start typing…</div>}
    </div>
  );
}

function Editor({ card }: { card: NoteCard }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useDraft(card.text, (v) => patch(card.id, { text: v }, 'Edited note', `note-${card.id}`));
  const [caret, setCaret] = useState(-1);
  const [pick, setPick] = useState(0);
  useAutosize(ref, text);

  const replace = (from: number, to: number, s: string, selFrom = from + s.length, selTo = selFrom) => {
    const el = ref.current!;
    // Render now and place the caret at once: a frame later, fast typing would already have landed elsewhere.
    flushSync(() => { setText(el.value.slice(0, from) + s + el.value.slice(to)); setCaret(selTo); });
    el.focus({ preventScroll: true });
    el.setSelectionRange(selFrom, selTo);
  };

  useEffect(() => {
    const el = ref.current!;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
    noteEditor.format = (f) => {
      const { selectionStart: a, selectionEnd: b, value: v } = el;
      const lineA = v.lastIndexOf('\n', a - 1) + 1;
      const wrap = (m: string) => {
        if (v.slice(a - m.length, a) === m && v.slice(b, b + m.length) === m) replace(a - m.length, b + m.length, v.slice(a, b), a - m.length, b - m.length);
        else replace(a, b, m + v.slice(a, b) + m, a + m.length, b + m.length);
      };
      if (f === 'bold') wrap('**');
      else if (f === 'italic') wrap('*');
      else if (f === 'value') replace(a, b, '{{', a + 2);
      else if (f === 'divider') { const s = `${a > lineA ? '\n' : ''}---\n`; replace(a, b, s); }
      else {
        const mark = f === 'heading' ? '# ' : '- ';
        const lines = v.slice(lineA, b).split('\n'), off = lines.every((l) => l.startsWith(mark));
        const s = lines.map((l) => (off ? l.slice(2) : mark + l.replace(f === 'heading' ? /^#+ / : /^[-*] /, ''))).join('\n');
        replace(lineA, b, s, lineA + s.length);
      }
    };
    return () => { noteEditor.format = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const open = caret >= 0 ? /\{\{\s*([\p{L}\p{N}_.]*)$/u.exec(text.slice(0, caret)) : null;
  const query = open?.[1]?.toLowerCase();
  const options = useMemo(() => (query === undefined ? [] : suggestions(query)), [query]);
  const choose = (name: string) => {
    const rest = text.slice(caret).startsWith('}}') ? 2 : 0;
    replace(caret - open![0].length, caret + rest, `{{${name}}}`);
  };

  const key = (e: KeyboardEvent) => {
    e.stopPropagation();
    const el = ref.current!, mod = e.ctrlKey || e.metaKey;
    if (options.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setPick((pick + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose((options[pick] ?? options[0]!).name); return; }
    }
    if (mod && e.key === 'b') { e.preventDefault(); noteEditor.format!('bold'); }
    else if (mod && e.key === 'i') { e.preventDefault(); noteEditor.format!('italic'); }
    else if (e.key === 'Escape' || (mod && e.key === 'Enter')) el.blur();
    else if (e.key === 'Enter' && !e.shiftKey) {
      // Continue bullet lists; Enter on an empty bullet ends the list.
      const at = el.selectionStart, ls = text.lastIndexOf('\n', at - 1) + 1;
      const m = /^(\s*[-*] )(.*)$/.exec(text.slice(ls, at));
      if (m) { e.preventDefault(); if (m[2]) replace(at, el.selectionEnd, `\n${m[1]}`); else replace(ls, at, ''); }
    }
  };
  return (
    <div className="relative">
      <textarea ref={ref} className="field md block" rows={1} value={text} placeholder="Start typing…"
        onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart); setPick(0); }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)} onKeyDown={key} onPointerDown={(e) => e.stopPropagation()}
        onBlur={() => { setText(ref.current!.value, true); stopEditing(card.id); }} />
      {options.length > 0 && <Suggest options={options} pick={pick} onPick={choose} />}
    </div>
  );
}

export interface Option { name: string; label: string; display: string; where: string }
export function suggestions(query: string, excludeId?: string): Option[] {
  const { ws, results, boardId } = get();
  const out: (Option & { rank: number })[] = [];
  for (const b of Object.values(ws.boards)) for (const c of Object.values(b.cards)) {
    if (c.type !== 'value' || c.id === excludeId) continue;
    const here = b.id === boardId, name = here ? c.key : `${b.slug}.${c.key}`;
    if (query && !name.includes(query) && !c.label.toLowerCase().includes(query)) continue;
    out.push({ name, label: c.label, display: results.get(c.id)?.display ?? '', where: here ? '' : b.title, rank: (here ? 0 : 10) + (c.key.startsWith(query) ? 0 : 1) });
  }
  return out.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name)).slice(0, 8);
}
export function Suggest({ options, pick, onPick }: { options: Option[]; pick: number; onPick: (name: string) => void }) {
  return (
    <div className="panel absolute left-0 top-full z-50 mt-1 w-72 p-1" role="listbox" data-testid="suggest">
      {options.map((o, i) => (
        <button key={o.name} role="option" aria-selected={i === pick} onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); onPick(o.name); }}
          className={`flex w-full items-baseline gap-2 rounded px-2 py-1.5 text-left text-[13px] ${i === pick ? 'bg-hover' : ''}`}>
          <span className="truncate font-mono text-[12px]">{o.name}</span>
          <span className="flex-1 truncate text-[12px] text-muted">{o.where && `in ${o.where}`}</span>
          <span className="tabular-nums">{o.display}</span>
        </button>
      ))}
    </div>
  );
}
