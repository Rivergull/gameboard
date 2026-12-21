import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react';
import { editCard, type Card } from '@gameboard/shared';
import { get, mutate, set } from '../store.ts';

export const patch = (id: string, p: Partial<Card>, label = 'Edited card', merge?: string) => {
  const here = get().boardId;
  mutate(label, (d) => editCard(d, here, id, p), merge);
};
export const stopEditing = (id: string) => { if (get().editing === id) set({ editing: null }); };
export const tint = (c?: string): CSSProperties | undefined => (c && c !== 'white' ? { background: `var(--tint-${c})` } : undefined);

export function useAutosize(ref: RefObject<HTMLTextAreaElement | null>, value: string): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = '0';
    el.style.height = `${el.scrollHeight}px`;
  }, [ref, value]);
}

/**
 * Plain text that turns into a field. Saves shortly after typing pauses, and on blur, so nothing is
 * lost if the tab closes. Escape restores the starting text.
 */
export function EditableText({ value, editing, onSave, onDone, placeholder, className = '', multiline = false, selectAll = false }: {
  value: string; editing: boolean; onSave: (v: string) => void; onDone: () => void; placeholder?: string; className?: string; multiline?: boolean; selectAll?: boolean;
}) {
  if (!editing) return <div className={`${className} ${value ? '' : 'placeholder'} whitespace-pre-wrap break-words`}>{value || placeholder}</div>;
  return <Field {...{ value, onSave, onDone, placeholder, className, multiline, selectAll }} />;
}
function Field({ value, onSave, onDone, placeholder, className, multiline, selectAll }: {
  value: string; onSave: (v: string) => void; onDone: () => void; placeholder?: string; className: string; multiline: boolean; selectAll: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useDraft(value, onSave);
  const start = useRef(value);
  useAutosize(ref, text);
  useEffect(() => {
    const el = ref.current!;
    el.focus({ preventScroll: true });
    if (selectAll) el.select(); else el.setSelectionRange(el.value.length, el.value.length);
  }, [selectAll]);
  const key = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') { setText(start.current, true); onDone(); }
    else if (e.key === 'Enter' && (!multiline || e.metaKey || e.ctrlKey)) { e.preventDefault(); ref.current!.blur(); }
  };
  return (
    <textarea ref={ref} rows={1} value={text} placeholder={placeholder} className={`field ${className}`} onChange={(e) => setText(multiline ? e.target.value : e.target.value.replace(/\n/g, ' '))}
      onKeyDown={key} onPointerDown={(e) => e.stopPropagation()} onBlur={() => { setText(ref.current!.value, true); onDone(); }} />
  );
}

/** Local text state that saves after a pause and once more on unmount. */
export function useDraft(value: string, onSave: (v: string) => void): [string, (v: string, now?: boolean) => void] {
  const [text, setText] = useState(value);
  const box = useRef({ text: value, saved: value, onSave, timer: 0 });
  box.current.onSave = onSave;
  const save = () => {
    const b = box.current;
    clearTimeout(b.timer);
    if (b.text !== b.saved) { b.saved = b.text; b.onSave(b.text); }
  };
  useEffect(() => {
    addEventListener('pagehide', save, true);
    return () => { removeEventListener('pagehide', save, true); save(); };
  }, []);
  return [text, (v, now) => {
    box.current.text = v;
    setText(v);
    clearTimeout(box.current.timer);
    if (now) save(); else box.current.timer = window.setTimeout(save, 500);
  }];
}
