/**
 * @file jarvis-markdown.tsx
 * @description Monochrome GitHub-Flavored Markdown renderer for JARVIS Chat & Today HUD.
 *
 * @responsibilities
 * - Render headings, bold/italic, lists, blockquotes, code blocks (with Copy), links, and GFM tables
 * - Maintain generous paragraph rhythm, safe long-URL wrapping, and monochrome `cd-*` tokens
 */

"use client";

import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";
import { cn } from "@/lib/cn";

interface JarvisMarkdownProps {
  content: string;
  compact?: boolean;
  className?: string;
}

function CodeBlock({ children }: { children: React.ReactNode }) {
  const [copied, setCopied] = useState(false);
  const text = extractText(children);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable
    }
  };
  return (
    <div className="my-3 overflow-hidden rounded-lg border border-cd-line bg-cd-bg/90 last:mb-0">
      <div className="flex items-center justify-end border-b border-cd-line/70 bg-cd-surface/60 px-2.5 py-1">
        <button
          type="button"
          onClick={() => void copy()}
          aria-label="Copy code"
          className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 font-mono text-3xs text-cd-muted transition-colors hover:text-cd-text"
        >
          {copied ? (
            <Check className="size-2.5 text-cd-ok" aria-hidden="true" />
          ) : (
            <Copy className="size-2.5" aria-hidden="true" />
          )}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-2xs/relaxed text-cd-text">
        {children}
      </pre>
    </div>
  );
}

function extractText(node: React.ReactNode): string {
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (node && typeof node === "object" && "props" in node) {
    const props = (node as { props?: { children?: React.ReactNode } }).props;
    return extractText(props?.children);
  }
  return "";
}

const TOOL_JSON_REPLY_RE =
  /\b(?:propose_crud|workspace_propose)\b[\s\S]*\{[\s\S]*"(?:type|action|entity|operation|filter)"/i;

export function visibleMarkdown(content: string): string {
  if (
    TOOL_JSON_REPLY_RE.test(content) ||
    /"type"\s*:\s*"calendar_event"/.test(content)
  ) {
    return "I need a clearer change request before I can queue an approval. Name the task, reminder, or calendar event to create, update, or delete.";
  }
  return content;
}

export function JarvisMarkdown({
  content,
  compact = false,
  className,
}: JarvisMarkdownProps) {
  const rendered = visibleMarkdown(content);
  return (
    <div
      className={cn(
        "jarvis-markdown min-w-0 wrap-anywhere text-cd-text",
        compact ? "text-xs/relaxed" : "text-subhead/7",
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => (
            <p className="mb-3 whitespace-pre-wrap last:mb-0">{children}</p>
          ),
          h1: ({ children }) => (
            <h1 className="mt-5 mb-2 text-lg font-semibold tracking-tight text-cd-text first:mt-0">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="mt-4 mb-2 text-base font-semibold tracking-tight text-cd-text first:mt-0">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="mt-3 mb-1.5 text-sm font-semibold text-cd-text first:mt-0">
              {children}
            </h3>
          ),
          ul: ({ children }) => (
            <ul className="mb-3 list-disc space-y-1.5 pl-5 last:mb-0">
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol className="mb-3 list-decimal space-y-1.5 pl-5 last:mb-0">
              {children}
            </ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          strong: ({ children }) => (
            <strong className="font-semibold text-white">{children}</strong>
          ),
          em: ({ children }) => (
            <em className="text-cd-text-soft italic">{children}</em>
          ),
          blockquote: ({ children }) => (
            <blockquote className="my-3 border-l-2 border-cd-line-strong pl-3.5 text-cd-muted">
              {children}
            </blockquote>
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="break-all underline decoration-cd-line-strong underline-offset-2 hover:text-white"
            >
              {children}
            </a>
          ),
          code: ({ className: codeClass, children }) => {
            const isBlock = Boolean(codeClass?.includes("language-"));
            if (isBlock) {
              return <code className="font-mono">{children}</code>;
            }
            return (
              <code className="rounded-sm bg-cd-surface-2 px-1.5 py-0.5 font-mono text-[0.87em] text-cd-text">
                {children}
              </code>
            );
          },
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          table: ({ children }) => (
            <div className="my-3 overflow-x-auto rounded-lg border border-cd-line last:mb-0">
              <table className="w-full border-collapse text-left text-2xs">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="border-b border-cd-line bg-cd-surface-2 font-mono text-3xs tracking-wider text-cd-muted uppercase">
              {children}
            </thead>
          ),
          tbody: ({ children }) => (
            <tbody className="divide-y divide-cd-line/60">{children}</tbody>
          ),
          tr: ({ children }) => (
            <tr className="transition-colors hover:bg-cd-surface-2/50">
              {children}
            </tr>
          ),
          th: ({ children }) => (
            <th className="px-3 py-2 font-medium whitespace-nowrap">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="px-3 py-2 align-top text-cd-text">{children}</td>
          ),
          hr: () => <hr className="my-4 border-cd-line" />,
        }}
      >
        {rendered}
      </ReactMarkdown>
    </div>
  );
}
