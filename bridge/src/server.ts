import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createMcpExpressApp } from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { FORMAT, IdSchema, MIME, type Asset } from '@gameboard/shared';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import { LocalBackend } from './backend.ts';
import { allowedHosts, HOST, isLocalOrigin, log, originAllowed, WEB_DIST } from './config.ts';
import { MAX_IMAGE } from './image.ts';
import { buildServer } from './mcp.ts';
import type { Shot } from './screenshot.ts';
import type { WorkspaceStore } from './store.ts';

const ASSET_NAME = /^([A-Za-z0-9_-]{1,64})\.(png|webp|jpg|gif|svg)$/;
const parseAsset = (name: string) => { const m = ASSET_NAME.exec(name); return m && { id: m[1]!, ext: m[2] as Asset['ext'] }; };
const ShotBody = z.object({ boardId: IdSchema, frameId: IdSchema.optional(), theme: z.enum(['light', 'dark']).optional(), maxSize: z.number().min(300).max(4000).optional(), scale: z.number().min(0.5).max(3).optional(), inlineBase64: z.boolean().optional() });

export async function startServer(store: WorkspaceStore, port: number): Promise<{ server: Server; origin: string }> {
  // Host and Origin validation (DNS rebinding, cross-site requests) come with the MCP express app.
  const app = createMcpExpressApp({ host: HOST, allowedOrigins: allowedHosts, jsonLimit: '64mb' });
  let origin = '';
  const backend = new LocalBackend(store, async () => origin);

  app.use((req, res, next) => {
    const o = req.headers.origin;
    if (o && originAllowed(o)) {
      res.setHeader('Access-Control-Allow-Origin', o);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'content-type, mcp-protocol-version, mcp-session-id, authorization');
      // Lets an HTTPS page on a public site (GitHub Pages) reach this loopback server in Chromium.
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    if (req.method === 'OPTIONS') { res.status(204).end(); return; }
    next();
  });

  app.get('/api/health', (_q, res) => { res.json({ app: 'gameboard', dir: store.dir, format: FORMAT }); });
  app.get('/api/workspace', (_q, res) => { res.json({ workspace: store.ws, hash: store.hash, rev: store.rev, history: store.history, format: FORMAT }); });
  app.post('/api/ops', (req, res) => {
    const b = z.object({ ops: z.array(z.unknown()), label: z.string().optional(), source: z.enum(['ai', 'browser']).default('browser') }).parse(req.body);
    const c = store.commit(b.ops, { source: b.source, ...(b.label ? { label: b.label } : {}) });
    res.json({ rev: c.rev, hash: c.hash });
  });
  app.get('/api/assets', (_q, res) => { res.json(store.assetIds()); });
  app.put('/api/assets/:file', express.raw({ type: () => true, limit: MAX_IMAGE }), (req, res) => {
    const a = parseAsset(String(req.params.file));
    if (!a || !Buffer.isBuffer(req.body)) { res.status(400).send('Bad asset name or empty body'); return; }
    store.saveAsset(a, req.body);
    res.json({ ok: true });
  });
  app.get('/assets/:file', (req, res, next) => {
    const a = parseAsset(String(req.params.file));
    // Also the folder name of the built app's scripts, so anything we do not hold falls through to static files.
    if (!a || !existsSync(store.assetPath(a))) return next();
    res.setHeader('Content-Type', MIME[a.ext]);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.sendFile(store.assetPath(a), { dotfiles: 'allow' });
  });
  app.get('/api/history', (_q, res) => { res.json(store.history); });
  app.post('/api/history/:id/revert', (req, res) => {
    const b = z.object({ mode: z.enum(['change', 'restore']).default('change'), source: z.enum(['ai', 'browser']).default('browser') }).parse(req.body ?? {});
    res.json(store.revert(String(req.params.id), b.mode, b.source));
  });
  app.post('/api/screenshot', async (req, res) => {
    const o = ShotBody.parse(req.body);
    if (!store.ws.boards[o.boardId]) { res.status(404).send(`No board ${o.boardId}`); return; }
    const shot: Shot = await backend.screenshot(o as Parameters<typeof backend.screenshot>[0]);
    res.json(shot);
  });

  // MCP can read image files from disk, so web pages other than local ones never get to call it.
  const mcp = toNodeHandler(createMcpHandler(() => buildServer(backend), { onerror: (e) => log('mcp', e.message) }));
  app.all('/mcp', (req, res) => {
    if (!isLocalOrigin(req.headers.origin)) { res.status(403).send('MCP is only available to local clients'); return; }
    void mcp(req, res, req.body);
  });

  if (existsSync(WEB_DIST)) app.use(express.static(WEB_DIST));
  else app.get('/', (_q, res) => { res.status(503).send('The web app is not built yet. Run "npm run build", then reload.'); });

  app.use((e: Error, _q: Request, res: Response, _n: NextFunction) => {
    log(e.message);
    if (!res.headersSent) res.status((e as { status?: number }).status ?? 400).type('text').send(e instanceof z.ZodError ? z.prettifyError(e) : e.message);
  });

  const server = createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
  server.on('upgrade', (req, sock, head) => {
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (!req.url?.startsWith('/ws') || !originAllowed(req.headers.origin) || !['127.0.0.1', 'localhost', '[::1]'].includes(host)) {
      log(`Refused a WebSocket from ${req.headers.origin ?? 'unknown origin'}. To allow a site, set GAMEBOARD_ORIGINS.`);
      sock.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, sock, head, (w) => wss.emit('connection', w, req));
  });
  const Incoming = z.object({ type: z.literal('ops'), ops: z.array(z.unknown()), batch: z.string().max(100), label: z.string().max(300).optional() });
  wss.on('connection', (w: WebSocket, req: { url?: string }) => {
    const clientId = new URL(req.url ?? '', 'http://x').searchParams.get('client') ?? '';
    w.on('message', (raw) => {
      let batch = '';
      try {
        const m = Incoming.parse(JSON.parse(String(raw)));
        batch = m.batch;
        store.commit(m.ops, { source: 'browser', clientId, batch, ...(m.label ? { label: m.label } : {}) });
      } catch (e) {
        log('Rejected a browser change:', (e as Error).message);
        // Acknowledge with no changes: the client notices the hash mismatch and resyncs.
        w.send(JSON.stringify({ type: 'ops', rev: store.rev, ops: [], source: 'browser', label: '', clientId, batch, hash: store.hash }));
      }
    });
    w.on('error', (e) => log('ws', e.message));
  });
  const off = store.onChange((c) => {
    const msg = JSON.stringify(c ? { type: 'ops', ...c } : { type: 'history', entries: store.history });
    for (const w of wss.clients) if (w.readyState === w.OPEN) w.send(msg);
  });
  server.on('close', off);

  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(port, HOST, ok); });
  origin = `http://${HOST}:${(server.address() as AddressInfo).port}`;
  return { server, origin };
}
