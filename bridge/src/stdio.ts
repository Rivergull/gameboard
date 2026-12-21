// stdout carries MCP frames only. Every diagnostic goes to stderr through log().
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { autoBackend } from './backend.ts';
import { log, WORKSPACE } from './config.ts';
import { buildServer } from './mcp.ts';
import { closeBrowser } from './screenshot.ts';
import { startServer } from './server.ts';

const backend = autoBackend(WORKSPACE, (store) => startServer(store, 0));
serveStdio(() => buildServer(backend), { onerror: (e) => log('mcp', e.message) });
log(`MCP server ready on stdio. Workspace: ${WORKSPACE}`);
process.stdin.on('end', () => void closeBrowser().finally(() => process.exit(0)));
