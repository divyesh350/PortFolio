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

import { useState } from "react";
import Link from "next/link";
import {
  Briefcase,
  Check,
  ExternalLink,
  FileText,
  Globe,
  Music,
  Sparkles,
  X,
} from "lucide-react";
import type {
  BrowserChoiceDto,
  BrowserLaunchedDto,
  JobApplicationDto,
  MediaActionDto,
  SavedNoteDto,
  SkillSuggestionDto,
  TurnProposalDto,
} from "@/components/jarvis/types";

interface TurnActionCardsProps {
  proposals?: TurnProposalDto[];
  resolvedStatuses?: Record<string, string>;
  browserChoice?: BrowserChoiceDto | null;
  browserLaunched?: BrowserLaunchedDto | null;
  notesSaved?: SavedNoteDto[];
  skillSuggestion?: SkillSuggestionDto | null;
  jobListings?: JobApplicationDto[];
  mediaAction?: MediaActionDto | null;
  onPrompt?: (prompt: string) => void;
  onStateUpdated?: () => void;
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
  browserChoice,
  browserLaunched,
  notesSaved = [],
  skillSuggestion,
  jobListings = [],
  mediaAction,
  onPrompt,
  onStateUpdated,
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
      const res = await fetch(`/api/jarvis/proposals/${proposalId}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          status?: string;
          success?: boolean;
        };
        if (!data.status)
          throw new Error("The server did not confirm a proposal status.");
        const status = data.status;
        setResolvedIds((prev) => ({
          ...prev,
          [proposalId]: status,
        }));
        if (data.success === false)
          setErrorMsg(`Proposal execution is ${status}.`);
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
      const res = await fetch("/api/jarvis/proposals/batch-decide", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proposalIds: pendingIds, action: "approve" }),
      });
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
    Boolean(browserChoice) ||
    Boolean(launchedInfo) ||
    notesSaved.length > 0 ||
    Boolean(skillSuggestion);

  if (!hasContent) return null;

  return (
    <div className="mt-2 space-y-2">
      {/* Approval-gated CRUD Proposals */}
      {proposals.length > 0 ? (
        <div className="border-cd-warn/40 rounded-xl border bg-cd-bg/85 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-cd-warn font-mono text-3xs tracking-label uppercase">
              Approval Required ({proposals.length})
            </span>
            {proposals.length > 1 &&
            !proposals.some((p) => p.kind === "browser_apply_submit") ? (
              <button
                type="button"
                disabled={busyId === "batch"}
                onClick={() => void approveAll()}
                className="rounded-md bg-cd-btn-bg px-2.5 py-1 font-mono text-3xs font-semibold text-cd-btn-ink uppercase hover:bg-cd-btn-bg-hover disabled:opacity-50"
              >
                Approve All
              </button>
            ) : null}
          </div>
          <div className="space-y-1.5">
            {proposals.map((p) => {
              const finalState =
                resolvedIds[p.proposalId] ||
                resolvedStatuses?.[p.proposalId] ||
                p.status;
              const isPending = finalState === "pending";
              return (
                <div
                  key={p.proposalId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cd-line bg-cd-surface/80 px-2.5 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 font-mono text-3xs text-cd-muted uppercase">
                      <span className="rounded-sm border border-cd-line px-1 py-0.5 text-cd-text">
                        {p.operation || p.kind}
                      </span>
                      {p.entity ? <span>{p.entity}</span> : null}
                    </div>
                    <div className="mt-0.5 truncate font-medium text-cd-text">
                      {p.summary}
                    </div>
                  </div>
                  {isPending ? (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyId === p.proposalId}
                        onClick={() => void decideOne(p.proposalId, "approve")}
                        className="inline-flex items-center gap-1 rounded-md bg-cd-btn-bg px-2.5 py-1 font-mono text-3xs font-semibold text-cd-btn-ink uppercase hover:bg-cd-btn-bg-hover disabled:opacity-50"
                      >
                        <Check className="size-3" aria-hidden="true" />
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={busyId === p.proposalId}
                        onClick={() => void decideOne(p.proposalId, "reject")}
                        className="inline-flex items-center gap-1 rounded-md border border-cd-line px-2 py-1 font-mono text-3xs text-cd-muted uppercase hover:border-cd-bad hover:text-cd-bad"
                      >
                        <X className="size-3" aria-hidden="true" />
                        Reject
                      </button>
                    </div>
                  ) : (
                    <span className="font-mono text-3xs text-cd-ok uppercase">
                      {finalState}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {errorMsg ? (
            <p className="mt-2 font-mono text-3xs text-cd-bad">{errorMsg}</p>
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
