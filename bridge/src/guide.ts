// Every agent-facing text comes from skills/gameboard/ and is read on each request, so editing the Markdown is enough.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { skillBody, skillSection } from '@gameboard/shared';
import { log, ROOT } from './config.ts';

export const SKILL_DIR = resolve(ROOT, 'skills/gameboard');
export const TOPICS = ['overview', 'formulas', 'ui_mockups', 'layout', 'all'] as const;
export type Topic = (typeof TOPICS)[number];

const read = (file: string) => readFileSync(resolve(SKILL_DIR, file), 'utf8');

export function guide(topic: Topic = 'overview'): string {
  switch (topic) {
    case 'overview': return skillBody(read('SKILL.md'));
    case 'formulas': return skillBody(read('references/formulas.md'));
    case 'ui_mockups': return skillBody(read('references/ui-mockups.md'));
    case 'layout': return `# Layout and spacing\n\n${skillSection(read('SKILL.md'), 'Layout and spacing')}`;
    case 'all': return (['overview', 'formulas', 'ui_mockups'] as const).map(guide).join('\n\n');
  }
}

/** Sent to every client when it connects. A missing file must not stop the tools from working. */
export function instructions(): string | undefined {
  try { return skillSection(read('SKILL.md'), 'Essentials'); } catch (e) { log('guide', (e as Error).message); return undefined; }
}
