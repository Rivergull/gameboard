import { Fragment, type ReactNode } from 'react';
import { useStore } from './store.ts';
import { findValue, hideTip, showValueTip } from './values.ts';

function ValueToken({ name, boardId }: { name: string; boardId: string }) {
  const text = useStore((s) => { void s.results; void s.ws; const l = findValue(boardId, name); return l ? l.result.display || '0' : '#REF!'; });
  const bad = text.startsWith('#');
  return (
    <span className={`value-token ${bad ? 'value-token-bad' : ''}`} onPointerEnter={(e) => showValueTip(e.currentTarget, findValue(boardId, name), name)} onPointerLeave={hideTip}>
      {text}
    </span>
  );
}

const INLINE = /(\{\{\s*[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)?\s*\}\})|(\*\*[^*]+?\*\*)|(\*[^*\s](?:[^*]*[^*\s])?\*)|(~~[^~]+~~)|(`[^`]+`)|(\[[^\]]+\]\(https?:\/\/[^\s)]+\))|(https?:\/\/[^\s<>)]+)/gu;

function inline(text: string, boardId: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0, i = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const s = m[0], k = i++;
    if (m[1]) out.push(<ValueToken key={k} name={s.slice(2, -2).trim().toLowerCase()} boardId={boardId} />);
    else if (m[2]) out.push(<strong key={k}>{inline(s.slice(2, -2), boardId)}</strong>);
    else if (m[3]) out.push(<em key={k}>{inline(s.slice(1, -1), boardId)}</em>);
    else if (m[4]) out.push(<s key={k}>{inline(s.slice(2, -2), boardId)}</s>);
    else if (m[5]) out.push(<code key={k}>{s.slice(1, -1)}</code>);
    else {
      const link = /^\[([^\]]+)\]\((.+)\)$/.exec(s);
      out.push(<a key={k} href={link ? link[2] : s} target="_blank" rel="noreferrer noopener" onPointerDown={(e) => e.stopPropagation()}>{link ? link[1] : s}</a>);
    }
    last = m.index + s.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** One run of text with live {{values}}, for interface elements. */
export const InlineText = ({ text, boardId }: { text: string; boardId: string }) => <>{inline(text, boardId)}</>;

/** Small Markdown subset rendered straight to React nodes, so note text can never inject HTML. */
export function Markdown({ text, boardId }: { text: string; boardId: string }) {
  return (
    <div className="md">
      {text.split('\n').map((line, i) => {
        if (/^\s*([-*_])\1{2,}\s*$/.test(line)) return <hr key={i} />;
        const h = /^(#{1,3}) (.*)$/.exec(line);
        if (h) { const T = `h${h[1]!.length}` as 'h1'; return <T key={i}>{inline(h[2]!, boardId)}</T>; }
        const li = /^(\s*)([-*•]|\d+[.)]) (.*)$/.exec(line);
        if (li) return <div key={i} className="md-li" style={{ paddingLeft: Math.floor(li[1]!.length / 2) * 16 }}><span className="md-dot">{/\d/.test(li[2]!) ? li[2] : '•'}</span><span>{inline(li[3]!, boardId)}</span></div>;
        return <Fragment key={i}>{line ? <p>{inline(line, boardId)}</p> : <p className="md-gap">{'\u00a0'}</p>}</Fragment>;
      })}
    </div>
  );
}
