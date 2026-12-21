export function uid(prefix = 'c'): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8));
  return `${prefix}_${Array.from(bytes, (b) => (b % 36).toString(36)).join('')}${Date.now().toString(36).slice(-4)}`;
}

/** "Base Damage (max)" -> "base_damage_max". Keeps non-Latin letters so any language works as a key. */
export function slugify(text: string, fallback = 'value'): string {
  let s = text.normalize('NFKD').replace(/\p{M}/gu, '').normalize('NFC').toLowerCase()
    .replace(/%/g, ' pct ').replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 60);
  if (!s) s = fallback;
  if (/^\p{N}/u.test(s)) s = `_${s}`;
  return s === 'inputs' ? 'inputs_value' : s;
}

export function uniqueName(baseName: string, taken: Set<string>): string {
  if (!taken.has(baseName)) return baseName;
  const stem = baseName.replace(/_\d+$/, '') || baseName;
  for (let i = 2; ; i++) if (!taken.has(`${stem}_${i}`)) return `${stem}_${i}`;
}

export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/** cyrb53: small, fast content fingerprint. Used to detect divergence, not for security. */
export function hashString(str: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
