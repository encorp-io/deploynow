"use client";

/**
 * A small Markdown renderer for the guide (docs/guide/*.md): headings with
 * anchors, paragraphs, lists (one nested level), tables, quotes, fenced code
 * with a copy button, and inline code, bold, italic and links. Only what the
 * guide uses; no HTML is passed through.
 */
import Link from "next/link";
import { Fragment, useState, type ReactNode } from "react";
import { Check, Copy, Link2 } from "lucide-react";
import { headingId } from "@/lib/guide/pack";

type Block =
  | { kind: "h"; level: 2 | 3 | 4; text: string }
  | { kind: "p"; text: string }
  | { kind: "quote"; text: string }
  | { kind: "code"; lang: string; text: string }
  | { kind: "list"; ordered: boolean; items: { text: string; children: string[] }[] }
  | { kind: "table"; head: string[]; rows: string[][] };

const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

export function parseMarkdown(md: string): Block[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^(```|~~~)\s*([\w-]*)\s*$/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith(fence[1])) body.push(lines[i++]);
      i++;
      out.push({ kind: "code", lang: fence[2], text: body.join("\n") });
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      out.push({ kind: "h", level: Math.min(4, Math.max(2, h[1].length)) as 2 | 3 | 4, text: h[2].trim() });
      i++;
      continue;
    }
    if (line.trimStart().startsWith("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trimStart().startsWith("|")) rows.push(cells(lines[i++]));
      out.push({ kind: "table", head, rows });
      continue;
    }
    if (line.startsWith(">")) {
      const body: string[] = [];
      while (i < lines.length && lines[i].startsWith(">")) body.push(lines[i++].replace(/^>\s?/, ""));
      out.push({ kind: "quote", text: body.join(" ") });
      continue;
    }
    const li = /^(\s*)([-*]|\d+\.)\s+(.*)$/;
    const first = li.exec(line);
    if (first && first[1].length === 0) {
      const ordered = /\d/.test(first[2]);
      const items: { text: string; children: string[] }[] = [];
      while (i < lines.length) {
        const m = li.exec(lines[i]);
        if (m && m[1].length === 0) {
          items.push({ text: m[3], children: [] });
        } else if (m && items.length) {
          items[items.length - 1].children.push(m[3]);
        } else if (lines[i].trim() && /^\s{2,}\S/.test(lines[i]) && items.length) {
          const last = items[items.length - 1];
          if (last.children.length) last.children[last.children.length - 1] += " " + lines[i].trim();
          else last.text += " " + lines[i].trim();
        } else break;
        i++;
      }
      out.push({ kind: "list", ordered, items });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|~~~|>|\s*[-*]\s|\d+\.\s|\s*\|)/.test(lines[i])) para.push(lines[i++].trim());
    if (!para.length) para.push(lines[i++].trim());
    out.push({ kind: "p", text: para.join(" ") });
  }
  return out;
}

/** Inline Markdown: `code`, **bold**, *italic*, [text](href). */
export function Inline({ text }: { text: string }): ReactNode {
  const parts: ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+?\*\*)|(\*[^*\s][^*]*?\*)|(\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const t = m[0];
    if (m[1]) parts.push(<code key={k++} className="dn-md-code">{t.slice(1, -1)}</code>);
    else if (m[2]) parts.push(<strong key={k++} className="font-semibold text-text-primary"><Inline text={t.slice(2, -2)} /></strong>);
    else if (m[3]) parts.push(<em key={k++}><Inline text={t.slice(1, -1)} /></em>);
    else {
      const lm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(t)!;
      const href = lm[2];
      const label = <Inline text={lm[1]} />;
      parts.push(
        href.startsWith("/") || href.startsWith("#") ? (
          <Link key={k++} href={href} className="text-accent hover:underline underline-offset-2">{label}</Link>
        ) : /^https?:\/\//.test(href) ? (
          <a key={k++} href={href} target="_blank" rel="noreferrer noopener" className="text-accent hover:underline underline-offset-2">{label}</a>
        ) : (
          <Fragment key={k++}>{label}</Fragment>
        ),
      );
    }
    last = m.index + t.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

export function CopyButton({ text, label = "Copy", className = "" }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        await navigator.clipboard?.writeText(text).catch(() => {});
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
      className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium text-text-secondary hover:text-text-primary hover:bg-bg-card-hover border border-border ${className}`}
      aria-label={label}
    >
      {done ? <Check className="w-3.5 h-3.5 text-success" /> : <Copy className="w-3.5 h-3.5" />}
      {done ? "Copied" : label}
    </button>
  );
}

