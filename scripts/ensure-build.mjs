// Rebuild only when a source file is newer than the last build.
import { execSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const newest = (dir) => readdirSync(join(root, dir), { recursive: true, withFileTypes: true }).reduce((m, f) => (f.isFile() ? Math.max(m, statSync(join(f.parentPath, f.name)).mtimeMs) : m), 0);
const stale = (out, dirs) => !existsSync(join(root, out)) || statSync(join(root, out)).mtimeMs < Math.max(...dirs.map(newest));
const run = (cmd) => execSync(cmd, { cwd: root, stdio: ['ignore', 2, 2] });
if (stale('web/dist/index.html', ['web/src', 'web/public', 'shared/src', 'skills'])) run('npm run build -w web');
if (stale('bridge/dist/index.mjs', ['bridge/src', 'shared/src'])) run('npm run build -w bridge');
