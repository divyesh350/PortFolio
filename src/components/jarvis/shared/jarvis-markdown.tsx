/**
 * @file jarvis-markdown.tsx
 * @description Monochrome GitHub-Flavored Markdown renderer for JARVIS Chat & Today HUD.
 *
 * @responsibilities
 * - Render headings, bold/italic, lists, blockquotes, code blocks, links, and GFM tables
 * - Apply monochrome `cd-*` design tokens and compact sizing for HUD cards
 */

"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/cn";

interface JarvisMarkdownProps {
  content: string;
  compact?: boolean;
  className?: string;
}

export function JarvisMarkdown({
  content,
  compact = false,
  className,
}: JarvisMarkdownProps) {
  return (
    <div
      className={cn(
        "jarvis-markdown min-w-0 wrap-break-word",
        compact ? "text-xs/relaxed" : "text-sm/relaxed",
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => (
            <p className="mb-2 whitespace-pre-wrap last:mb-0">{children}</p>
          ),
          h1: ({ children }) => (
            <h1 className="mt-3 mb-1.5 font-semibold tracking-tight text-cd-text first:mt-0">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="mt-2.5 mb-1 font-semibold tracking-tight text-cd-text first:mt-0">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="mt-2 mb-1 font-medium text-cd-text first:mt-0">
              {children}
            </h3>
          ),
          ul: ({ children }) => (
            <ul className="mb-2 list-disc space-y-1 pl-4 last:mb-0">
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol className="mb-2 list-decimal space-y-1 pl-4 last:mb-0">
              {children}
            </ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          strong: ({ children }) => (
            <strong className="font-semibold text-cd-text">{children}</strong>
          ),
          em: ({ children }) => (
            <em className="text-cd-text-soft italic">{children}</em>
          ),
          blockquote: ({ children }) => (
            <blockquote className="my-2 border-l-2 border-cd-line-strong pl-3 text-cd-muted">
              {children}
            </blockquote>
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="underline decoration-cd-line-strong underline-offset-2 hover:text-cd-text"
            >
              {children}
            </a>
          ),
          code: ({ className: codeClass, children }) => {
            const isBlock = Boolean(codeClass?.includes("language-"));
            if (isBlock) {
              return (
                <code className="block overflow-x-auto rounded-lg border border-cd-line bg-cd-bg/80 p-2.5 font-mono text-2xs text-cd-text">
                  {children}
                </code>
              );
            }
            return (
              <code className="rounded-sm bg-cd-bg/80 px-1 py-0.5 font-mono text-[0.9em] text-cd-text">
                {children}
              </code>
            );
          },
          pre: ({ children }) => (
            <pre className="my-2 overflow-x-auto last:mb-0">{children}</pre>
          ),
          table: ({ children }) => (
            <div className="my-2 overflow-x-auto rounded-lg border border-cd-line last:mb-0">
              <table className="w-full border-collapse text-left text-2xs">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="border-b border-cd-line bg-cd-bg/60 font-mono text-3xs tracking-wider text-cd-muted uppercase">
              {children}
            </thead>
          ),
          tbody: ({ children }) => (
            <tbody className="divide-y divide-cd-line/60">{children}</tbody>
          ),
          tr: ({ children }) => (
            <tr className="transition-colors hover:bg-cd-bg/40">{children}</tr>
          ),
          th: ({ children }) => (
            <th className="px-2.5 py-1.5 font-medium whitespace-nowrap">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="px-2.5 py-1.5 align-top text-cd-text">{children}</td>
          ),
          hr: () => <hr className="my-2.5 border-cd-line" />,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
