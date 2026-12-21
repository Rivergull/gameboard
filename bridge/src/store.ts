import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyOps, assetFile, BoardSchema, describeOps, diffWorkspace, hashWorkspace, ManifestSchema, normalizeWorkspace, OpSchema, SEED_ASSETS, seedWorkspace, uid,
  WorkspaceSchema, type Asset, type Op, type Workspace,
} from '@gameboard/shared';
import { z } from 'zod';
import { log, ROOT } from './config.ts';
import { sniff } from './image.ts';

export type Source = 'browser' | 'ai' | 'disk';
export interface HistoryEntry { id: string; at: number; source: Source; label: string; reverted?: boolean }
interface HistoryFile { entry: HistoryEntry; inverse: Op[]; before: Workspace }
export interface Committed { rev: number; ops: Op[]; source: Source; label: string; clientId?: string; batch?: string; hash: string }

const KEEP = 30;
const MERGE_MS = 60_000;

/** The ./workspace folder: one JSON file per board, real image files, and a rolling history. */
export class WorkspaceStore {
  ws!: Workspace;
  rev = 0;
  hash = '';
  history: HistoryEntry[] = [];
  private listeners = new Set<(c: Committed | null) => void>();
  private stamps = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  /** Why the files on disk cannot be read right now, if they cannot. */
  broken: string | null = null;

  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    for (const d of ['boards', 'assets', 'history', 'snapshots', 'trash']) mkdirSync(join(dir, d), { recursive: true });
    if (!existsSync(join(dir, 'manifest.json'))) this.seed();
    this.ws = this.read();
    this.hash = hashWorkspace(this.ws);
    this.loadHistory();
    this.writeChanged(null, this.ws);
    this.remember();
  }

  onChange(fn: (c: Committed | null) => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private emit(c: Committed | null) { for (const fn of this.listeners) fn(c); }

  // ------------------------------------------------------------- files
  private seed(): void {
    if (readdirSync(join(this.dir, 'boards')).length) throw new Error(`${this.dir} has boards but no manifest.json. Restore manifest.json, or move the boards folder away to start fresh.`);
    for (const a of SEED_ASSETS) for (const src of ['web/public/seed', 'web/dist/seed']) {
      const from = join(ROOT, src, assetFile(a));
      if (existsSync(from)) { copyFileSync(from, join(this.dir, 'assets', assetFile(a))); break; }
    }
    this.writeChanged(null, seedWorkspace(uid('w')));
  }

  private read(): Workspace {
    const json = (p: string): unknown => {
      try { return JSON.parse(readFileSync(join(this.dir, p), 'utf8')); } catch (e) { throw new Error(`${p}: ${(e as Error).message}`); }
    };
    const check = <T>(schema: z.ZodType<T>, p: string): T => {
      const r = schema.safeParse(json(p));
      if (!r.success) throw new Error(`${p} is not valid:\n${z.prettifyError(r.error)}`);
      return r.data;
    };
    const manifest = check(ManifestSchema, 'manifest.json');
    const boards: Workspace['boards'] = {};
    for (const f of readdirSync(join(this.dir, 'boards'))) {
      if (!f.endsWith('.json')) continue;
      const b = check(BoardSchema, `boards/${f}`);
      if (`${b.id}.json` !== f) throw new Error(`boards/${f} contains the id "${b.id}". File name and id must match.`);
      boards[b.id] = b;
    }
    return normalizeWorkspace({ manifest, boards });
  }

  /** Write to a temp file then rename, so a crash can never leave half a board behind. */
  private write(path: string, data: unknown): void {
    const full = join(this.dir, path), tmp = `${full}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
    renameSync(tmp, full);
  }
  private writeChanged(before: Workspace | null, after: Workspace): void {
    for (const b of Object.values(after.boards)) if (before?.boards[b.id] !== b) this.write(`boards/${b.id}.json`, b);
    if (before) for (const id of Object.keys(before.boards)) if (!after.boards[id]) {
      const from = join(this.dir, 'boards', `${id}.json`);
      if (existsSync(from)) renameSync(from, join(this.dir, 'trash', `${Date.now()}-${id}.json`));
    }
    const index = Object.values(after.boards).map((b) => ({ id: b.id, title: b.title, parentBoardId: b.parentBoardId }));
    this.write('manifest.json', { ...after.manifest, boards: index });
  }

  private scan(): Map<string, number> {
    const m = new Map<string, number>();
    const add = (p: string) => { try { m.set(p, statSync(join(this.dir, p)).mtimeMs); } catch { /* vanished mid-scan */ } };
    add('manifest.json');
    for (const f of readdirSync(join(this.dir, 'boards'))) if (f.endsWith('.json')) add(`boards/${f}`);
    return m;
  }
  private remember() { this.stamps = this.scan(); }

  /** Pick up edits made straight to the files. Returns false while a file is unreadable. */
  reload(): boolean {
    const now = this.scan();
    if (now.size === this.stamps.size && [...now].every(([k, v]) => this.stamps.get(k) === v)) { this.broken = null; return true; }
    let next: Workspace;
    try { next = this.read(); } catch (e) {
      const why = (e as Error).message;
      if (this.broken !== why) log(`Ignoring file edit until it is fixed. ${why}`);
      this.broken = why;
      return false;
    }
    this.broken = null;
    this.stamps = now;
    const ops = diffWorkspace(this.ws, next);
    if (ops.length) this.commit(ops, { source: 'disk', label: `Files: ${describeOps(ops, this.ws)}` });
    return true;
  }
  watch(): void { this.timer ??= setInterval(() => { try { this.reload(); this.pollHistory(); } catch (e) { log((e as Error).message); } }, 1000); }
  close(): void { clearInterval(this.timer); }

  /** A change is about to overwrite hand edits we could not read: keep a copy of them in trash/. */
  private setAsideEdited(): void {
    for (const [f, t] of this.scan()) if (this.stamps.get(f) !== t) {
      const to = `${Date.now()}-unreadable-${f.replace('/', '-')}`;
      copyFileSync(join(this.dir, f), join(this.dir, 'trash', to));
      log(`${f} was unreadable and has been replaced. Your edited copy is in trash/${to}`);
    }
  }

  // ------------------------------------------------------------- changes
  commit(input: unknown, meta: { source: Source; label?: string; clientId?: string; batch?: string }): Committed {
    const ops = z.array(OpSchema).parse(input);
    const before = this.ws, after = applyOps(before, ops);
    const label = meta.label?.slice(0, 200) || describeOps(ops, before);
    if (diffWorkspace(before, after).length) {
      this.record(before, after, meta.source, label);
      if (this.broken) this.setAsideEdited();
      this.writeChanged(this.broken ? null : before, after);
      this.broken = null;
      this.ws = after;
      this.hash = hashWorkspace(after);
      this.remember();
    }
    const c: Committed = { rev: ++this.rev, ops, source: meta.source, label, hash: this.hash, ...(meta.clientId ? { clientId: meta.clientId } : {}), ...(meta.batch ? { batch: meta.batch } : {}) };
    this.emit(c);
    return c;
  }

  // ------------------------------------------------------------- history
  private historyFiles = () => readdirSync(join(this.dir, 'history')).filter((f) => f.endsWith('.json')).sort();
  private loadHistory(): void {
    this.history = this.historyFiles().reverse().flatMap((f) => { try { return [this.readHistory(f).entry]; } catch { return []; } });
  }
  private readHistory = (file: string) => JSON.parse(readFileSync(join(this.dir, 'history', file), 'utf8')) as HistoryFile;
  private pollHistory(): void {
    if (this.historyFiles().length !== this.history.length) { this.loadHistory(); this.emit(null); }
  }

  private record(before: Workspace, after: Workspace, source: Source, label: string): void {
    const last = this.history[0];
    // A burst of browser edits is one entry, so a minute of dragging cannot push AI changes out of the list.
    if (last && source === 'browser' && last.source === 'browser' && !last.reverted && Date.now() - last.at < MERGE_MS && !/^(Undo|Redo|Reverted|Restored|Pushed)/.test(label + last.label)) {
      const file = this.readHistory(`${last.id}.json`);
      const entry = { ...last, label: last.label === label ? label : `${label.replace(/ \(\+\d+ more\)$/, '')} (+${Number(/\(\+(\d+) more\)$/.exec(last.label)?.[1] ?? 0) + 1} more)` };
      this.write(`history/${last.id}.json`, { ...file, entry, inverse: diffWorkspace(after, file.before) } satisfies HistoryFile);
      this.history = [entry, ...this.history.slice(1)];
    } else {
      const entry: HistoryEntry = { id: `${String(Date.now()).padStart(14, '0')}-${uid('h')}`, at: Date.now(), source, label };
      this.write(`history/${entry.id}.json`, { entry, inverse: diffWorkspace(after, before), before } satisfies HistoryFile);
      this.history = [entry, ...this.history];
      for (const old of this.history.splice(KEEP)) rmSync(join(this.dir, 'history', `${old.id}.json`), { force: true });
    }
    this.emit(null);
  }

  /** `change` undoes one entry and keeps later work. `restore` returns everything to just before it. */
  revert(id: string, mode: 'change' | 'restore', source: Source): { label: string; ops: number } {
    const hit = this.history.find((h) => h.id === id);
    if (!hit) throw new Error(`No history entry ${id}. Use list_history to see current ids.`);
    const file = this.readHistory(`${id}.json`);
    const target = mode === 'restore' ? normalizeWorkspace(WorkspaceSchema.parse(file.before)) : normalizeWorkspace(applyOps(this.ws, file.inverse));
    const ops = diffWorkspace(this.ws, target);
    const label = mode === 'restore' ? `Restored to before: ${hit.label}` : `Reverted: ${hit.label}`;
    if (ops.length) this.commit(ops, { source, label });
    if (mode === 'change') {
      const entry = { ...hit, reverted: true };
      if (this.history.some((h) => h.id === id)) {
        this.write(`history/${id}.json`, { ...file, entry });
        this.history = this.history.map((h) => (h.id === id ? entry : h));
        this.emit(null);
      }
    }
    return { label, ops: ops.length };
  }

  // ------------------------------------------------------------- assets
  assetPath = (a: Pick<Asset, 'id' | 'ext'>) => join(this.dir, 'assets', assetFile(a));
  assetIds = () => readdirSync(join(this.dir, 'assets')).filter((f) => !f.endsWith('.tmp')).map((f) => f.replace(/\.\w+$/, ''));
  saveAsset(a: Pick<Asset, 'id' | 'ext'>, bytes: Buffer): string {
    if (sniff(bytes) !== a.ext) throw new Error(`File content is not a ${a.ext} image.`);
    const full = this.assetPath(a), tmp = `${full}.${process.pid}.tmp`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, full);
    return full;
  }
}
