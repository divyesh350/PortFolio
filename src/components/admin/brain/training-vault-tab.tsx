/**
 * @file training-vault-tab.tsx
 * @description Vault tab — Living Self-Training Vault with dossier stats, sanitized toggle,
 *              recompile trigger, preview modal, and dataset downloads.
 *              Refactored from TrainingVaultCard.
 *
 * @responsibilities
 * - Show artifact telemetry: version, tokens, SFT examples, DPO pairs, last compiled
 * - Sanitized Export toggle (strips ₹/INR/paise/LPA/salary/loan)
 * - Recompile Now button (POST /api/admin/brain/training)
 * - Preview modal (native <dialog>)
 * - Download links: Dossier .md, SFT .jsonl, DPO .jsonl
 *
 * @dependencies
 * - react: useState, useRef, useMemo
 * - lucide-react: Download, Eye, RefreshCw, ShieldCheck, Sparkles, X, Loader2
 * - src/components/ui/button, card, badge
 * - src/server/jarvis/rag/dossier-cache: sanitizeDossierForExternalExport (client-side preview)
 *
 * @usedBy
 * - src/components/admin/brain/brain-workspace.tsx
 *
 * @author Divyesh
 * @created 2026-12-14
 */

"use client";

import { useMemo, useRef, useState } from "react";
import {
  Download,
  Eye,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/cn";
import { useAssistantName } from "@/context/assistant-name-context";

export interface SerializedTrainingArtifact {
  id: string;
  version: number;
  dossierB2Key: string | null;
  sftB2Key: string | null;
  dpoB2Key: string | null;
  dossierTokenCount: number;
  sftExampleCount: number;
  dpoPairCount: number;
  dossierText: string;
  createdAt: string;
}

interface TrainingVaultTabProps {
  initialArtifact: SerializedTrainingArtifact | null;
  initialB2Configured?: boolean;
  onCompiled?: () => void;
}

function previewSanitize(raw: string): string {
  return raw
    .replace(
      /₹\s?[\d,]+(?:\.\d+)?\s*(?:lakhs?|lakh|crores?|cr|lpa|k|L|Cr)?/gi,
      "[REDACTED_INR]",
    )
    .replace(
      /\bINR\s*[\d,]+(?:\.\d+)?\s*(?:lakhs?|lakh|crores?|cr|lpa|k|L|Cr)?\b/gi,
      "[REDACTED_INR]",
    )
    .replace(
      /\bRs\.?\s*[\d,]+(?:\.\d+)?\s*(?:lakhs?|lakh|crores?|cr|lpa|k|L|Cr)?\b/gi,
      "[REDACTED_INR]",
    )
    .replace(/\b[\d,]+(?:\.\d+)?\s*paise\b/gi, "[REDACTED_PAISE]")
    .replace(/\b[\d,]+(?:\.\d+)?\s*LPA\b/gi, "[REDACTED_COMP]");
}

export function TrainingVaultTab({
  initialArtifact,
  initialB2Configured = false,
  onCompiled,
}: TrainingVaultTabProps) {
  const { assistantName } = useAssistantName();
  const [artifact, setArtifact] = useState<SerializedTrainingArtifact | null>(
    initialArtifact,
  );
  const [b2Configured, setB2Configured] = useState(initialB2Configured);
  const [sanitizedExport, setSanitizedExport] = useState(true);
  const [compiling, setCompiling] = useState(false);
  const [banner, setBanner] = useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);
  const previewDialogRef = useRef<HTMLDialogElement>(null);

  const previewText = useMemo(() => {
    if (!artifact?.dossierText) return "";
    return sanitizedExport
      ? previewSanitize(artifact.dossierText)
      : artifact.dossierText;
  }, [artifact, sanitizedExport]);

  const refreshLatest = async () => {
    const res = await fetch("/api/admin/brain/training");
    const json = await res.json();
    if (res.ok) {
      setArtifact(json.artifact ?? null);
      if (typeof json.b2Configured === "boolean") {
        setB2Configured(json.b2Configured);
      }
    }
  };

  const handleRecompileNow = async () => {
    setCompiling(true);
    setBanner(null);
    try {
      const res = await fetch("/api/admin/brain/training", { method: "POST" });
      const json = await res.json();
      if (!res.ok)
        throw new Error(json.error || "Self-Training compilation failed.");

      if (json.artifact) setArtifact(json.artifact);
      if (typeof json.b2Configured === "boolean")
        setB2Configured(json.b2Configured);

      if (json.engine === "inngest") {
        setBanner({
          type: "ok",
          text: "Dispatched durable compilation via Inngest (4 memoized steps). Refreshing metadata automatically…",
        });
        setTimeout(() => void refreshLatest(), 4500);
      } else {
        setBanner({
          type: "ok",
          text: `Compiled Living Self-Training Snapshot v${json.artifact?.version ?? "?"} inline (${json.failoverReason ?? "manual"}).`,
        });
      }
      onCompiled?.();
    } catch (err) {
      setBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Failed to trigger Living Self-Training Compiler.",
      });
    } finally {
      setCompiling(false);
    }
  };

  const downloadUrl = (kind: "dossier" | "sft" | "dpo"): string => {
    return `/api/admin/brain/training/download?artifact=${kind}${sanitizedExport ? "&sanitized=1" : ""}`;
  };

  return (
    <Card className="flex h-full flex-col space-y-4 border-line bg-cd-surface/60">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="size-4 text-ink" />
            <h2 className="font-display text-lg font-bold tracking-wide text-ink uppercase">
              Living Self-Training Vault
            </h2>
            <Badge className="border-line-strong border bg-ink/10 font-mono text-3xs">
              {artifact ? `Snapshot v${artifact.version}` : "Awaiting Compile"}
            </Badge>
            <Badge
              tone="default"
              className="border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
            >
              <ShieldCheck className="mr-1 size-3" />
              Privacy Redacted ✓
            </Badge>
            <Badge className="border border-line bg-bg font-mono text-3xs text-mute">
              {artifact?.dossierB2Key
                ? "B2 Snapshots + Redis Hot"
                : b2Configured
                  ? "B2 Armed"
                  : "Postgres Fallback"}
            </Badge>
          </div>
          <p className="text-xs text-ink-soft">
            Nightly (03:00 IST) &amp; Resume-Sync compilation of{" "}
            <span className="font-mono text-ink">jarvis-master-dossier.md</span>{" "}
            (cached in{" "}
            <span className="font-mono text-arc">jarvis:hot:dossier:v1</span>),
            ChatML SFT dataset, and DPO alignment pairs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={sanitizedExport}
            onClick={() => setSanitizedExport((v) => !v)}
            className={cn(
              "inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 font-mono text-2xs transition",
              sanitizedExport
                ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-300"
                : "border-line bg-bg text-mute hover:text-ink",
            )}
            title="Strips raw ₹, INR, paise, LPA, salary, and loan figures on-the-fly before preview or download"
          >
            <span>Sanitized Export</span>
            <span
              className={cn(
                "rounded-sm px-1.5 py-0.5 text-3xs uppercase",
                sanitizedExport
                  ? "bg-emerald-500/30 text-emerald-200"
                  : "bg-cd-surface-2 text-mute",
              )}
            >
              {sanitizedExport ? "ON" : "OFF"}
            </span>
          </button>

          <Button
            type="button"
            size="sm"
            onClick={handleRecompileNow}
            disabled={compiling}
            className="font-mono text-xs"
          >
            {compiling ? (
              <>
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                Compiling…
              </>
            ) : (
              <>
                <RefreshCw className="mr-1.5 size-3.5" />
                Recompile Now
              </>
            )}
          </Button>
        </div>
      </div>

      {banner && (
        <div
          role="status"
          className={cn(
            "rounded-lg border px-3 py-2 text-xs",
            banner.type === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : "border-red/40 bg-red/10 text-red",
          )}
        >
          {banner.text}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-lg border border-line bg-bg/70 p-3">
          <p className="font-mono text-3xs tracking-wider text-mute uppercase">
            Dossier Tokens
          </p>
          <p className="mt-1 font-display text-xl font-bold text-ink">
            {artifact ? artifact.dossierTokenCount.toLocaleString() : "—"}
          </p>
        </div>
        <div className="rounded-lg border border-line bg-bg/70 p-3">
          <p className="font-mono text-3xs tracking-wider text-mute uppercase">
            ChatML SFT Examples
          </p>
          <p className="mt-1 font-display text-xl font-bold text-ink">
            {artifact ? artifact.sftExampleCount.toLocaleString() : "—"}
          </p>
        </div>
        <div className="rounded-lg border border-line bg-bg/70 p-3">
          <p className="font-mono text-3xs tracking-wider text-mute uppercase">
            DPO Alignment Pairs
          </p>
          <p className="mt-1 font-display text-xl font-bold text-arc">
            {artifact ? artifact.dpoPairCount.toLocaleString() : "—"}
          </p>
        </div>
        <div className="rounded-lg border border-line bg-bg/70 p-3">
          <p className="font-mono text-3xs tracking-wider text-mute uppercase">
            Last Compiled
          </p>
          <p className="mt-1 font-mono text-xs text-ink">
            {artifact
              ? new Date(artifact.createdAt).toLocaleString()
              : "Never compiled"}
          </p>
        </div>
      </div>

      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <p className="font-mono text-2xs text-mute">
          {sanitizedExport
            ? "Sanitized mode strips ₹ / INR / paise / salary / loan figures for safe external LLM use."
            : "Raw redacted mode preserves rupee figures for private fine-tuning (API keys & tokens still scrubbed)."}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!artifact}
            onClick={() => previewDialogRef.current?.showModal()}
            className="font-mono text-2xs"
          >
            <Eye className="mr-1.5 size-3.5" />
            Preview Dossier
          </Button>
          <a
            href={artifact ? downloadUrl("dossier") : "#"}
            aria-disabled={!artifact}
            onClick={(e) => {
              if (!artifact) e.preventDefault();
            }}
            className={cn(
              "border-line-strong inline-flex items-center gap-1.5 rounded-sm border bg-ink/10 px-3 py-1.5 font-mono text-2xs text-ink transition hover:bg-white/10",
              !artifact && "pointer-events-none opacity-45",
            )}
          >
            <Download className="size-3.5" />
            Dossier .md
          </a>
          <a
            href={artifact ? downloadUrl("sft") : "#"}
            aria-disabled={!artifact}
            onClick={(e) => {
              if (!artifact) e.preventDefault();
            }}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-sm border border-arc/40 bg-arc/10 px-3 py-1.5 font-mono text-2xs text-arc transition hover:bg-arc/20",
              !artifact && "pointer-events-none opacity-45",
            )}
          >
            <Download className="size-3.5" />
            SFT .jsonl
          </a>
          <a
            href={artifact ? downloadUrl("dpo") : "#"}
            aria-disabled={!artifact}
            onClick={(e) => {
              if (!artifact) e.preventDefault();
            }}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-sm border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 font-mono text-2xs text-cyan-300 transition hover:bg-cyan-500/20",
              !artifact && "pointer-events-none opacity-45",
            )}
          >
            <Download className="size-3.5" />
            DPO .jsonl
          </a>
        </div>
      </div>

      {/* Native <dialog> Preview Modal */}
      <dialog
        ref={previewDialogRef}
        className="m-auto w-full max-w-3xl overscroll-contain rounded-xl border border-line bg-cd-surface p-5 text-ink backdrop:bg-black/80"
      >
        <div className="flex items-center justify-between border-b border-line pb-3">
          <div>
            <h3 className="font-display text-base font-bold tracking-wide text-ink uppercase">
              Compiled Master Dossier {artifact ? `v${artifact.version}` : ""}
            </h3>
            <p className="font-mono text-2xs text-mute">
              {sanitizedExport
                ? "Sanitized external export view (financial figures stripped)"
                : `Private ${assistantName} internal view (secrets scrubbed)`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => previewDialogRef.current?.close()}
            aria-label="Close dossier preview"
            className="rounded-sm border border-line bg-bg p-1.5 text-mute hover:text-ink"
          >
            <X className="size-4" />
          </button>
        </div>
        <pre className="mt-4 max-h-[65vh] overflow-y-auto rounded-lg border border-line bg-bg p-4 font-mono text-xs/relaxed whitespace-pre-wrap text-ink-soft">
          {previewText || "No compiled dossier content available yet."}
        </pre>
      </dialog>
    </Card>
  );
}
