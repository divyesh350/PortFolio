/**
 * @file turn-action-cards.tsx
 * @description Interactive monochrome cards rendered inside Chat & Today replies for:
 *              - Approval-gated CRUD (`Approve` / `Reject` / `Approve All`)
 *              - Browser Provider Selector (`Docker Chromium`, `Browserless`, `Anchor`, `Kernel`)
 *              - Self-creating Skill proposals ("Should I create a skill for you?")
 *              - Linked Obsidian Notes & Project Hub badges
 *
 * @author Divyesh
 * @created 2026-12-15
 */

"use client";
import { ApprovalEditor } from "@/components/jarvis/approvals/approval-editor";
import { ProposalPreview } from "@/components/jarvis/proposal-preview";
import {
  batchDecideProposals,
  decideProposalRequest,
} from "@/lib/proposal-decide";

import { useState } from "react";
import Link from "next/link";
import {
  Briefcase,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  Globe,
  Loader2,
  Music,
  RotateCcw,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import { cn } from "@/lib/cn";
import type {
  BrowserChoiceDto,
  BrowserLaunchedDto,
  JobApplicationDto,
  MediaActionDto,
  SavedNoteDto,
  SkillSuggestionDto,
  TurnProposalDto,
} from "@/components/jarvis/types";

export interface TurnTaskStepDto {
  id: string;
  label: string;
  status: string;
  timestamp?: string | null;
}

export interface TurnTaskSourceDto {
  label: string;
  href: string;
}

export interface TurnTaskRowDto {
  id: string;
  title: string;
  status: string;
  completedSteps: number;
  totalSteps: number;
  activeFilter?: string | null;
  sources?: TurnTaskSourceDto[];
  steps?: TurnTaskStepDto[];
  canResume?: boolean;
  canRetry?: boolean;
  canCheckProvider?: boolean;
}

interface TurnActionCardsProps {
  proposals?: TurnProposalDto[];
  resolvedStatuses?: Record<string, string>;
  taskRow?: TurnTaskRowDto | null;
  browserChoice?: BrowserChoiceDto | null;
  browserLaunched?: BrowserLaunchedDto | null;
  notesSaved?: SavedNoteDto[];
  skillSuggestion?: SkillSuggestionDto | null;
  jobListings?: JobApplicationDto[];
  mediaAction?: MediaActionDto | null;
  onPrompt?: (prompt: string) => void;
  onStateUpdated?: () => void;
  onStopTask?: (taskId: string) => void;
  onRecoverTask?: (
    taskId: string,
    action: "resume" | "retry" | "check_provider",
  ) => void;
}

const EXTERNAL_APPROVAL_KINDS = new Set([
  "browser_apply_submit",
  "gmail_send",
  "workspace_write",
  "email_send",
  "outreach_batch",
  "calendar_delete",
]);

const EXTERNAL_APPROVAL_OPS = new Set(["delete", "send"]);

function requiresIndividualReview(p: TurnProposalDto): boolean {
  const kind = p.kind?.toLowerCase() ?? "";
  const op = p.operation?.toLowerCase() ?? "";
  return EXTERNAL_APPROVAL_KINDS.has(kind) || EXTERNAL_APPROVAL_OPS.has(op);
}

function getProposalStamp(status: string): {
  label: string;
  className: string;
  isUnknown: boolean;
} {
  const key = status.toLowerCase();
  if (key === "unknown" || key === "outcome_unknown") {
    return {
      label: "[UNKNOWN — CHECK PROVIDER]",
      className: "cd-stamp-unknown rounded-sm px-1.5 py-0.5 text-cd-text",
      isUnknown: true,
    };
  }
  if (
    key === "stale" ||
    key === "invalidated" ||
    key === "expired" ||
    key === "unverified"
  ) {
    return {
      label: `[${key.toUpperCase()}]`,
      className: "cd-stamp-stale rounded-sm px-1.5 py-0.5 text-cd-muted",
      isUnknown: false,
    };
  }
  if (key === "rejected" || key === "failed" || key === "error") {
    return {
      label: `[${key.toUpperCase()}]`,
      className: "rounded-sm border border-cd-bad/40 px-1.5 py-0.5 text-cd-bad",
      isUnknown: false,
    };
  }
  if (
    key === "approved" ||
    key === "completed" ||
    key === "executed" ||
    key === "accepted" ||
    key === "succeeded"
  ) {
    return {
      label: `[${key.toUpperCase()}]`,
      className: "text-cd-ok",
      isUnknown: false,
    };
  }
  return {
    label: `[${key.toUpperCase()}]`,
    className: "text-cd-muted",
    isUnknown: false,
  };
}

function CompactTaskRow({
  task,
  onStop,
  onRecover,
}: {
  task: TurnTaskRowDto;
  onStop?: (taskId: string) => void;
  onRecover?: (
    taskId: string,
    action: "resume" | "retry" | "check_provider",
  ) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const statusKey = task.status.toLowerCase();
  const isActive = statusKey === "running" || statusKey === "queued";
  const isUnknown = statusKey === "unknown" || statusKey === "outcome_unknown";
  const isStale = statusKey === "stale" || statusKey === "paused";
  const isFailed = statusKey === "failed" || statusKey === "error";
  const safeTotal = Math.max(1, task.totalSteps);
  const pct = Math.max(
    0,
    Math.min(100, Math.round((task.completedSteps / safeTotal) * 100)),
  );
  const sources = task.sources ?? [];
  const steps = task.steps ?? [];
  const hasRecovery = Boolean(
    onRecover && (task.canResume || task.canRetry || task.canCheckProvider),
  );
  const hasDetails = sources.length > 0 || steps.length > 0 || hasRecovery;

  return (
    <div
      className={cn(
        "rounded-xl px-3 py-2 text-xs",
        isUnknown
          ? "cd-stamp-unknown"
          : isStale
            ? "cd-stamp-stale"
            : "border border-cd-line bg-cd-surface-2",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {isActive ? (
            <Loader2
              className="size-3.5 shrink-0 text-cd-text motion-safe:animate-spin"
              aria-hidden="true"
            />
          ) : isFailed ? (
            <X className="size-3.5 shrink-0 text-cd-bad" aria-hidden="true" />
          ) : (
            <span
              aria-hidden="true"
              className={cn(
                "size-2 shrink-0 rounded-full",
                statusKey === "completed" || statusKey === "ready"
                  ? "bg-cd-ok"
                  : "bg-cd-text",
              )}
            />
          )}
          <span className="min-w-0 truncate font-medium text-cd-text">
            {task.title}
          </span>
          <span className="shrink-0 font-mono text-3xs text-cd-muted tabular-nums">
            {task.completedSteps}/{task.totalSteps}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isActive && onStop ? (
            <button
              type="button"
              onClick={() => onStop(task.id)}
              aria-label={`Stop ${task.title}`}
              className="inline-flex min-h-7 items-center gap-1 rounded-md border border-cd-line-strong bg-cd-bg px-2 font-mono text-3xs text-cd-text uppercase hover:border-cd-text max-sm:min-h-9"
            >
              <Square className="size-2.5 fill-current" aria-hidden="true" />
              <span className="max-sm:hidden">Stop</span>
            </button>
          ) : null}
          {hasDetails ? (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((prev) => !prev)}
              className="inline-flex min-h-7 items-center gap-1 rounded-md border border-cd-line px-2 font-mono text-3xs text-cd-muted uppercase hover:border-cd-text hover:text-cd-text max-sm:min-h-9"
            >
              <span className="max-sm:hidden">Details</span>
              {expanded ? (
                <ChevronUp className="size-3" aria-hidden="true" />
              ) : (
                <ChevronDown className="size-3" aria-hidden="true" />
              )}
            </button>
          ) : null}
        </div>
      </div>

      <div
        role="progressbar"
        aria-label={`${task.title} progress`}
        aria-valuenow={task.completedSteps}
        aria-valuemin={0}
        aria-valuemax={task.totalSteps}
        className="mt-1.5 h-0.5 w-full overflow-hidden rounded-full bg-cd-line"
      >
        <div
          style={{ width: `${pct}%` }}
          className="h-full bg-cd-text transition-[width] duration-300 ease-out"
        />
      </div>

      {task.activeFilter || isUnknown || isStale ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-3xs">
          {task.activeFilter ? (
            <span className="rounded-sm border border-cd-line px-1.5 py-0.5 text-cd-muted">
              Filter: {task.activeFilter}
            </span>
          ) : null}
          {isUnknown ? (
            <span className="text-cd-text">[UNKNOWN — CHECK PROVIDER]</span>
          ) : isStale ? (
            <span className="text-cd-muted">[{statusKey.toUpperCase()}]</span>
          ) : null}
        </div>
      ) : null}

      {expanded && hasDetails ? (
        <div className="mt-2 space-y-2 border-t border-cd-line pt-2 font-mono text-3xs">
          {steps.length > 0 ? (
            <div className="space-y-1">
              <div className="tracking-label text-cd-faint uppercase">
                Steps
              </div>
              <ul className="space-y-0.5 text-cd-muted">
                {steps.map((step) => (
                  <li
                    key={step.id}
                    className="flex flex-wrap items-center justify-between gap-2"
                  >
                    <span className="min-w-0 truncate text-cd-text">
                      [{step.status.toUpperCase()}] {step.label}
                    </span>
                    {step.timestamp ? (
                      <span className="shrink-0 text-cd-faint tabular-nums">
                        {step.timestamp}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {sources.length > 0 ? (
            <div className="space-y-1">
              <div className="tracking-label text-cd-faint uppercase">
                Sources
              </div>
              <div className="flex flex-wrap gap-1.5">
                {sources.map((src, idx) => (
                  <a
                    key={`${src.href}-${idx}`}
                    href={src.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-sm border border-cd-line px-1.5 py-0.5 text-cd-text no-underline hover:border-cd-text"
                  >
                    <span>{src.label}</span>
                    <ExternalLink className="size-2.5" aria-hidden="true" />
                  </a>
                ))}
              </div>
            </div>
          ) : null}

          {hasRecovery && onRecover ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {task.canResume ? (
                <button
                  type="button"
                  onClick={() => onRecover(task.id, "resume")}
                  className="inline-flex min-h-7 items-center gap-1 rounded-sm bg-cd-btn-bg px-2 py-0.5 text-cd-btn-ink uppercase"
                >
                  <RotateCcw className="size-2.5" aria-hidden="true" />
                  <span>Resume checkpoint</span>
                </button>
              ) : null}
              {task.canRetry && !isUnknown ? (
                <button
                  type="button"
                  onClick={() => onRecover(task.id, "retry")}
                  className="inline-flex min-h-7 items-center gap-1 rounded-sm border border-cd-line-strong px-2 py-0.5 text-cd-text uppercase hover:border-cd-text"
                >
                  Retry failed step
                </button>
              ) : null}
              {task.canCheckProvider ? (
                <button
                  type="button"
                  onClick={() => onRecover(task.id, "check_provider")}
                  className="inline-flex min-h-7 items-center gap-1 rounded-sm border border-cd-line-strong px-2 py-0.5 text-cd-text uppercase hover:border-cd-text"
                >
                  Check provider
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function parseAlreadyResolvedStatus(detail: string): string | null {
  const m =
    /already\s+(approved|rejected|expired|invalidated|queued|executing|unknown|failed)/i.exec(
      detail,
    );
  return m?.[1]?.toLowerCase() ?? null;
}

export function TurnActionCards({
  proposals = [],
  resolvedStatuses,
  taskRow,
  browserChoice,
  browserLaunched,
  notesSaved = [],
  skillSuggestion,
  jobListings = [],
  mediaAction,
  onPrompt,
  onStateUpdated,
  onStopTask,
  onRecoverTask,
}: TurnActionCardsProps) {
  const [resolvedIds, setResolvedIds] = useState<Record<string, string>>({});
  const [launchedInfo, setLaunchedInfo] = useState<BrowserLaunchedDto | null>(
    browserLaunched ?? null,
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const decideOne = async (
    proposalId: string,
    action: "approve" | "reject",
  ) => {
    setBusyId(proposalId);
    setErrorMsg(null);
    try {
      const res = await decideProposalRequest(proposalId, action);
      if (res.ok) {
        const data = (await res.json()) as {
          status?: string;
          success?: boolean;
          execution?: { ok?: boolean; error?: string };
        };
        if (!data.status)
          throw new Error("The server did not confirm a proposal status.");
        const status = data.status;
        setResolvedIds((prev) => ({
          ...prev,
          [proposalId]: status,
        }));
        if (data.success === false || data.execution?.ok === false)
          setErrorMsg(
            typeof data.execution?.error === "string"
              ? data.execution.error
              : "The approval was not confirmed. Check Activity before retrying.",
          );
        onStateUpdated?.();
        return;
      }
      const errBody = (await res.json().catch(() => ({}))) as {
        detail?: string;
        error?: string;
        message?: string;
      };
      const detail = errBody.detail || errBody.error || errBody.message || "";
      const already = [400, 409].includes(res.status)
        ? parseAlreadyResolvedStatus(detail)
        : null;
      if (already) {
        setResolvedIds((prev) => ({ ...prev, [proposalId]: already }));
        onStateUpdated?.();
      } else {
        setErrorMsg(detail || `Failed to ${action} proposal (${res.status})`);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : `Failed to ${action} proposal`,
      );
    } finally {
      setBusyId(null);
    }
  };

  const approveAll = async () => {
    const pendingIds = proposals
      .filter(
        (p) =>
          !(resolvedIds[p.proposalId] || resolvedStatuses?.[p.proposalId]) &&
          p.status === "pending",
      )
      .map((p) => p.proposalId);
    if (pendingIds.length === 0) return;
    setBusyId("batch");
    setErrorMsg(null);
    try {
      const res = await batchDecideProposals(pendingIds, "approve");
      if (res.ok) {
        const next: Record<string, string> = {};
        const data = await res.json();
        for (const item of data.results ?? [])
          next[item.proposalId] = item.status;
        setResolvedIds((prev) => ({ ...prev, ...next }));
        onStateUpdated?.();
      } else {
        const errBody = (await res.json().catch(() => ({}))) as {
          detail?: string;
          error?: string;
        };
        setErrorMsg(
          errBody.detail ||
            errBody.error ||
            `Approve all failed (${res.status})`,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Approve all failed");
    } finally {
      setBusyId(null);
    }
  };

  const launchBrowserProvider = async (providerId: string) => {
    if (!browserChoice) return;
    setBusyId(`browser:${providerId}`);
    try {
      const res = await fetch("/api/browser/launch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: browserChoice.url,
          provider: providerId,
          mode: browserChoice.sessionKind,
          sessionKind: browserChoice.sessionKind,
          goalPrompt: browserChoice.goalPrompt || "",
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as BrowserLaunchedDto;
        setLaunchedInfo(data);
        onStateUpdated?.();
      }
    } finally {
      setBusyId(null);
    }
  };

  const hasContent =
    proposals.length > 0 ||
    Boolean(taskRow) ||
    Boolean(browserChoice) ||
    Boolean(launchedInfo) ||
    jobListings.length > 0 ||
    Boolean(mediaAction?.track?.title) ||
    notesSaved.length > 0 ||
    Boolean(skillSuggestion);

  const hasExternalApproval = proposals.some(requiresIndividualReview);

  if (!hasContent) return null;

  return (
    <div className="mt-2 space-y-2">
      {/* Compact Background Task Progress Row */}
      {taskRow ? (
        <CompactTaskRow
          task={taskRow}
          onStop={onStopTask}
          onRecover={onRecoverTask}
        />
      ) : null}

      {/* Approval-gated CRUD Proposals (Monochrome Stamp Grammar) */}
      {proposals.length > 0 ? (
        <div className="cd-stamp-approval rounded-xl p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-3xs tracking-label text-cd-text uppercase">
              [APPROVAL] Required ({proposals.length})
            </span>
            {proposals.length > 1 && !hasExternalApproval ? (
              <button
                type="button"
                disabled={busyId === "batch"}
                onClick={() => void approveAll()}
                className="rounded-md bg-cd-btn-bg px-2.5 py-1 font-mono text-3xs font-semibold text-cd-btn-ink uppercase hover:bg-cd-btn-bg-hover disabled:opacity-50"
              >
                Approve All
              </button>
            ) : proposals.length > 1 ? (
              <span className="font-mono text-3xs text-cd-muted uppercase">
                Review each individually
              </span>
            ) : null}
          </div>
          <div className="space-y-1.5">
            {proposals.map((p) => {
              const finalState =
                resolvedIds[p.proposalId] ||
                resolvedStatuses?.[p.proposalId] ||
                p.status;
              const isPending = finalState === "pending";
              const stamp = getProposalStamp(finalState);
              return (
                <div
                  key={p.proposalId}
                  className={cn(
                    "flex flex-wrap items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs",
                    stamp.isUnknown
                      ? "cd-stamp-unknown"
                      : "border border-cd-line bg-cd-surface/80",
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-3xs text-cd-muted uppercase">
                      <span className="rounded-sm border border-cd-line px-1 py-0.5 text-cd-text">
                        {p.operation || p.kind}
                      </span>
                      {p.entity ? <span>{p.entity}</span> : null}
                    </div>
                    <div className="mt-0.5 font-medium wrap-anywhere text-cd-text">
                      {p.summary}
                    </div>
                    <ProposalPreview
                      payload={{
                        ...(p.payload || {}),
                        entity: p.entity || p.payload?.entity,
                        operation: p.operation || p.payload?.operation,
                        after: p.after || p.payload?.after,
                        before: p.before || p.payload?.before,
                      }}
                    />
                    {isPending ? (
                      <ApprovalEditor
                        proposalId={p.proposalId}
                        payload={{
                          ...(p.payload || {}),
                          entity: p.entity || p.payload?.entity,
                          operation: p.operation || p.payload?.operation,
                          after: p.after || p.payload?.after,
                          before: p.before || p.payload?.before,
                        }}
                        onResolved={(status) => {
                          setResolvedIds((prev) => ({
                            ...prev,
                            [p.proposalId]: status,
                          }));
                          onStateUpdated?.();
                        }}
                      />
                    ) : null}
                  </div>
                  {isPending ? (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyId === p.proposalId}
                        onClick={() => void decideOne(p.proposalId, "approve")}
                        className="inline-flex min-h-7 items-center gap-1 rounded-md bg-cd-btn-bg px-2.5 py-1 font-mono text-3xs font-semibold text-cd-btn-ink uppercase hover:bg-cd-btn-bg-hover disabled:opacity-50 max-sm:min-h-10"
                      >
                        <Check className="size-3" aria-hidden="true" />
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={busyId === p.proposalId}
                        onClick={() => void decideOne(p.proposalId, "reject")}
                        className="inline-flex min-h-7 items-center gap-1 rounded-md border border-cd-line px-2 py-1 font-mono text-3xs text-cd-muted uppercase hover:border-cd-bad hover:text-cd-bad max-sm:min-h-10"
                      >
                        <X className="size-3" aria-hidden="true" />
                        Reject
                      </button>
                    </div>
                  ) : (
                    <span
                      className={cn(
                        "shrink-0 font-mono text-3xs uppercase",
                        stamp.className,
                      )}
                    >
                      {stamp.label}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {errorMsg ? (
            <p role="alert" className="mt-2 font-mono text-3xs text-cd-bad">
              {errorMsg}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* Browser Sub-Agent Provider Choice */}
      {browserChoice && !launchedInfo ? (
        <div className="rounded-xl border border-cd-line-strong bg-cd-bg/85 p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-mono text-3xs tracking-label text-cd-text uppercase">
              <Globe className="size-3.5" aria-hidden="true" />
              <span>Choose Browser Runtime · {browserChoice.site}</span>
            </div>
            {browserChoice.hasSavedCookies ? (
              <span className="rounded-full border border-cd-ok/40 bg-cd-ok/10 px-2 py-0.5 font-mono text-3xs text-cd-ok uppercase">
                Saved Login Cookies Ready
              </span>
            ) : null}
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {browserChoice.options.map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={!opt.configured || busyId !== null}
                onClick={() => void launchBrowserProvider(opt.id)}
                className="flex flex-col items-start rounded-lg border border-cd-line bg-cd-surface/80 p-2.5 text-left transition-colors hover:border-cd-text disabled:cursor-not-allowed disabled:opacity-50"
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-cd-text">
                    {opt.name}
                  </span>
                  {opt.recommended ? (
                    <span className="rounded-sm bg-cd-btn-bg px-1.5 py-0.5 font-mono text-3xs font-semibold text-cd-btn-ink uppercase">
                      Recommended
                    </span>
                  ) : null}
                </div>
                <span className="mt-0.5 font-mono text-3xs text-cd-muted">
                  {opt.cost} · {opt.bestFor}
                </span>
                {opt.missingKey ? (
                  <span className="mt-1 font-mono text-3xs text-cd-bad">
                    Add {opt.missingKey} in Settings
                  </span>
                ) : null}
              </button>
            ))}
          </div>
          {errorMsg ? (
            <p className="mt-2 font-mono text-3xs text-cd-bad">{errorMsg}</p>
          ) : null}
        </div>
      ) : null}

      {/* Active Launched Browser Session */}
      {launchedInfo ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cd-ok/40 bg-cd-ok/10 px-3 py-2 text-xs">
          <div>
            <span className="font-mono text-3xs text-cd-ok uppercase">
              Browser Session Queued ({launchedInfo.provider})
            </span>
            <div className="text-cd-text">
              {launchedInfo.site} ·{" "}
              {launchedInfo.hasSavedCookies
                ? "Vault cookies injected"
                : "Ready for Take Over login & cookie capture"}
            </div>
          </div>
          <Link
            href={`/browser?session=${encodeURIComponent(launchedInfo.sessionId)}`}
            className="inline-flex items-center gap-1 rounded-lg bg-cd-btn-bg px-3 py-1.5 font-mono text-3xs font-semibold text-cd-btn-ink uppercase no-underline"
          >
            <span>Open Live Dock</span>
            <ExternalLink className="size-3" aria-hidden="true" />
          </Link>
        </div>
      ) : null}

      {/* Explainable Job Search & Application Cards */}
      {jobListings.length > 0 ? (
        <div className="space-y-2 rounded-xl border border-cd-line-strong bg-cd-surface/90 p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
              <Briefcase className="size-3.5" aria-hidden="true" />
              <span>Matched Opportunities ({jobListings.length})</span>
            </div>
            <Link
              href="/browser#jobs"
              className="font-mono text-3xs text-cd-text underline-offset-2 hover:underline"
            >
              Open Job Tracker
            </Link>
          </div>
          <div className="space-y-2">
            {jobListings.map((job) => {
              const targetUrl =
                job.jobUrl || job.canonicalUrl || job.applicationUrl || "#";
              const gaps = job.missingSkills ?? [];
              return (
                <div
                  key={job.id || targetUrl}
                  className="rounded-lg border border-cd-line bg-cd-bg/70 p-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-cd-text">
                        {job.role} · {job.company}
                      </div>
                      <div className="font-mono text-3xs text-cd-muted">
                        {job.location || "Remote / Flexible"} · {job.source}
                      </div>
                    </div>
                    <span className="shrink-0 rounded-full border border-cd-text bg-cd-btn-bg px-2 py-0.5 font-mono text-3xs font-semibold text-cd-btn-ink">
                      {job.matchScore}% match
                    </span>
                  </div>
                  {job.matchReasons?.length > 0 ? (
                    <p className="mt-1.5 text-2xs text-cd-muted">
                      Why it matches: {job.matchReasons.slice(0, 3).join(" · ")}
                    </p>
                  ) : null}
                  {gaps.length > 0 ? (
                    <p className="mt-0.5 font-mono text-3xs text-cd-faint">
                      Profile gaps: {gaps.slice(0, 3).join(", ")}
                    </p>
                  ) : null}
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <a
                      href={targetUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-md border border-cd-line px-2 py-1 font-mono text-3xs text-cd-text no-underline hover:border-cd-text"
                    >
                      <span>View Posting</span>
                      <ExternalLink className="size-2.5" aria-hidden="true" />
                    </a>
                    {onPrompt ? (
                      <button
                        type="button"
                        onClick={() =>
                          onPrompt(`Apply for this job ${targetUrl}`)
                        }
                        className="inline-flex items-center gap-1 rounded-md bg-cd-btn-bg px-2.5 py-1 font-mono text-3xs font-semibold text-cd-btn-ink uppercase"
                      >
                        Prepare Draft
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Shared Media Player Action Summary */}
      {mediaAction?.track?.title ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cd-line bg-cd-surface/85 px-3 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <Music
              className="size-3.5 shrink-0 text-cd-ok"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="truncate font-medium text-cd-text">
                {mediaAction.track.title}
              </div>
              <div className="font-mono text-3xs text-cd-muted uppercase">
                Media · {mediaAction.action}
              </div>
            </div>
          </div>
          <a
            href={mediaAction.track.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-md border border-cd-line px-2 py-1 font-mono text-3xs text-cd-text no-underline hover:border-cd-text"
          >
            <span>YouTube</span>
            <ExternalLink className="size-2.5" aria-hidden="true" />
          </a>
        </div>
      ) : null}

      {/* Saved Obsidian Notes & Project Links */}
      {notesSaved.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {notesSaved.map((n, idx) => (
            <Link
              key={`${n.relativePath}-${idx}`}
              href={`/obsidian?note=${encodeURIComponent(n.relativePath)}`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cd-line bg-cd-bg/80 px-2.5 py-1 font-mono text-3xs text-cd-text no-underline hover:border-cd-text"
            >
              <FileText className="size-3 text-cd-muted" aria-hidden="true" />
              <span>{n.relativePath}</span>
              {n.projectLink?.projectTitle ? (
                <span className="text-cd-ok">
                  · linked to {n.projectLink.projectTitle}
                </span>
              ) : null}
            </Link>
          ))}
        </div>
      ) : null}

      {/* Self-Creating Skill Suggestion */}
      {skillSuggestion ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cd-line-strong bg-cd-surface/90 px-3 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles
              className="size-3.5 shrink-0 text-cd-text"
              aria-hidden="true"
            />
            <span className="truncate text-cd-text">
              Save reusable skill: <strong>{skillSuggestion.name}</strong> (
              {skillSuggestion.slug})
            </span>
          </div>
          {!resolvedIds[skillSuggestion.proposalId] ? (
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={busyId === skillSuggestion.proposalId}
                onClick={() =>
                  void decideOne(skillSuggestion.proposalId, "approve")
                }
                className="rounded-md bg-cd-btn-bg px-2.5 py-1 font-mono text-3xs font-semibold text-cd-btn-ink uppercase"
              >
                Create Skill
              </button>
              <button
                type="button"
                onClick={() =>
                  void decideOne(skillSuggestion.proposalId, "reject")
                }
                className="rounded-md border border-cd-line px-2 py-1 font-mono text-3xs text-cd-muted uppercase"
              >
                Skip
              </button>
            </div>
          ) : (
            <span className="font-mono text-3xs text-cd-ok uppercase">
              {resolvedIds[skillSuggestion.proposalId] === "approved"
                ? "Skill Created"
                : "Skipped"}
            </span>
          )}
        </div>
      ) : null}
    </div>
  );
}
