import { indexNames, type NameIndex, type Results } from './compute.ts';
import { evaluate, FormulaError, isFormula, parseCached, parseRaw, PLACEHOLDER } from './formula.ts';
import type { UiCard, UiKind, Workspace } from './types.ts';

/** Starting size and content of each interface element, for a screen about 1280 px wide. */
export const UI_DEFAULTS: Record<UiKind, { w: number; h: number; text: string; fontSize: number; radius: number; value?: string }> = {
  panel: { w: 360, h: 220, text: '', fontSize: 16, radius: 10 },
  button: { w: 160, h: 44, text: 'Button', fontSize: 16, radius: 8 },
  bar: { w: 240, h: 22, text: '', fontSize: 13, radius: 6, value: '75%' },
  badge: { w: 64, h: 26, text: 'New', fontSize: 13, radius: 999 },
  text: { w: 200, h: 30, text: 'Text', fontSize: 20, radius: 0 },
  divider: { w: 240, h: 2, text: '', fontSize: 16, radius: 0 },
};
export const FRAME_PRESETS = [
  { id: 'desktop', label: 'Desktop 16:9', w: 1280, h: 720 },
  { id: 'fullhd', label: 'Full HD 16:9', w: 1920, h: 1080 },
  { id: 'phone', label: 'Phone portrait', w: 390, h: 844 },
  { id: 'phone_landscape', label: 'Phone landscape', w: 844, h: 390 },
  { id: 'tablet', label: 'Tablet 4:3', w: 1024, h: 768 },
  { id: 'popup', label: 'Popup', w: 480, h: 320 },
] as const;
export type FramePreset = (typeof FRAME_PRESETS)[number]['id'];

/** Accept "player_hp" as well as "=player_hp": in these fields a bare word can only mean a formula. */
export function bindExpr(input: string): string {
  const s = input.trim();
  if (!s || isFormula(s)) return s;
  try { parseRaw(s); return s; } catch { return `=${s}`; }
}

/** Work out a number or formula typed on an interface element, as seen from its board. */
export function evaluateOn(results: Results, boardId: string, expr: string, names: NameIndex): number {
  const p = parseCached(expr);
  if ('error' in p) throw p.error;
  return evaluate(p.ast, {
    ref(name) {
      const c = names.resolve(boardId, name), r = c && results.get(c.id);
      if (!c || !r) throw new FormulaError('#REF!', `No Value Box with the key "${name}"${name.includes('.') ? '' : ' on this board'}`);
      if (r.error) throw new FormulaError(r.error.code, `From ${c.label || c.key}: ${r.error.message}`);
      return r.value!;
    },
    inputs() { throw new FormulaError('#ERR', 'INPUTS only works in Value Boxes'); },
  });
}

export interface UiState {
  /** Progress bars: how full, 0 to 1. */
  fill?: number;
  disabled?: boolean;
  error?: { code: string; message: string };
}
export function uiState(ws: Workspace, results: Results, boardId: string, c: UiCard, names = indexNames(ws)): UiState {
  const out: UiState = {};
  try {
    if (c.kind === 'bar') {
      const v = c.value?.trim() ? evaluateOn(results, boardId, c.value, names) : 0, max = c.max?.trim() ? evaluateOn(results, boardId, c.max, names) : 1;
      out.fill = max > 0 ? Math.min(1, Math.max(0, v / max)) : 0;
    }
    if (c.kind === 'button' && c.disabledWhen?.trim()) out.disabled = evaluateOn(results, boardId, c.disabledWhen, names) !== 0;
  } catch (e) {
    out.error = { code: e instanceof FormulaError ? e.code : '#ERR', message: (e as Error).message };
  }
  return out;
}

/** Text with every {{key}} replaced by its current value. */
export const resolveText = (results: Results, boardId: string, text: string, names: NameIndex): string =>
  text.replace(PLACEHOLDER, (_w, name: string) => { const c = names.resolve(boardId, name.toLowerCase()); return c ? results.get(c.id)?.display || '0' : '#REF!'; });
