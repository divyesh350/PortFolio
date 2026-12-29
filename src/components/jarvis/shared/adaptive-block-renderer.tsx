"use client";

/**
 * @file adaptive-block-renderer.tsx
 * @description Shared AF-20 allowlisted React component registry for Chat,
 *              Voice transcript, and Tasks detail. Never executes arbitrary
 *              model-generated HTML or JS; resolves verified refs safely.
 */

import Link from "next/link";
import { ArrowUpRight, FileText, ShieldAlert } from "lucide-react";
import {
  parseAdaptiveBlocks,
  type SafeAdaptiveBlock,
} from "@/lib/jarvis/response-blocks";

export interface AdaptiveBlockResolver {
  onOpenApproval?: (proposalId: string) => void;
  onOpenRef?: (dataRef: string, kind: string) => void;
}

function renderSingleBlock(
  block: SafeAdaptiveBlock,
  index: number,
  resolver?: AdaptiveBlockResolver,
) {
  switch (block.type) {
    case "prose":
      return (
        <p key={index} className="text-[17px]/relaxed text-jv-ink">
          {block.text}
        </p>
      );

    case "source_list":
      return (
        <section
          key={index}
          aria-label={block.title}
          className="jv-d2 rounded-(--jv-radius-card) p-4"
        >
          <h3 className="mb-2 text-sm font-semibold text-jv-ink">
            {block.title}
          </h3>
          {block.items.length === 0 ? (
            <p className="text-sm text-jv-muted">No sources available.</p>
          ) : (
            <ul className="space-y-1.5">
              {block.items.map((item, i) => (
                <li key={`${item.url}-${i}`}>
                  <a
                    href={item.url}
                    target={item.url.startsWith("/") ? undefined : "_blank"}
                    rel={item.url.startsWith("/") ? undefined : "noreferrer"}
                    className="inline-flex min-h-9 items-center gap-1.5 text-sm text-jv-accent hover:underline"
                  >
                    <span>{item.label}</span>
                    <ArrowUpRight
                      className="size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
      );

    case "report_artifact":
      return (
        <Link
          key={index}
          href={`/artifacts?id=${encodeURIComponent(block.artifactId)}`}
          className="jv-d2 jv-hover-lift flex min-h-14 items-center justify-between gap-3 rounded-(--jv-radius-card) px-4 py-3 text-jv-ink no-underline"
        >
          <div className="flex min-w-0 items-center gap-3">
            <FileText
              className="size-5 shrink-0 text-jv-accent"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{block.title}</p>
              <p className="text-xs text-jv-muted">Saved report artifact</p>
            </div>
          </div>
          <ArrowUpRight
            className="size-4 shrink-0 text-jv-muted"
            aria-hidden="true"
          />
        </Link>
      );

    case "approval_card":
      return (
        <div
          key={index}
          className="flex flex-wrap items-center justify-between gap-3 rounded-(--jv-radius-card) border border-(--jv-review-line) bg-jv-review-soft px-4 py-3 text-jv-ink"
        >
          <div className="flex items-center gap-2.5">
            <ShieldAlert
              className="size-4 shrink-0 text-jv-review"
              aria-hidden="true"
            />
            <span className="text-sm font-medium">
              Review required before executing change
            </span>
          </div>
          {resolver?.onOpenApproval ? (
            <button
              type="button"
              onClick={() => resolver.onOpenApproval?.(block.proposalId)}
              className="jv-pressable min-h-10 rounded-full bg-jv-accent px-4 text-xs font-medium text-jv-accent-ink"
            >
              Review change
            </button>
          ) : null}
        </div>
      );

    case "unknown_fallback":
      return (
        <div
          key={index}
          className="jv-d1 rounded-(--jv-radius-card) px-4 py-3 text-sm text-jv-muted"
        >
          <p className="font-medium text-jv-ink">{block.label}</p>
          <p className="mt-0.5 text-xs">
            Block type <code className="font-mono">{block.originalType}</code>{" "}
            is not supported in this client version.
          </p>
        </div>
      );

    default:
      // Verified data-ref blocks (task_list, table, metric_summary, timeline, chart, map, architecture_diagram, checklist)
      return (
        <section
          key={index}
          aria-label={block.title}
          className="jv-d2 rounded-(--jv-radius-card) p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-jv-ink">{block.title}</h3>
            <span className="rounded-full border border-(--jv-line) bg-jv-well px-2 py-0.5 font-mono text-[11px] text-jv-muted uppercase">
              {block.type.replace(/_/g, " ")}
              {"mode" in block ? ` · ${block.mode}` : ""}
            </span>
          </div>
          <p className="mt-2 text-xs text-jv-muted">
            Verified data reference:{" "}
            <code className="font-mono">{block.dataRef}</code>
          </p>
          {resolver?.onOpenRef ? (
            <button
              type="button"
              onClick={() => resolver.onOpenRef?.(block.dataRef, block.type)}
              className="mt-3 text-xs font-medium text-jv-accent hover:underline"
            >
              Open verified details
            </button>
          ) : null}
        </section>
      );
  }
}

export function AdaptiveBlockRenderer({
  blocks,
  resolver,
  className = "space-y-3",
}: {
  blocks: unknown;
  resolver?: AdaptiveBlockResolver;
  className?: string;
}) {
  const safeBlocks = parseAdaptiveBlocks(blocks);
  if (safeBlocks.length === 0) return null;
  return (
    <div className={className}>
      {safeBlocks.map((block, index) =>
        renderSingleBlock(block, index, resolver),
      )}
    </div>
  );
}
