import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Same location whether running from bridge/src or the bridge/dist bundle. */
export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const PORT = Number(process.env.GAMEBOARD_PORT) || 4173;
export const HOST = '127.0.0.1';
export const WORKSPACE = resolve(process.env.GAMEBOARD_WORKSPACE || resolve(ROOT, 'workspace'));
export const WEB_DIST = resolve(ROOT, 'web/dist');

export const log = (...a: unknown[]) => console.error('[gameboard]', ...a);

const LOCAL = ['localhost', '127.0.0.1', '[::1]'];
/**
 * Web pages allowed to talk to the bridge. Any other site you visit is refused, since the bridge can
 * change files. Your own GitHub Pages host is derived from the git remote; add more with
 * GAMEBOARD_ORIGINS=play.example.com,other.example.com (hostnames).
 */
export const allowedHosts: string[] = (() => {
  const hosts = new Set([...LOCAL, ...(process.env.GAMEBOARD_ORIGINS ?? '').split(',').map((s) => s.trim().replace(/^https?:\/\//, '').replace(/[:/].*$/, '').toLowerCase()).filter(Boolean)]);
  try {
    const url = execFileSync('git', ['-C', ROOT, 'config', '--get', 'remote.origin.url'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const owner = /github\.com[:/]([\w-]+)\//.exec(url)?.[1];
    if (owner) hosts.add(`${owner.toLowerCase()}.github.io`);
  } catch { /* not a git checkout, or no remote yet */ }
  return [...hosts];
})();
export function originAllowed(origin: string | undefined, hosts = allowedHosts): boolean {
  if (!origin) return true; // Not a browser.
  try { const u = new URL(origin); return /^https?:$/.test(u.protocol) && hosts.includes(u.hostname); } catch { return false; }
}
export const isLocalOrigin = (origin: string | undefined) => originAllowed(origin, LOCAL);
