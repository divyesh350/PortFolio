import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { formatIstDateTime } from "@/lib/ist-format";
import { Briefcase, ExternalLink } from "lucide-react";
import type { BrowserWorkspace } from "./use-browser-workspace";
export default function ApplicationsPanel({
  jobSearch,
  jobs,
  jobStatusFilter,
  jobsLoaded,
  jobsError,
  editingJobId,
  statusTone,
  jobsBusy,
  handlePrepareJobDraft,
  setEditingJobId,
  setJobCoverDraft,
  setJobNotesDraft,
  jobCoverDraft,
  jobNotesDraft,
  handleUpdateJob,
}: BrowserWorkspace) {
  return (
    <>
      {/* Tracked Jobs List */}
      {(() => {
        const search = jobSearch.trim().toLowerCase();
        const visibleJobs = jobs.filter(
          (j) =>
            (jobStatusFilter === "all" || j.status === jobStatusFilter) &&
            [j.role, j.company, j.location]
              .join(" ")
              .toLowerCase()
              .includes(search),
        );
        if (!jobsLoaded && !jobsError)
          return <p role="status">Loading tracked jobs…</p>;
        if (jobsError && visibleJobs.length === 0) return null;
        if (visibleJobs.length === 0) {
          return (
            <EmptyState
              icon={<Briefcase className="size-4" aria-hidden="true" />}
              title="No jobs in this filter"
              description="Run Discover Jobs above or ask JARVIS in Chat: 'Find suitable software engineering jobs for me'."
            />
          );
        }
        return (
          <div className="space-y-3">
            {visibleJobs.map((job) => {
              const isEditing = editingJobId === job.id;
              const jobTargetUrl =
                job.jobUrl || job.canonicalUrl || job.applicationUrl || "#";
              const gaps = job.missingSkills ?? [];
              return (
                <div
                  key={job.id}
                  className="rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-cd-text">
                          {job.role}
                        </span>
                        <span className="font-mono text-xs text-cd-muted">
                          · {job.company}
                        </span>
                        <Badge dot tone={statusTone(job.status)}>
                          {job.status}
                        </Badge>
                        <Badge tone="ok">{job.matchScore}% match</Badge>
                      </div>
                      <div className="font-mono text-3xs text-cd-muted">
                        {job.location || "Remote / Flexible"}
                        {job.workMode ? ` · ${job.workMode}` : ""} ·{" "}
                        {job.source}
                        {job.salaryRange ? ` · ${job.salaryRange}` : ""}
                        {job.postingDate
                          ? ` · Posted ${job.postingDate.slice(0, 10)}`
                          : " · Posting date unavailable"}
                        {job.possiblyStale ? " · Possibly stale (>45d)" : ""}
                        {job.followUpAt
                          ? ` · Follow-up: ${formatIstDateTime(job.followUpAt) ?? job.followUpAt}`
                          : ""}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <a
                        href={jobTargetUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-cd-line px-2.5 py-1.5 font-mono text-3xs text-cd-text no-underline hover:border-cd-text"
                      >
                        <span>Open on this device</span>
                        <ExternalLink className="size-3" aria-hidden="true" />
                      </a>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={jobsBusy}
                        onClick={() => void handlePrepareJobDraft(job.id)}
                      >
                        Prepare Draft
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          if (isEditing) {
                            setEditingJobId(null);
                          } else {
                            setEditingJobId(job.id);
                            setJobCoverDraft(job.coverNote ?? "");
                            setJobNotesDraft(job.notes ?? "");
                          }
                        }}
                      >
                        {isEditing ? "Close" : "Review / Track"}
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={
                          jobsBusy ||
                          !["discovered", "saved", "drafting"].includes(
                            job.status,
                          )
                        }
                        onClick={() => void handlePrepareJobDraft(job.id, true)}
                      >
                        Start assisted apply
                      </Button>
                    </div>
                  </div>

                  {job.matchReasons?.length > 0 ? (
                    <div className="mt-2.5 text-xs text-cd-muted">
                      <span className="font-mono text-3xs text-cd-faint uppercase">
                        Why matched:{" "}
                      </span>
                      {job.matchReasons.join(" · ")}
                    </div>
                  ) : null}
                  {gaps.length > 0 ? (
                    <div className="mt-1 font-mono text-3xs text-cd-faint">
                      Profile gaps: {gaps.join(", ")}
                    </div>
                  ) : null}

                  {isEditing ? (
                    <div className="mt-3 space-y-3 border-t border-cd-line pt-3">
                      <div>
                        <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                          Verified Cover Note / Application Summary
                        </label>
                        <textarea
                          rows={4}
                          value={jobCoverDraft}
                          onChange={(e) => setJobCoverDraft(e.target.value)}
                          className="w-full rounded-lg border border-cd-line bg-cd-bg p-2.5 text-xs text-cd-text outline-none focus:border-cd-text"
                        />
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                            Tracker Notes
                          </label>
                          <input
                            type="text"
                            value={jobNotesDraft}
                            onChange={(e) => setJobNotesDraft(e.target.value)}
                            placeholder="Recruiter contact, interview date…"
                            className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                            Application Status &amp; Follow-Up
                          </label>
                          <div className="flex flex-wrap gap-1.5">
                            {(
                              [
                                "drafting",
                                "awaiting_approval",
                                "submitted",
                                "interview",
                                "rejected",
                              ] as const
                            ).map((nextStatus) => (
                              <button
                                key={nextStatus}
                                type="button"
                                onClick={() =>
                                  void handleUpdateJob(job.id, {
                                    status: nextStatus,
                                    coverNote: jobCoverDraft,
                                    notes: jobNotesDraft,
                                    followUpDays:
                                      nextStatus === "submitted"
                                        ? 5
                                        : undefined,
                                  })
                                }
                                className="rounded-md border border-cd-line px-2.5 py-1.5 font-mono text-3xs text-cd-text uppercase hover:border-cd-text hover:bg-cd-btn-bg hover:text-cd-btn-ink"
                              >
                                Mark {nextStatus}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                      <div className="flex justify-end">
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          onClick={() =>
                            void handleUpdateJob(job.id, {
                              coverNote: jobCoverDraft,
                              notes: jobNotesDraft,
                            })
                          }
                        >
                          Save Draft &amp; Notes
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        );
      })()}
    </>
  );
}
