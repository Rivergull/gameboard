import { allowedHosts, log, PORT, WORKSPACE } from './config.ts';
import { closeBrowser } from './screenshot.ts';
import { startServer } from './server.ts';
import { WorkspaceStore } from './store.ts';

try {
  const store = new WorkspaceStore(WORKSPACE);
  const { server, origin } = await startServer(store, PORT);
  store.watch();
  log(`Canvas     ${origin}`);
  log(`MCP (HTTP) ${origin}/mcp`);
  log(`Workspace  ${WORKSPACE}`);
  log(`Web pages allowed to connect: ${allowedHosts.join(', ')}`);
  const stop = () => { store.close(); server.closeAllConnections(); server.close(); void closeBrowser().finally(() => process.exit(0)); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} catch (e) {
  const err = e as NodeJS.ErrnoException;
  log(err.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Is the bridge already running? Set GAMEBOARD_PORT to use another port.` : err.message);
  process.exit(1);
}
