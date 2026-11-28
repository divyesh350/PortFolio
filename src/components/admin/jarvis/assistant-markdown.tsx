/**
 * @file assistant-markdown.tsx
 * @description Lightweight Markdown renderer for Center assistant bubbles (no react-markdown).
 */

import type { ReactNode } from "react";
import Link from "next/link";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderInline(line: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const re =
    /(\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\)|https?:\/\/[^\s<]+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;

  while ((m = re.exec(line)) !== null) {
    if (m.index > last) {
      parts.push(escapeHtml(line.slice(last, m.index)));
    }
    const token = m[0];
    if (token.startsWith("**")) {
      parts.push(
        <strong key={key++} className="font-semibold text-ink">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("*")) {
      parts.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    } else if (token.startsWith("[")) {
      const md = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (md) {
        const href = md[2]!;
        const isInternal = href.startsWith("/");
        parts.push(
          isInternal ? (
            <Link
              key={key++}
              href={href}
              className="text-arc underline underline-offset-2"
            >
              {md[1]}
            </Link>
          ) : (
            <a
              key={key++}
              href={href}
              className="text-arc underline underline-offset-2"
              target="_blank"
              rel="noreferrer"
            >
              {md[1]}
            </a>
          ),
        );
      } else {
        parts.push(escapeHtml(token));
      }
    } else {
      parts.push(
        <a
          key={key++}
          href={token}
          className="text-arc underline underline-offset-2 break-all"
          target="_blank"
          rel="noreferrer"
        >
          {token}
        </a>,
      );
    }
    last = m.index + token.length;
  }

  if (last < line.length) {
    parts.push(escapeHtml(line.slice(last)));
  }
  return parts.length > 0 ? parts : [escapeHtml(line)];
}

interface AssistantMarkdownProps {
  content: string;
  className?: string;
}

export function AssistantMarkdown({
  content,
  className,
}: AssistantMarkdownProps) {
  const lines = content.split("\n");
  const nodes: ReactNode[] = [];
  let listBuffer: string[] = [];
  let key = 0;

  const flushList = () => {
    if (listBuffer.length === 0) return;
    nodes.push(
      <ul
        key={`ul-${key++}`}
        className="list-disc pl-4 space-y-1 text-sm text-ink/90"
      >
        {listBuffer.map((item, i) => (
          <li key={i}>{renderInline(item)}</li>
        ))}
      </ul>,
    );
    listBuffer = [];
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^#{1,3}\s+/.test(line)) {
      flushList();
      const level = line.match(/^#+/)?.[0].length ?? 1;
      const text = line.replace(/^#{1,3}\s+/, "");
      const Tag = level === 1 ? "h3" : level === 2 ? "h4" : "h5";
      nodes.push(
        <Tag
          key={`h-${key++}`}
          className={
            level === 1
              ? "font-display text-base font-bold uppercase tracking-wide text-gold"
              : "font-mono text-xs font-bold uppercase tracking-wider text-mute"
          }
        >
          {renderInline(text)}
        </Tag>,
      );
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      listBuffer.push(line.replace(/^[-*]\s+/, ""));
      continue;
    }

    flushList();

    if (!line.trim()) {
      nodes.push(<div key={`sp-${key++}`} className="h-2" aria-hidden />);
      continue;
    }

    nodes.push(
      <p key={`p-${key++}`} className="text-sm leading-relaxed">
        {renderInline(line)}
      </p>,
    );
  }

  flushList();

  return (
    <div className={className ?? "space-y-1.5 whitespace-normal"}>{nodes}</div>
  );
}
