/** Reads the parts of skills/gameboard/SKILL.md that each channel needs. Pure text in, text out. */
const clean = (md: string) => md.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

/** The guide without its YAML header. */
export const skillBody = (md: string): string => clean(md).replace(/^---\n[\s\S]*?\n---\n/, '').trim();

/** The text under one "## " heading, without the heading itself. */
export function skillSection(md: string, heading: string): string {
  const part = skillBody(md).split(/^## /m).find((s) => s.startsWith(`${heading}\n`));
  if (!part) throw new Error(`SKILL.md has no "## ${heading}" section.`);
  return part.slice(heading.length + 1).trim();
}
