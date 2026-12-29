"use client";

/**
 * @file adaptive-block-renderer.tsx
 * @description Shared AF-20 allowlisted React component registry for Chat,
 *              Voice transcript, and Tasks detail. Never executes arbitrary
 *              model-generated HTML or JS; resolves verified refs safely.
 */

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  linkedArtifactId,
  parseAdaptiveData,
  parseArtifactData,
  type AdaptiveData,
} from "@/lib/jarvis/adaptive-data";
import { AdaptiveDataView } from "./adaptive-data-view";
import { ArrowUpRight, FileText, ShieldAlert } from "lucide-react";
import {
  parseAdaptiveBlocks,
  type SafeAdaptiveBlock,
} from "@/lib/jarvis/response-blocks";

export interface AdaptiveBlockResolver {
  onOpenApproval?: (proposalId: string) => void;
  data?: Readonly<Record<string, AdaptiveData>>;
  artifactId?: string | null;
  proposalIds?: readonly string[];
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
                    rel={
                      item.url.startsWith("/")
                        ? undefined
                        : "noopener noreferrer"
                    }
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
      if (resolver?.artifactId !== block.artifactId)
        return (
          <p key={index} className="text-sm text-cd-muted">
            Linked report is unavailable.
          </p>
        );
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
      if (!resolver?.proposalIds?.includes(block.proposalId))
        return (
          <p key={index} className="text-sm text-cd-muted">
            No matching pending approval in this response.
          </p>
        );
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
          ) : (
            <span className="text-xs text-cd-muted">
              Use the approval card below to review.
            </span>
          )}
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
      return (
        <ResolvedDataBlock key={index} block={block} resolver={resolver} />
      );
  }
}

type DataBlock = Extract<SafeAdaptiveBlock, { dataRef: string }>;

function ResolvedDataBlock({
  block,
  resolver,
}: {
  block: DataBlock;
  resolver?: AdaptiveBlockResolver;
}) {
  const local =
    resolver?.data && Object.hasOwn(resolver.data, block.dataRef)
      ? parseAdaptiveData(resolver.data[block.dataRef], block.type)
      : null;
  const artifactId = linkedArtifactId(block.dataRef, resolver?.artifactId);
  const query = useQuery({
    queryKey: ["jarvis", "adaptive-artifact", artifactId, block.type],
    enabled: Boolean(artifactId) && !local,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!artifactId) return null;
      const response = await fetch(
        `/api/jarvis/artifacts/${encodeURIComponent(artifactId)}`,
        { signal, cache: "no-store" },
      );
      if (!response.ok) throw new Error("Artifact unavailable");
      const artifact: unknown = await response.json();
      if (
        !artifact ||
        typeof artifact !== "object" ||
        !("id" in artifact) ||
        artifact.id !== artifactId ||
        !("contentText" in artifact)
      )
        return null;
      return parseArtifactData(artifact.contentText, block.type);
    },
  });
  const data = local ?? query.data;
  return (
    <section
      aria-label={block.title}
      className="jv-d2 space-y-3 rounded-2xl border border-cd-line bg-cd-surface p-4 text-cd-text"
    >
      <h3 className="text-sm font-semibold">
        {block.title}
        {"mode" in block ? ` · ${block.mode}` : ""}
      </h3>
      {data ? (
        <AdaptiveDataView
          data={data}
          kind={"kind" in block ? block.kind : undefined}
          unit={"unit" in block ? block.unit : undefined}
          attribution={"attribution" in block ? block.attribution : undefined}
        />
      ) : (
        <p role="status" className="text-sm text-cd-muted">
          {artifactId && query.isPending
            ? "Loading linked data…"
            : "Structured data unavailable. See the accompanying response or saved report."}
        </p>
      )}
    </section>
  );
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
