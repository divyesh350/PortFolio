/**
 * @file failures-inbox-tab.tsx
 * @description Failures tab — TurnFailure inbox across Web, Telegram, Voice with triage.
 *              Refactored from FailuresInbox.
 *
 * @responsibilities
 * - Fetch filtered TurnFailure items from /api/admin/failures
 * - Status filter chips (all, open, triaged, promoted, dismissed)
 * - Channel filter chips (all, web, telegram, voice)
 * - Failure cards with Triage/Promote/Dismiss actions
 * - Export MD/JSONL review bundles
 *
 * @dependencies
 * - react: useState, useEffect, useCallback
 * - lucide-react: AlertTriangle, Download, Mic, RefreshCw, AlertCircle
 * - src/components/ui/button, card
 * - src/lib/http/api-client: apiFetchJson, apiMutateJson
 *
 * @usedBy
 * - src/components/admin/brain/brain-workspace.tsx
 *
 * @author Divyesh
 * @created 2026-12-14
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Download,
  Mic,
  RefreshCw,
  AlertCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { apiFetchJson, apiMutateJson } from "@/lib/http/api-client";
import { cn } from "@/lib/cn";

interface UiTurnFailure {
  id: string;
  channel: string;
  userInput: string;
  assistantReply: string | null;
  routeClass: string | null;
  agentName: string | null;
  provider: string | null;
  model: string | null;
  errorKind: string;
  errorMessage: string | null;
  rating: number | null;
  correction: string | null;
  voiceTranscriptMeta: Record<string, unknown> | null;
  status: string;
  createdAt: string;
}

const STATUS_FILTERS = [
  "all",
  "open",
  "triaged",
  "promoted",
  "dismissed",
] as const;
const CHANNEL_FILTERS = ["all", "web", "telegram", "voice"] as const;

const STATUS_LABELS: Record<string, string> = {
  open: "Open",
  triaged: "Triaged",
  promoted: "Promoted",
  dismissed: "Dismissed",
};

const CHANNEL_ICONS: Record<string, React.ReactNode> = {
  web: <span className="font-mono text-2xs">WEB</span>,
  telegram: <span className="font-mono text-2xs">TG</span>,
  voice: <Mic className="size-3" />,
};

async function fetchFailures(
  statusFilter: string,
  channelFilter: string,
  signal?: AbortSignal,
): Promise<UiTurnFailure[]> {
  const qs = new URLSearchParams();
  if (statusFilter !== "all") qs.set("status", statusFilter);
  if (channelFilter !== "all") qs.set("channel", channelFilter);

  const data = await apiFetchJson<{ failures?: UiTurnFailure[] }>(
    `/api/admin/failures?${qs.toString()}`,
    { signal },
  );
  return data.failures ?? [];
}

export function FailuresInboxTab() {
  const [statusFilter, setStatusFilter] = useState<string>("open");
  const [channelFilter, setChannelFilter] = useState<string>("all");
  const [items, setItems] = useState<UiTurnFailure[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadFailures = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await fetchFailures(statusFilter, channelFilter);
      setItems(next);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load failures inbox.",
      );
    } finally {
      setLoading(false);
    }
  }, [statusFilter, channelFilter]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchFailures(statusFilter, channelFilter, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setItems(next);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof Error ? err.message : "Failed to load failures inbox.",
        );
        setLoading(false);
      });
    return () => controller.abort();
  }, [statusFilter, channelFilter]);

  const handleUpdateStatus = async (
    id: string,
    status: "triaged" | "promoted" | "dismissed" | "open",
  ) => {
    setBusyId(id);
    try {
      await apiMutateJson("/api/admin/failures", { id, status }, "PATCH");
      await loadFailures();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update status.");
    } finally {
      setBusyId(null);
    }
  };

  const exportUrl = (format: "markdown" | "jsonl") => {
    const qs = new URLSearchParams({ format });
    if (statusFilter !== "all") qs.set("status", statusFilter);
    if (channelFilter !== "all") qs.set("channel", channelFilter);
    return `/api/admin/failures/export?${qs.toString()}`;
  };

  const formatDate = (iso: string) => {
    return new Date(iso).toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  return (
    <Card className="flex h-full flex-col space-y-4 border-line bg-surface">
      <div className="flex flex-col gap-3 border-b border-line pb-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-mono text-3xs tracking-widest text-mute uppercase">
            CONTINUAL SELF-IMPROVEMENT
          </p>
          <h2 className="flex items-center gap-2 font-display text-lg font-bold tracking-tight text-ink uppercase">
            <AlertTriangle className="size-4 text-ink" aria-hidden="true" />
            Failures Inbox
          </h2>
          <p className="text-xs text-mute">
            Captured errors, negative ratings, and voice transcript mismatches
            across Web, Telegram, and Voice.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href={exportUrl("markdown")}
            className="hover:border-line-strong inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-cd-surface-2 px-2.5 font-mono text-2xs text-ink"
          >
            <Download className="size-3.5" aria-hidden="true" />
            Export MD
          </a>
          <a
            href={exportUrl("jsonl")}
            className="hover:border-line-strong inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-cd-surface-2 px-2.5 font-mono text-2xs text-ink"
          >
            <Download className="size-3.5" aria-hidden="true" />
            Export JSONL
          </a>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadFailures()}
            disabled={loading}
            className="h-8 gap-1.5 font-mono text-2xs"
          >
            <RefreshCw
              className={cn("size-3", loading && "animate-spin")}
              aria-hidden="true"
            />
            Refresh
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
        <div
          className="flex flex-wrap items-center gap-1"
          role="group"
          aria-label="Status filter"
        >
          {STATUS_FILTERS.map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => {
                if (st === statusFilter) return;
                setLoading(true);
                setStatusFilter(st);
              }}
              className={cn(
                "rounded-sm px-2.5 py-1 font-mono text-2xs tracking-wider uppercase transition-colors",
                statusFilter === st
                  ? "bg-cd-btn-bg font-semibold text-cd-btn-ink"
                  : "border border-line bg-bg text-mute hover:text-ink",
              )}
            >
              {STATUS_LABELS[st] ?? st}
            </button>
          ))}
        </div>

        <div
          className="flex flex-wrap items-center gap-1"
          role="group"
          aria-label="Channel filter"
        >
          {CHANNEL_FILTERS.map((ch) => (
            <button
              key={ch}
              type="button"
              onClick={() => {
                if (ch === channelFilter) return;
                setLoading(true);
                setChannelFilter(ch);
              }}
              className={cn(
                "flex items-center gap-1 rounded-sm px-2.5 py-1 font-mono text-2xs tracking-wider uppercase transition-colors",
                channelFilter === ch
                  ? "bg-cd-btn-bg font-semibold text-cd-btn-ink"
                  : "border border-line bg-bg text-mute hover:text-ink",
              )}
            >
              {CHANNEL_ICONS[ch] ?? (
                <span className="font-mono text-2xs">{ch.toUpperCase()}</span>
              )}
            </button>
          ))}
        </div>
      </div>

      {error && <p className="text-crimson font-mono text-xs">{error}</p>}

      {items.length === 0 ? (
        <div className="flex flex-1 items-center justify-center rounded-lg border border-line bg-bg/60 font-mono text-xs text-mute">
          {loading
            ? "Loading failures inbox…"
            : "No failures matching this filter."}
        </div>
      ) : (
        <div className="flex-1 space-y-3 overflow-y-auto pr-2">
          {items.map((item) => {
            const busy = busyId === item.id;
            const statusLabel = STATUS_LABELS[item.status] ?? item.status;

            return (
              <div
                key={item.id}
                className="space-y-2 rounded-lg border border-line bg-bg/60 p-3.5 font-mono text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="muted" className="px-1.5 py-0.5 text-3xs">
                      {CHANNEL_ICONS[item.channel] ??
                        item.channel.toUpperCase()}
                    </Badge>
                    <Badge tone="bad" className="px-1.5 py-0.5 text-3xs">
                      {item.errorKind}
                    </Badge>
                    <span className="text-2xs text-mute">
                      {item.agentName ?? "—"} · {item.provider ?? "—"} /{" "}
                      {item.model ?? "—"}
                    </span>
                  </div>
                  <span className="text-3xs text-mute">
                    {formatDate(item.createdAt)}
                  </span>
                </div>

                <div className="space-y-1 text-2xs">
                  <p className="text-ink">
                    <span className="text-mute">Input: </span>
                    {item.userInput}
                  </p>
                  {item.assistantReply && (
                    <p className="line-clamp-2 text-mute">
                      <span>Reply: </span>
                      {item.assistantReply}
                    </p>
                  )}
                  {item.errorMessage && (
                    <p className="text-crimson flex items-center gap-1">
                      <AlertCircle className="size-3" />
                      {item.errorMessage}
                    </p>
                  )}
                  {item.correction && (
                    <p className="text-ink">
                      <span className="text-mute">Correction: </span>
                      {item.correction}
                    </p>
                  )}
                  {item.voiceTranscriptMeta && (
                    <p className="flex items-center gap-1 text-3xs text-mute">
                      <Mic className="size-3" aria-hidden="true" />
                      STT:{" "}
                      {JSON.stringify(item.voiceTranscriptMeta).slice(0, 140)}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-line pt-1">
                  <Badge
                    tone={item.status === "open" ? "default" : "muted"}
                    className="px-2 py-0.5 text-2xs"
                  >
                    {statusLabel}
                  </Badge>
                  {item.status !== "triaged" && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void handleUpdateStatus(item.id, "triaged")
                      }
                      className="h-6 px-2 text-3xs"
                    >
                      Triage
                    </Button>
                  )}
                  {item.status !== "promoted" && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void handleUpdateStatus(item.id, "promoted")
                      }
                      className="h-6 px-2 text-3xs"
                    >
                      Promote
                    </Button>
                  )}
                  {item.status !== "dismissed" && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void handleUpdateStatus(item.id, "dismissed")
                      }
                      className="h-6 px-2 text-3xs"
                    >
                      Dismiss
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
