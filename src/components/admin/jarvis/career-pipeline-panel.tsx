/**
 * @file career-pipeline-panel.tsx
 * @description Upgraded Career Pipeline Funnel, Career Page Job Scout Configurator,
 *              Stagehand Runner Queue Approval toggles, Proof Screenshot Viewer, and
 *              1-Click Tailor Interview Prep Kit drawer rendered on /admin/career.
 *
 * @responsibilities
 * - Display Job Scout & Runner KPIs (`Queued`, `Approved`, `Applied Auto`, `Interviews`, `Offers`).
 * - Configure Job Scout target roles, locations, minMatchScore, dailyMaxQueued, and trigger Run Now.
 * - Toggle `approved_to_apply` on verified career-page jobs (`domain-policy` guarded).
 * - Generate/view Gemini 4 Hydrogen Interview Prep Kits and uploaded proof screenshots in native `<dialog>`s.
 *
 * @dependencies
 * - react: useEffect, useId, useRef, useState, useTransition
 * - lucide-react: Briefcase, Plus
 * - @/components/ui/button, card, input
 * - @/lib/ist-format: formatIstDate
 * - @/server/actions/jarvis-phase2.actions
 *
 * @usedBy
 * - src/components/admin/jarvis/career-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

"use client";

import React, {
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
} from "react";
import { Briefcase, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { formatIstDate } from "@/lib/ist-format";
import {
  logJobApplicationFromUiAction,
  updateJobApplicationStatusAction,
} from "@/server/actions/jarvis-phase2.actions";
import {
  JOB_APPLICATION_STATUSES,
  type JobApplicationStatus,
} from "@/server/jarvis/categories";
import type {
  JobApplicationRecord,
  JobFunnelMetrics,
} from "@/server/jarvis/job-repository";
import type { JobPrepKitPayload } from "@/server/jarvis/jobs/prep-kit-service";

interface CareerPipelinePanelProps {
  funnelData: {
    metrics: JobFunnelMetrics;
    recentApplications: JobApplicationRecord[];
  };
  onFunnelUpdated: (next: {
    metrics: JobFunnelMetrics;
    recentApplications: JobApplicationRecord[];
  }) => void;
}

function applyStatusBadgeClass(applyStatus?: string): string {
  switch (applyStatus) {
    case "approved_to_apply":
      return "border-emerald/40 bg-emerald/15 text-emerald";
    case "queued":
      return "border-arc/40 bg-arc/15 text-arc";
    case "applied_auto":
      return "border-gold/50 bg-gold/15 text-gold";
    case "needs_attention":
      return "border-amber/50 bg-amber/15 text-amber";
    case "failed":
      return "border-rose/50 bg-rose/15 text-rose";
    default:
      return "border-line bg-bg text-mute";
  }
}

export function CareerPipelinePanel({
  funnelData,
  onFunnelUpdated,
}: CareerPipelinePanelProps) {
  const [isAddingJob, setIsAddingJob] = useState(false);
  const [showScoutConfig, setShowScoutConfig] = useState(false);
  const [jobCompany, setJobCompany] = useState("");
  const [jobRole, setJobRole] = useState("");
  const [jobSourceUrl, setJobSourceUrl] = useState("");
  const [jobStatus, setJobStatus] = useState<JobApplicationStatus>("saved");
  const [jobNotes, setJobNotes] = useState("");
  const [jobMessage, setJobMessage] = useState<string | null>(null);
  const [isLoggingJob, startLoggingJob] = useTransition();
  const [updatingJobId, setUpdatingJobId] = useState<string | null>(null);

  // Job Scout config state
  const [rolesInput, setRolesInput] = useState(
    "Full Stack Engineer, AI Engineer, GenAI Engineer",
  );
  const [locationsInput, setLocationsInput] = useState(
    "Bengaluru, Remote India",
  );
  const [minMatchScore, setMinMatchScore] = useState(75);
  const [dailyMaxQueued, setDailyMaxQueued] = useState(8);
  const [scoutBusy, setScoutBusy] = useState(false);

  // Native <dialog> refs & state
  const prepDialogRef = useRef<HTMLDialogElement | null>(null);
  const proofDialogRef = useRef<HTMLDialogElement | null>(null);
  const prepTitleId = useId();
  const proofTitleId = useId();
  const [prepKitTarget, setPrepKitTarget] = useState<{
    company: string;
    role: string;
    kit: JobPrepKitPayload;
  } | null>(null);
  const [prepLoadingId, setPrepLoadingId] = useState<string | null>(null);
  const [proofTarget, setProofTarget] = useState<{
    id: string;
    company: string;
    role: string;
    base64: string | null;
    proofB2Key: string | null;
    notes: string | null;
  } | null>(null);

  useEffect(() => {
    fetch("/api/admin/jobs/scout")
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (json?.config) {
          setRolesInput((json.config.targetRoles ?? []).join(", "));
          setLocationsInput((json.config.locations ?? []).join(", "));
          setMinMatchScore(json.config.minMatchScore ?? 75);
          setDailyMaxQueued(json.config.dailyMaxQueued ?? 8);
        }
      })
      .catch(() => {});
  }, []);

  const handleJobSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!jobCompany.trim() || !jobRole.trim()) return;
    setJobMessage(null);
    startLoggingJob(async () => {
      const res = await logJobApplicationFromUiAction(
        jobCompany.trim(),
        jobRole.trim(),
        jobStatus,
        jobNotes.trim() || undefined,
        jobSourceUrl.trim() || undefined,
      );
      if (res.success && res.funnelData) {
        onFunnelUpdated(res.funnelData);
        setJobCompany("");
        setJobRole("");
        setJobSourceUrl("");
        setJobNotes("");
        setIsAddingJob(false);
        setJobMessage("Application logged cleanly.");
        setTimeout(() => setJobMessage(null), 4000);
      } else {
        setJobMessage(res.error || "Failed to log application.");
      }
    });
  };

  const handleStatusChange = async (
    jobId: string,
    nextStatus: JobApplicationStatus,
  ) => {
    setUpdatingJobId(jobId);
    try {
      const res = await updateJobApplicationStatusAction(jobId, nextStatus);
      if (res.success && res.funnelData) {
        onFunnelUpdated(res.funnelData);
      }
    } finally {
      setUpdatingJobId(null);
    }
  };

  async function handleToggleRunnerApproval(app: JobApplicationRecord) {
    const nextApplyStatus =
      app.applyStatus === "approved_to_apply" ? "queued" : "approved_to_apply";
    setUpdatingJobId(app.id);
    setJobMessage(null);
    try {
      const res = await fetch("/api/admin/jobs/scout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_apply_status",
          id: app.id,
          applyStatus: nextApplyStatus,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Update failed.");
      if (json.funnel) onFunnelUpdated(json.funnel);
    } catch (err) {
      setJobMessage(
        err instanceof Error ? err.message : "Failed to toggle runner queue.",
      );
    } finally {
      setUpdatingJobId(null);
    }
  }

  async function handleSaveScoutConfig(e: React.FormEvent) {
    e.preventDefault();
    setScoutBusy(true);
    setJobMessage(null);
    try {
      const res = await fetch("/api/admin/jobs/scout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_config",
          targetRoles: rolesInput
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          locations: locationsInput
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          minMatchScore: Number(minMatchScore),
          dailyMaxQueued: Number(dailyMaxQueued),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed updating config.");
      setShowScoutConfig(false);
      setJobMessage("Career-Page Job Scout settings saved.");
    } catch (err) {
      setJobMessage(err instanceof Error ? err.message : "Config save failed.");
    } finally {
      setScoutBusy(false);
    }
  }

  async function handleRunScoutNow() {
    setScoutBusy(true);
    setJobMessage(null);
    try {
      const res = await fetch("/api/admin/jobs/scout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run_scout" }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Job Scout sweep failed.");
      if (json.funnel) onFunnelUpdated(json.funnel);
      const r = json.scoutResult;
      setJobMessage(
        json.queued
          ? "Career-Page Job Scout queued on Inngest — check Telegram or refresh shortly."
          : r
            ? `Job Scout queued ${r.queuedCount} match(es) (blocked=${r.rejectedPolicyCount} aggregators, deduped=${r.skippedDuplicateCount}).`
            : "Job Scout sweep completed.",
      );
    } catch (err) {
      setJobMessage(err instanceof Error ? err.message : "Scout failed.");
    } finally {
      setScoutBusy(false);
    }
  }

  async function handleOpenPrepKit(app: JobApplicationRecord) {
    setPrepLoadingId(app.id);
    setJobMessage(null);
    try {
      const res = await fetch(`/api/jarvis/jobs/${app.id}/prep-kit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Prep Kit failed.");
      setPrepKitTarget({
        company: app.company,
        role: app.role,
        kit: json.prepKit,
      });
      prepDialogRef.current?.showModal();
    } catch (err) {
      setJobMessage(
        err instanceof Error ? err.message : "Failed generating Prep Kit.",
      );
    } finally {
      setPrepLoadingId(null);
    }
  }

  return (
    <Card className="border-line p-5 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-line pb-3">
        <div>
          <div className="flex items-center gap-2">
            <Briefcase className="size-4 text-gold" aria-hidden="true" />
            <h2 className="font-display text-base font-bold uppercase tracking-wider text-ink">
              Career Page Scout &amp; Runner Pipeline
            </h2>
          </div>
          <p className="text-[11px] font-mono text-mute mt-0.5">
            Scout still blocks job boards. An approved browser plan can open a
            career page, Naukri, or LinkedIn assist when Preferences allows it.
            <code className="text-gold"> pnpm jarvis:apply</code> stays on
            direct pages.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={scoutBusy}
            onClick={() => void handleRunScoutNow()}
            className="border border-gold/50 bg-gold/15 hover:bg-gold/25 text-xs font-mono text-gold"
          >
            {scoutBusy ? "Scouting ATS..." : "Run Scout Now"}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => setShowScoutConfig((v) => !v)}
            className="border border-line bg-bg hover:border-gold/40 text-xs font-mono text-ink"
          >
            Scout Rules
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => setIsAddingJob((v) => !v)}
            className="border border-line bg-line/20 hover:bg-line/40 text-xs font-mono gap-1 text-ink"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            {isAddingJob ? "Cancel" : "Add Role"}
          </Button>
        </div>
      </div>

      {/* Funnel & Local Runner Metrics Row */}
      <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
        <div className="rounded-md border border-arc/35 bg-arc/10 p-3 text-center">
          <span className="block text-[10px] font-mono text-arc uppercase">
            Queued (Scout)
          </span>
          <span className="font-mono text-lg font-bold text-arc tabular-nums">
            {funnelData.metrics.queued ?? funnelData.metrics.saved}
          </span>
        </div>
        <div className="rounded-md border border-emerald/35 bg-emerald/10 p-3 text-center">
          <span className="block text-[10px] font-mono text-emerald uppercase">
            Approved Runner
          </span>
          <span className="font-mono text-lg font-bold text-emerald tabular-nums">
            {funnelData.metrics.approvedToApply ?? 0}
          </span>
        </div>
        <div className="rounded-md border border-gold/40 bg-gold/10 p-3 text-center">
          <span className="block text-[10px] font-mono text-gold uppercase">
            Applied ({funnelData.metrics.appliedAuto ?? 0} Auto)
          </span>
          <span className="font-mono text-lg font-bold text-gold tabular-nums">
            {funnelData.metrics.applied}
          </span>
        </div>
        <div className="rounded-md border border-amber/35 bg-amber/10 p-3 text-center">
          <span className="block text-[10px] font-mono text-amber uppercase">
            Needs Attention
          </span>
          <span className="font-mono text-lg font-bold text-amber tabular-nums">
            {funnelData.metrics.needsAttention ?? 0}
          </span>
        </div>
        <div className="rounded-md border border-gold/40 bg-gold/10 p-3 text-center">
          <span className="block text-[10px] font-mono text-gold uppercase">
            Interviews
          </span>
          <span className="font-mono text-lg font-bold text-gold">
            {funnelData.metrics.interview}
          </span>
        </div>
        <div className="rounded-md border border-line bg-line/10 p-3 text-center">
          <span className="block text-[10px] font-mono text-mute uppercase">
            Offers
          </span>
          <span className="font-mono text-lg font-bold text-ink">
            {funnelData.metrics.offer}
          </span>
        </div>
      </div>

      {jobMessage && (
        <p
          role="status"
          className="rounded border border-gold/40 bg-gold/10 px-3 py-2 text-xs font-mono text-gold"
        >
          {jobMessage}
        </p>
      )}

      {/* Scout Config Form */}
      {showScoutConfig && (
        <form
          onSubmit={handleSaveScoutConfig}
          className="rounded-md border border-line bg-bg/70 p-4 space-y-3"
        >
          <span className="text-xs font-display font-bold uppercase text-gold block">
            Daily 08:30 IST Career Page Scout Preferences
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[10px] font-mono uppercase text-mute mb-1">
                Target Roles (comma-separated)
              </label>
              <Input
                value={rolesInput}
                onChange={(e) => setRolesInput(e.target.value)}
                className="font-mono text-xs border-line bg-bg text-ink"
              />
            </div>
            <div>
              <label className="block text-[10px] font-mono uppercase text-mute mb-1">
                Preferred Locations
              </label>
              <Input
                value={locationsInput}
                onChange={(e) => setLocationsInput(e.target.value)}
                className="font-mono text-xs border-line bg-bg text-ink"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 items-end">
            <div>
              <label className="block text-[10px] font-mono uppercase text-mute mb-1">
                Min Match Score (%)
              </label>
              <Input
                type="number"
                min={30}
                max={99}
                value={minMatchScore}
                onChange={(e) => setMinMatchScore(Number(e.target.value))}
                className="font-mono text-xs border-line bg-bg text-ink"
              />
            </div>
            <div>
              <label className="block text-[10px] font-mono uppercase text-mute mb-1">
                Daily Max Queued
              </label>
              <Input
                type="number"
                min={1}
                max={25}
                value={dailyMaxQueued}
                onChange={(e) => setDailyMaxQueued(Number(e.target.value))}
                className="font-mono text-xs border-line bg-bg text-ink"
              />
            </div>
            <Button
              type="submit"
              size="sm"
              disabled={scoutBusy}
              className="bg-gold text-bg font-mono text-xs font-bold hover:opacity-90"
            >
              Save Scout Rules
            </Button>
          </div>
        </form>
      )}

      {/* Manual Application Form */}
      {isAddingJob && (
        <form
          onSubmit={handleJobSubmit}
          className="rounded-md border border-line bg-line/10 p-4 space-y-3"
        >
          <span className="text-xs font-display font-bold uppercase tracking-wider text-ink block">
            New Application
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <Input
              placeholder="Company Name"
              value={jobCompany}
              onChange={(e) => setJobCompany(e.target.value)}
              className="font-mono text-xs sm:col-span-3 border-line bg-bg text-ink"
              required
            />
            <Input
              placeholder="Role (e.g. AI Engineer)"
              value={jobRole}
              onChange={(e) => setJobRole(e.target.value)}
              className="font-mono text-xs sm:col-span-3 border-line bg-bg text-ink"
              required
            />
            <Input
              type="url"
              placeholder="Direct Career/ATS URL (optional)"
              value={jobSourceUrl}
              onChange={(e) => setJobSourceUrl(e.target.value)}
              className="font-mono text-xs sm:col-span-3 border-line bg-bg text-ink"
            />
            <select
              aria-label="Application status"
              value={jobStatus}
              onChange={(e) =>
                setJobStatus(e.target.value as JobApplicationStatus)
              }
              className="rounded-md border border-line bg-bg px-2.5 py-1.5 text-xs font-mono text-ink sm:col-span-1 focus:border-gold focus:outline-none"
            >
              {JOB_APPLICATION_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {status.toUpperCase()}
                </option>
              ))}
            </select>
            <Button
              type="submit"
              size="sm"
              className="bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90 sm:col-span-2"
              disabled={isLoggingJob || !jobCompany.trim() || !jobRole.trim()}
            >
              {isLoggingJob ? "Saving..." : "Add Role"}
            </Button>
          </div>
          <Input
            placeholder="Notes, salary details, referrals, interview stage..."
            value={jobNotes}
            onChange={(e) => setJobNotes(e.target.value)}
            className="font-mono text-xs border-line bg-bg text-ink"
          />
        </form>
      )}

      {/* Pipeline Table */}
      <div className="space-y-2">
        <span className="text-xs font-display font-bold uppercase tracking-wider text-ink block">
          Pipeline Activity ({funnelData.recentApplications.length})
        </span>

        {funnelData.recentApplications.length === 0 ? (
          <div className="rounded-md border border-line/40 p-6 text-center text-xs text-mute font-mono">
            No applications logged yet. Click &ldquo;Run Scout Now&rdquo; or add
            a role manually.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-md border border-line">
            <table className="w-full text-left text-xs font-mono">
              <thead className="border-b border-line bg-line/20 text-mute uppercase text-[10px]">
                <tr>
                  <th scope="col" className="p-3">
                    Company &amp; ATS
                  </th>
                  <th scope="col" className="p-3">
                    Role &amp; Fit
                  </th>
                  <th scope="col" className="p-3">
                    Stage
                  </th>
                  <th scope="col" className="p-3">
                    Auto-Apply Runner
                  </th>
                  <th scope="col" className="p-3">
                    Prep &amp; Proof
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/60">
                {funnelData.recentApplications.map((app) => (
                  <tr
                    key={app.id}
                    className="hover:bg-line/10 transition-colors"
                  >
                    <td className="p-3 align-top">
                      <div className="font-bold text-ink">{app.company}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                        {app.atsPlatform && (
                          <span className="rounded border border-line bg-bg px-1.5 py-0.5 uppercase text-gold">
                            {app.atsPlatform}
                          </span>
                        )}
                        {app.location && (
                          <span className="text-mute">{app.location}</span>
                        )}
                      </div>
                    </td>
                    <td className="p-3 align-top">
                      <div className="text-ink font-medium">{app.role}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px]">
                        {app.matchScore != null && (
                          <span className="text-emerald font-bold">
                            {app.matchScore}% match
                          </span>
                        )}
                        {app.sourceUrl && (
                          <a
                            href={app.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-arc underline"
                          >
                            Apply Link ↗
                          </a>
                        )}
                      </div>
                      {app.jdSummary && (
                        <p className="mt-1 text-[10px] text-mute line-clamp-2 max-w-sm">
                          {app.jdSummary}
                        </p>
                      )}
                    </td>
                    <td className="p-3 align-top">
                      <select
                        aria-label={`Status for ${app.company} ${app.role}`}
                        value={app.status}
                        onChange={(e) =>
                          handleStatusChange(
                            app.id,
                            e.target.value as JobApplicationStatus,
                          )
                        }
                        disabled={updatingJobId === app.id}
                        className="rounded border border-line bg-bg px-2 py-1 text-[11px] font-mono text-ink focus:border-gold focus:outline-none"
                      >
                        {JOB_APPLICATION_STATUSES.map((st) => (
                          <option key={st} value={st}>
                            {st.toUpperCase()}
                          </option>
                        ))}
                      </select>
                      <div className="mt-1 text-[10px] text-mute">
                        {app.appliedAt
                          ? formatIstDate(app.appliedAt)
                          : "Queued"}
                      </div>
                    </td>
                    <td className="p-3 align-top space-y-1.5">
                      <span
                        className={`inline-block rounded-full border px-2 py-0.5 text-[10px] uppercase ${applyStatusBadgeClass(app.applyStatus)}`}
                      >
                        {app.applyStatus ?? "manual"}
                      </span>
                      {app.sourceUrl && app.applyStatus !== "applied_auto" && (
                        <div>
                          <button
                            type="button"
                            disabled={updatingJobId === app.id}
                            onClick={() => void handleToggleRunnerApproval(app)}
                            className={`rounded border px-2 py-0.5 text-[10px] transition ${
                              app.applyStatus === "approved_to_apply"
                                ? "border-emerald/40 bg-emerald/15 text-emerald hover:bg-emerald/25"
                                : "border-line bg-bg text-ink hover:border-gold/50"
                            }`}
                          >
                            {app.applyStatus === "approved_to_apply"
                              ? "Approved ✓ (Unapprove)"
                              : "Approve for Runner"}
                          </button>
                        </div>
                      )}
                      {app.applyNotes && (
                        <p className="text-[10px] text-mute max-w-xs line-clamp-2">
                          {app.applyNotes}
                        </p>
                      )}
                    </td>
                    <td className="p-3 align-top">
                      <div className="flex flex-col gap-1.5">
                        <button
                          type="button"
                          disabled={prepLoadingId === app.id}
                          onClick={() => void handleOpenPrepKit(app)}
                          className="rounded border border-gold/40 bg-gold/10 px-2.5 py-1 text-[10px] text-gold hover:bg-gold/20 disabled:opacity-50"
                        >
                          {prepLoadingId === app.id
                            ? "Drafting..."
                            : app.prepKitJson
                              ? "View Prep Kit"
                              : "Tailor Prep Kit"}
                        </button>
                        {(app.proofB2Key || app.proofScreenshotBase64) && (
                          <button
                            type="button"
                            onClick={() => {
                              setProofTarget({
                                id: app.id,
                                company: app.company,
                                role: app.role,
                                base64: app.proofScreenshotBase64 ?? null,
                                proofB2Key: app.proofB2Key ?? null,
                                notes: app.applyNotes ?? null,
                              });
                              proofDialogRef.current?.showModal();
                            }}
                            className="rounded border border-emerald/40 bg-emerald/10 px-2.5 py-1 text-[10px] text-emerald hover:bg-emerald/20"
                          >
                            View Proof
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Native <dialog> Interview Prep Kit Modal */}
      <dialog
        ref={prepDialogRef}
        aria-labelledby={prepTitleId}
        className="m-auto w-full max-w-2xl rounded-xl border border-line bg-surface p-6 text-ink backdrop:bg-black/75 overscroll-contain"
      >
        {prepKitTarget && (
          <div className="space-y-4">
            <div className="flex items-start justify-between border-b border-line pb-3">
              <div>
                <h1
                  id={prepTitleId}
                  className="font-display text-lg font-bold uppercase text-gold"
                >
                  Interview Prep Kit — {prepKitTarget.company}
                </h1>
                <p className="font-mono text-xs text-mute">
                  {prepKitTarget.role}
                </p>
              </div>
              <button
                type="button"
                onClick={() => prepDialogRef.current?.close()}
                className="rounded border border-line px-2.5 py-1 font-mono text-xs text-mute hover:text-ink"
              >
                Close
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <p className="font-mono text-[10px] uppercase text-gold mb-1">
                  3-Line Pitch
                </p>
                <p className="whitespace-pre-line rounded-lg border border-line bg-bg p-3 text-ink-soft">
                  {prepKitTarget.kit.threeLinePitch}
                </p>
              </div>

              <div>
                <p className="font-mono text-[10px] uppercase text-gold mb-1">
                  Missing JD Keywords
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {prepKitTarget.kit.missingKeywords.map((kw) => (
                    <span
                      key={kw}
                      className="rounded-full border border-amber/40 bg-amber/10 px-2.5 py-0.5 font-mono text-[10px] text-amber"
                    >
                      {kw}
                    </span>
                  ))}
                </div>
              </div>

              <div>
                <p className="font-mono text-[10px] uppercase text-gold mb-1">
                  Cold Outreach DM
                </p>
                <p className="rounded-lg border border-line bg-bg p-3 text-ink-soft">
                  {prepKitTarget.kit.coldOutreachDm}
                </p>
              </div>

              <div>
                <p className="font-mono text-[10px] uppercase text-gold mb-1">
                  Resume Tailoring Suggestions
                </p>
                <ul className="list-disc pl-5 space-y-1 text-ink-soft">
                  {prepKitTarget.kit.resumeTailoringTips.map((tip, idx) => (
                    <li key={idx}>{tip}</li>
                  ))}
                </ul>
              </div>

              <div>
                <p className="font-mono text-[10px] uppercase text-gold mb-1">
                  Top Technical Questions
                </p>
                <div className="space-y-2">
                  {prepKitTarget.kit.topInterviewQuestions.map((q, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-line bg-bg p-3 space-y-1"
                    >
                      <p className="font-medium text-ink">
                        {idx + 1}. {q.question}
                      </p>
                      <p className="font-mono text-[10px] text-gold">
                        Focus: {q.focusArea}
                      </p>
                      <p className="text-ink-soft">{q.talkingPoints}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </dialog>

      {/* Native <dialog> Proof Screenshot Modal */}
      <dialog
        ref={proofDialogRef}
        aria-labelledby={proofTitleId}
        className="m-auto w-full max-w-2xl rounded-xl border border-line bg-surface p-6 text-ink backdrop:bg-black/75 overscroll-contain"
      >
        {proofTarget && (
          <div className="space-y-4">
            <div className="flex items-start justify-between border-b border-line pb-3">
              <div>
                <h1
                  id={proofTitleId}
                  className="font-display text-lg font-bold uppercase text-ink"
                >
                  Submission Proof — {proofTarget.company}
                </h1>
                <p className="font-mono text-xs text-mute">
                  {proofTarget.role}
                </p>
              </div>
              <button
                type="button"
                onClick={() => proofDialogRef.current?.close()}
                className="rounded border border-line px-2.5 py-1 font-mono text-xs text-mute hover:text-ink"
              >
                Close
              </button>
            </div>
            {proofTarget.notes && (
              <p className="rounded border border-line bg-bg p-2.5 font-mono text-xs text-ink-soft">
                {proofTarget.notes}
              </p>
            )}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={
                proofTarget.proofB2Key
                  ? `/api/admin/jobs/${proofTarget.id}/proof`
                  : `data:image/jpeg;base64,${proofTarget.base64 ?? ""}`
              }
              alt={`Proof screenshot for ${proofTarget.company} ${proofTarget.role}`}
              className="w-full rounded-lg border border-line object-contain max-h-[65vh]"
            />
          </div>
        )}
      </dialog>
    </Card>
  );
}
