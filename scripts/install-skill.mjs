// Copies skills/gameboard/ into the skill folders AI agents read for every project.
//   npm run install-skill                 all agents
//   npm run install-skill -- --claude     Claude Code only
//   npm run install-skill -- --agy        Antigravity only
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../skills/gameboard', import.meta.url)), home = homedir();
const args = process.argv.slice(2), unknown = args.filter((a) => !['--agy', '--claude', '--all'].includes(a));
if (unknown.length) {
  console.error(`Unknown option: ${unknown.join(' ')}. Use --agy, --claude or --all (the default).`);
  process.exit(1);
}
const all = !args.length || args.includes('--all'), want = (a) => all || args.includes(a);
const targets = [
  ...(want('--agy') ? [['Antigravity', join(home, '.gemini/config/skills/gameboard')]] : []),
  ...(want('--agy') && existsSync(join(home, '.agents')) ? [['Shared .agents folder', join(home, '.agents/skills/gameboard')]] : []),
  ...(want('--claude') ? [['Claude Code', join(home, '.claude/skills/gameboard')]] : []),
];

/** Only a folder that holds this skill may be replaced. */
const ours = (dir) => { try { return /^name:\s*gameboard\s*$/m.test(readFileSync(join(dir, 'SKILL.md'), 'utf8')); } catch { return false; } };
const present = (path) => { try { return !!lstatSync(path); } catch { return false; } };

let failed = false;
for (const [agent, dir] of targets) {
  try {
    if (present(dir) && !ours(dir)) throw new Error('something else is there already. Move it away, then run this again');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dirname(dir), { recursive: true });
    cpSync(source, dir, { recursive: true });
    console.log(`Installed  ${agent}: ${dir}`);
  } catch (e) {
    failed = true;
    console.error(`Skipped    ${agent}: ${dir}\n           ${e.message}`);
  }
}
if (failed) process.exitCode = 1;
else console.log('Done. Start a new agent session to load it. Run this again after updating GameBoard.');
