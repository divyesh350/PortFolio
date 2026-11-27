/**
 * @file training-vault-card.tsx
 * @description Living Self-Training Vault dashboard card on /admin/brain (mounted above KnowledgeUploader).
 *              Displays active compiled dossier/dataset telemetry, Privacy Redacted badge, Sanitized
 *              Export switch (strips ₹/INR/paise/salary/loan figures), Recompile Now trigger,
 *              Dossier preview modal, and 1-click `.md` / `.jsonl` dataset downloads.
 *
 * @responsibilities
 * - Show active compiled `TrainingArtifact` version, token count, SFT examples, DPO pairs, and timestamp.
 * - Trigger manual recompilation via `POST /api/admin/brain/training` and refresh UI cleanly.
 * - Preview compiled dossier text inside an accessible native `<dialog>` modal.
 * - Toggle `sanitized=1` for external AI sharing and trigger `.md` / `.jsonl` downloads.
 *
 * @dependencies
 * - lucide-react: Download, Eye, RefreshCw, ShieldCheck, Sparkles, X
 * - src/components/ui/card: Card
 * - src/components/ui/button: Button
 * - src/server/jarvis/rag/dossier-cache: sanitizeDossierForExternalExport
 *
 * @usedBy
 * - src/components/admin/brain/brain-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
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
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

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

interface TrainingVaultCardProps {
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

export function TrainingVaultCard({
  initialArtifact,
  initialB2Configured = false,
  onCompiled,
}: TrainingVaultCardProps) {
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

  async function refreshLatest() {
    const res = await fetch("/api/admin/brain/training");
    const json = await res.json();
    if (res.ok) {
      setArtifact(json.artifact ?? null);
      if (typeof json.b2Configured === "boolean") {
        setB2Configured(json.b2Configured);
      }
    }
  }

  async function handleRecompileNow() {
    setCompiling(true);
    setBanner(null);
    try {
      const res = await fetch("/api/admin/brain/training", {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Self-Training compilation failed.");
      }
      if (json.artifact) {
        setArtifact(json.artifact);
      }
      if (typeof json.b2Configured === "boolean") {
        setB2Configured(json.b2Configured);
      }

      if (json.engine === "inngest") {
        setBanner({
          type: "ok",
          text: "Dispatched durable compilation via Inngest (4 memoized steps). Refreshing metadata automatically...",
        });
        setTimeout(() => {
          void refreshLatest();
        }, 4500);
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
  }

  function downloadUrl(kind: "dossier" | "sft" | "dpo"): string {
    return `/api/admin/brain/training/download?artifact=${kind}${
      sanitizedExport ? "&sanitized=1" : ""
    }`;
  }

  return (
    <Card className="p-5 border-line bg-bg-elev/60 space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 text-gold" />
            <h2 className="font-display text-lg font-bold uppercase tracking-wide text-ink">
              Living Self-Training Vault
            </h2>
            <span className="rounded-full border border-gold/45 bg-gold/15 px-2.5 py-0.5 font-mono text-[10px] uppercase text-gold">
              {artifact ? `Snapshot v${artifact.version}` : "Awaiting Compile"}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[10px] uppercase text-emerald-300">
              <ShieldCheck className="h-3 w-3" />
              Privacy Redacted ✓
            </span>
            <span className="rounded-full border border-line bg-bg px-2.5 py-0.5 font-mono text-[10px] uppercase text-mute">
              {artifact?.dossierB2Key
                ? "B2 Snapshots + Redis Hot"
                : b2Configured
                  ? "B2 Armed"
                  : "Postgres Fallback"}
            </span>
          </div>
          <p className="text-xs text-ink-soft">
            Nightly (03:00 IST) &amp; Resume-Sync compilation of{" "}
            <span className="font-mono text-gold">
              jarvis-master-dossier.md
            </span>{" "}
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
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 font-mono text-[11px] transition ${
              sanitizedExport
                ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-300"
                : "border-line bg-bg text-mute hover:text-ink"
            }`}
            title="Strips raw ₹, INR, paise, LPA, salary, and loan figures on-the-fly before preview or download"
          >
            <span>Sanitized Export</span>
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] uppercase ${
                sanitizedExport
                  ? "bg-emerald-500/30 text-emerald-200"
                  : "bg-bg-elev text-mute"
              }`}
            >
              {sanitizedExport ? "ON" : "OFF"}
            </span>
          </button>

          <Button
            type="button"
            size="sm"
            variant="default"
            onClick={handleRecompileNow}
            disabled={compiling}
            className="font-mono text-xs"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 mr-1.5 ${compiling ? "animate-spin" : ""}`}
            />
            {compiling ? "Compiling..." : "Recompile Now"}
          </Button>
        </div>
      </div>

      {banner && (
        <div
          role="status"
          className={`rounded-lg border px-3 py-2 text-xs ${
            banner.type === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : "border-red/40 bg-red/10 text-red"
          }`}
        >
          {banner.text}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-lg border border-line bg-bg/70 p-3">
          <p className="font-mono text-[10px] uppercase tracking-wider text-mute">
            Dossier Tokens
          </p>
          <p className="mt-1 font-display text-xl font-bold text-ink">
            {artifact ? artifact.dossierTokenCount.toLocaleString() : "—"}
          </p>
        </div>
        <div className="rounded-lg border border-line bg-bg/70 p-3">
          <p className="font-mono text-[10px] uppercase tracking-wider text-mute">
            ChatML SFT Examples
          </p>
          <p className="mt-1 font-display text-xl font-bold text-gold">
            {artifact ? artifact.sftExampleCount.toLocaleString() : "—"}
          </p>
        </div>
        <div className="rounded-lg border border-line bg-bg/70 p-3">
          <p className="font-mono text-[10px] uppercase tracking-wider text-mute">
            DPO Alignment Pairs
          </p>
          <p className="mt-1 font-display text-xl font-bold text-arc">
            {artifact ? artifact.dpoPairCount.toLocaleString() : "—"}
          </p>
        </div>
        <div className="rounded-lg border border-line bg-bg/70 p-3">
          <p className="font-mono text-[10px] uppercase tracking-wider text-mute">
            Last Compiled
          </p>
          <p className="mt-1 font-mono text-xs text-ink">
            {artifact
              ? new Date(artifact.createdAt).toLocaleString()
              : "Never compiled"}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <p className="font-mono text-[11px] text-mute">
          {sanitizedExport
            ? "Sanitized mode strips ₹ / INR / paise / salary / loan figures for safe external LLM use."
            : "Raw redacted mode preserves rupee figures for private fine-tuning (API keys & tokens still scrubbed)."}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!artifact}
            onClick={() => previewDialogRef.current?.showModal()}
            className="inline-flex items-center gap-1.5 rounded border border-line bg-bg px-3 py-1.5 font-mono text-[11px] text-ink transition hover:border-gold/50 disabled:opacity-45"
          >
            <Eye className="h-3.5 w-3.5 text-gold" />
            Preview Dossier
          </button>
          <a
            href={artifact ? downloadUrl("dossier") : "#"}
            aria-disabled={!artifact}
            onClick={(e) => {
              if (!artifact) e.preventDefault();
            }}
            className={`inline-flex items-center gap-1.5 rounded border border-gold/40 bg-gold/10 px-3 py-1.5 font-mono text-[11px] text-gold transition hover:bg-gold/20 ${
              !artifact ? "pointer-events-none opacity-45" : ""
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            Dossier .md
          </a>
          <a
            href={artifact ? downloadUrl("sft") : "#"}
            aria-disabled={!artifact}
            onClick={(e) => {
              if (!artifact) e.preventDefault();
            }}
            className={`inline-flex items-center gap-1.5 rounded border border-arc/40 bg-arc/10 px-3 py-1.5 font-mono text-[11px] text-arc transition hover:bg-arc/20 ${
              !artifact ? "pointer-events-none opacity-45" : ""
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            SFT .jsonl
          </a>
          <a
            href={artifact ? downloadUrl("dpo") : "#"}
            aria-disabled={!artifact}
            onClick={(e) => {
              if (!artifact) e.preventDefault();
            }}
            className={`inline-flex items-center gap-1.5 rounded border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 font-mono text-[11px] text-cyan-300 transition hover:bg-cyan-500/20 ${
              !artifact ? "pointer-events-none opacity-45" : ""
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            DPO .jsonl
          </a>
        </div>
      </div>

      {/* Native <dialog> Preview Modal */}
      <dialog
        ref={previewDialogRef}
        className="m-auto w-full max-w-3xl rounded-xl border border-line bg-bg-elev p-5 text-ink backdrop:bg-black/80 overscroll-contain"
      >
        <div className="flex items-center justify-between border-b border-line pb-3">
          <div>
            <h3 className="font-display text-base font-bold uppercase tracking-wide text-ink">
              Compiled Master Dossier {artifact ? `v${artifact.version}` : ""}
            </h3>
            <p className="font-mono text-[11px] text-mute">
              {sanitizedExport
                ? "Sanitized external export view (financial figures stripped)"
                : "Private JARVIS internal view (secrets scrubbed)"}
            </p>
          </div>
          <button
            type="button"
            onClick={() => previewDialogRef.current?.close()}
            aria-label="Close dossier preview"
            className="rounded border border-line bg-bg p-1.5 text-mute hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <pre className="mt-4 max-h-[65vh] overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-bg p-4 font-mono text-xs leading-relaxed text-ink-soft">
          {previewText || "No compiled dossier content available yet."}
        </pre>
      </dialog>
    </Card>
  );
}