function Heading({ level, text }: { level: 2 | 3 | 4; text: string }) {
  const id = headingId(text);
  const Tag = `h${level}` as "h2" | "h3" | "h4";
  const size = level === 2 ? "text-lg mt-10 mb-3" : level === 3 ? "text-base mt-7 mb-2" : "text-sm mt-5 mb-2";
  return (
    <Tag id={id} className={`group scroll-mt-24 font-semibold tracking-[-0.01em] text-text-primary ${size}`}>
      <Inline text={text} />
      <a href={`#${id}`} aria-label="Link to this section" className="ml-2 opacity-0 group-hover:opacity-100 text-text-muted hover:text-accent align-middle">
        <Link2 className="inline w-3.5 h-3.5" />
      </a>
    </Tag>
  );
}

export default function Markdown({ source }: { source: string }) {
  const blocks = parseMarkdown(source);
  return (
    <div className="text-[14.5px] leading-relaxed text-text-secondary [&>*:first-child]:mt-0">
      {blocks.map((b, i) => {
        switch (b.kind) {
          case "h":
            return <Heading key={i} level={b.level} text={b.text} />;
          case "p":
            return <p key={i} className="my-3"><Inline text={b.text} /></p>;
          case "quote":
            return (
              <div key={i} className="my-4 rounded-xl border border-accent/25 bg-accent/[0.06] px-4 py-3 text-text-primary">
                <Inline text={b.text} />
              </div>
            );
          case "code":
            return (
              <div key={i} className="relative my-4 group">
                <pre className="overflow-x-auto rounded-xl border border-border bg-bg-secondary px-4 py-3.5 text-[12.5px] leading-[1.6] font-mono text-text-primary">
                  <code>{b.text}</code>
                </pre>
                <CopyButton text={b.text} className="absolute top-2 right-2 bg-bg-card opacity-80 group-hover:opacity-100" />
              </div>
            );
          case "list": {
            const Tag = b.ordered ? "ol" : "ul";
            return (
              <Tag key={i} className={`my-3 space-y-1.5 pl-5 ${b.ordered ? "list-decimal" : "list-disc"} marker:text-text-muted`}>
                {b.items.map((it, j) => (
                  <li key={j} className="pl-1">
                    <Inline text={it.text} />
                    {it.children.length > 0 && (
                      <ul className="mt-1.5 space-y-1 pl-5 list-[circle] marker:text-text-muted">
                        {it.children.map((c, n) => <li key={n}><Inline text={c} /></li>)}
                      </ul>
                    )}
                  </li>
                ))}
              </Tag>
            );
          }
          case "table":
            return (
              <div key={i} className="my-4 overflow-x-auto rounded-xl border border-border">
                <table className="w-full text-sm">
                  <thead className="bg-bg-secondary">
                    <tr>{b.head.map((h, j) => <th key={j} className="text-left font-semibold text-text-primary px-3.5 py-2.5 border-b border-border"><Inline text={h} /></th>)}</tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {b.rows.map((r, j) => (
                      <tr key={j}>{r.map((c, n) => <td key={n} className="px-3.5 py-2.5 align-top"><Inline text={c} /></td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
        }
      })}
    </div>
  );
}
