import { createRoot } from 'react-dom/client';
import { computeWorkspace, hashWorkspace, normalizeWorkspace, seedWorkspace, uid } from '@gameboard/shared';
import { App } from './App.tsx';
import { Capture } from './Capture.tsx';
import { connectBridge } from './bridge.ts';
import { installClipboard } from './clipboard.ts';
import { kvSet, loadWorkspace, saveAll } from './db.ts';
import { restoreSplit } from './panes.ts';
import { capture, get, set, syncRoute, toast } from './store.ts';
import './styles.css';

const root = createRoot(document.getElementById('root')!);

async function start(): Promise<void> {
  if (capture) { root.render(<Capture />); return; }
  let ws = null, failed = '';
  try { ws = await loadWorkspace(); } catch (e) { failed = (e as Error).message; }
  if (failed) {
    // Never overwrite data we could not read: show the problem instead of a fresh demo.
    root.render(<div className="grid h-screen place-items-center p-8 text-center"><div className="max-w-md"><h1 className="mb-2 text-lg font-semibold">Your boards could not be opened</h1><p className="text-[14px] leading-6">This browser blocked or could not read its saved data ({failed.slice(0, 200)}). Nothing was changed. Try a normal window instead of private browsing, then reload.</p></div></div>);
    return;
  }
  if (!ws) {
    ws = seedWorkspace(uid('w'));
    await saveAll(ws);
    await kvSet('pristine', hashWorkspace(ws));
  } else ws = normalizeWorkspace(ws);
  set({ ws, boardId: ws.manifest.rootBoardId, results: computeWorkspace(ws) });
  syncRoute();
  set({ ready: true });
  restoreSplit();
  addEventListener('hashchange', syncRoute);
  installClipboard();
  root.render(<App />);
  void navigator.storage?.persist?.();
  if (get().settings.bridgeAuto) connectBridge();
}
start().catch((e: Error) => toast(e.message));
