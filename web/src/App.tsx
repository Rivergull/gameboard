import { useEffect } from 'react';
import { placeCard } from '@gameboard/shared';
import { Canvas } from './canvas/Canvas.tsx';
import { openCard } from './canvas/CardView.tsx';
import { fitContent, rectOf, zoomAt } from './canvas/geometry.ts';
import { activateTool, deleteSelection, HistoryDrawer, Modals, Overlays, Toolbar, TopBar, Tray, ZoomPill } from './panels/chrome.tsx';
import { SelectionBar } from './panels/SelectionBar.tsx';
import { ValueEditor } from './panels/ValueEditor.tsx';
import { duplicate } from './clipboard.ts';
import { board, get, mutate, redo, set, setSettings, undo, useStore } from './store.ts';
import type { Tool } from './canvas/interact.ts';

const TOOL_KEYS: Record<string, Tool> = { n: 'note', v: 'value', i: 'image', b: 'board', c: 'column', l: 'line', t: 'checklist' };

function onKey(e: KeyboardEvent): void {
  if ((e.target as Element).closest?.('input,textarea,dialog')) return;
  const s = get(), mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  const run = (fn: () => void) => { e.preventDefault(); fn(); };
  if (e.key === ' ') {
    // Buttons keep Space as their own activation key.
    if (!(e.target as Element).closest?.('button')) { e.preventDefault(); document.body.classList.add('space'); }
    return;
  }
  if (mod) {
    if (k === 'z') run(e.shiftKey ? redo : undo);
    else if (k === 'y') run(redo);
    else if (k === 'd' && s.sel.length) run(() => duplicate(s.sel));
    else if (k === 'a') run(() => set({ sel: Object.values(board().cards).filter((c) => !c.unsorted && !c.columnId).map((c) => c.id), selConn: null }));
    else if (k === '0') run(() => zoomAt(1));
    else if (k === '=' || k === '+') run(() => zoomAt((s.views[s.boardId]?.z ?? 1) * 1.2));
    else if (k === '-') run(() => zoomAt((s.views[s.boardId]?.z ?? 1) / 1.2));
    return;
  }
  if (e.altKey) return;
  if (e.key === 'Escape') return set({ sel: [], selConn: null, connectMode: false, valueEdit: null });
  if (e.key === 'Delete' || e.key === 'Backspace') return run(deleteSelection);
  if (e.key === 'Enter' && s.sel.length === 1 && !(e.target as Element).closest?.('button')) return run(() => { const c = board().cards[s.sel[0]!]; if (c) { if (c.type === 'column' || c.type === 'checklist') set({ editing: c.id }); else openCard(c); } });
  if (e.key.startsWith('Arrow') && s.sel.length) return run(() => {
    const n = e.shiftKey ? 10 : 1, dx = e.key === 'ArrowLeft' ? -n : e.key === 'ArrowRight' ? n : 0, dy = e.key === 'ArrowUp' ? -n : e.key === 'ArrowDown' ? n : 0;
    mutate('Nudged card', (d) => { const b = d.boards[s.boardId]!; for (const id of s.sel) { const c = b.cards[id], r = rectOf(id); if (c && r && !c.columnId) placeCard(b, id, c.x + dx, c.y + dy); } }, 'nudge');
  });
  if (e.key === '?') return run(() => set({ modal: 'help' }));
  if (k === 'g') return run(() => setSettings({ grid: !s.settings.grid }));
  if (k === 'z') return run(() => fitContent());
  // Typing a value or "=" on a selected Value Box starts editing it, as in a spreadsheet.
  const only = s.sel.length === 1 ? board().cards[s.sel[0]!] : undefined;
  if (only?.type === 'value' && /^[=0-9.\-+]$/.test(e.key)) return run(() => {
    set({ valueEdit: { id: only.id, draft: e.key } });
    requestAnimationFrame(() => requestAnimationFrame(() => { const el = document.getElementById('expr') as HTMLInputElement | null; el?.setSelectionRange(1, 1); }));
  });
  if (TOOL_KEYS[k]) run(() => activateTool(TOOL_KEYS[k]!));
}

export function App() {
  const ready = useStore((s) => s.ready), dark = useStore((s) => s.settings.dark), title = useStore((s) => s.ws.boards[s.boardId]?.title);
  useEffect(() => { document.documentElement.classList.toggle('dark', dark); }, [dark]);
  useEffect(() => { document.title = title ? `${title} · GameBoard` : 'GameBoard'; }, [title]);
  useEffect(() => {
    const up = (e: KeyboardEvent) => { if (e.key === ' ') document.body.classList.remove('space'); };
    const blur = () => document.body.classList.remove('space');
    addEventListener('keydown', onKey);
    addEventListener('keyup', up);
    addEventListener('blur', blur);
    return () => { removeEventListener('keydown', onKey); removeEventListener('keyup', up); removeEventListener('blur', blur); };
  }, []);
  if (!ready) return null;
  return (
    <div className="fixed inset-0 overflow-hidden bg-canvas text-ink">
      <Canvas />
      <Toolbar /><ZoomPill /><Tray /><SelectionBar /><ValueEditor /><HistoryDrawer /><TopBar /><Overlays /><Modals />
    </div>
  );
}
