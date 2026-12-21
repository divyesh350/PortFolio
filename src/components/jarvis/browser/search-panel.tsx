import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { Briefcase, Pencil, Search } from "lucide-react";
import type { BrowserWorkspace } from "./use-browser-workspace";
export default function SearchPanel({
  scoutError,
  scout,
  scoutBusy,
  syncScout,
  jobReadiness,
  setActiveTab,
  handleDiscoverJobs,
  jobRoleQuery,
  setJobRoleQuery,
  profile,
  jobLocQuery,
  setJobLocQuery,
  jobsBusy,
  handleDraftFromUrl,
  jobDraftUrl,
  setJobDraftUrl,
  jobSearch,
  setJobSearch,
  setJobStatusFilter,
  jobStatusFilter,
}: BrowserWorkspace) {
  return (
    <>
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-cd-line bg-cd-surface/85 p-4">
        <div>
          <h2 className="text-sm font-medium">
            Job Scout ·{" "}
            {scoutError
              ? "Unavailable"
              : scout
                ? scout.enabled
                  ? "Scheduled"
                  : "Paused"
                : "Checking…"}
          </h2>
          <p className="mt-1 text-xs text-cd-muted">
            Weekdays at 8:30 AM IST · Searches using saved roles and locations.
            Applications require review.
          </p>
          {scout?.last && (
            <p className="mt-2 text-xs text-cd-muted">
              Last scheduled search · {scout.last}
            </p>
          )}
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={scoutBusy || (!scout && !scoutError)}
          onClick={() => void syncScout(scout ? !scout.enabled : undefined)}
        >
          {scoutError
            ? "Retry"
            : scout?.enabled
              ? "Pause search"
              : "Schedule search"}
        </Button>
      </section>
      {/* Readiness Banner */}
      {jobReadiness ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
              <Briefcase className="size-3.5" aria-hidden="true" />
              <span>Candidate Profile &amp; Resume Readiness</span>
              <Badge dot tone={jobReadiness.readyForDrafting ? "ok" : "signal"}>
                {jobReadiness.readyForDrafting
                  ? "Ready to Draft"
                  : "Profile Gaps"}
              </Badge>
              {jobReadiness.resumeVersion ? (
                <Badge>Resume v{jobReadiness.resumeVersion}</Badge>
              ) : (
                <Badge>Attach PDF when applying</Badge>
              )}
            </div>
            {jobReadiness.missingCoreFields.length > 0 ||
            jobReadiness.missingPreferenceFields.length > 0 ? (
              <p className="text-xs text-cd-muted">
                Missing:{" "}
                {[
                  ...jobReadiness.missingCoreFields,
                  ...jobReadiness.missingPreferenceFields,
                ].join(", ")}
              </p>
            ) : (
              <p className="text-xs text-cd-muted">
                Verified skills:{" "}
                {jobReadiness.skills.slice(0, 8).join(", ") || "Configured"}
              </p>
            )}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setActiveTab("profile")}
          >
            Upload résumé or edit profile
          </Button>
        </div>
      ) : null}
      {/* Discovery & Quick Draft Forms */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <form
          onSubmit={handleDiscoverJobs}
          className="flex flex-wrap items-end gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md"
        >
          <div className="min-w-[160px] flex-1">
            <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
              Target Role
            </label>
            <input
              type="text"
              value={jobRoleQuery}
              onChange={(e) => setJobRoleQuery(e.target.value)}
              placeholder={
                profile.targetRoles.split(",")[0]?.trim() ||
                profile.currentTitle ||
                "Full Stack / AI Engineer"
              }
              className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
            />
          </div>
          <div className="min-w-[140px] flex-1">
            <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
              Location / Remote
            </label>
            <input
              type="text"
              value={jobLocQuery}
              onChange={(e) => setJobLocQuery(e.target.value)}
              placeholder={profile.location || "Bengaluru / Remote"}
              className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
            />
          </div>
          <Button type="submit" variant="primary" disabled={jobsBusy}>
            <Search className="size-3.5" aria-hidden="true" />
            <span>{jobsBusy ? "Searching…" : "Discover Jobs"}</span>
          </Button>
        </form>

        <form
          onSubmit={handleDraftFromUrl}
          className="flex flex-wrap items-end gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md"
        >
          <div className="min-w-[200px] flex-1">
            <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
              Prepare Draft From Job URL (Lever / Greenhouse / Ashby)
            </label>
            <input
              type="url"
              value={jobDraftUrl}
              onChange={(e) => setJobDraftUrl(e.target.value)}
              placeholder="https://jobs.lever.co/company/role-id"
              className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
            />
          </div>
          <Button type="submit" variant="outline" disabled={jobsBusy}>
            <Pencil className="size-3.5" aria-hidden="true" />
            <span>Prepare Draft</span>
          </Button>
        </form>
      </div>
      <input
        type="search"
        aria-label="Search tracked jobs"
        placeholder="Filter by company, role or location"
        value={jobSearch}
        onChange={(event) => setJobSearch(event.target.value)}
        className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-sm text-cd-text"
      />
      {/* Filter Pills */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            "all",
            "discovered",
            "saved",
            "drafting",
            "awaiting_approval",
            "submitted",
            "interview",
            "offer",
            "rejected",
            "archived",
          ] as const
        ).map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setJobStatusFilter(st)}
            className={cn(
              "rounded-full border px-3 py-1 font-mono text-3xs uppercase transition-colors",
              jobStatusFilter === st
                ? "border-cd-text bg-cd-btn-bg font-semibold text-cd-btn-ink"
                : "border-cd-line bg-cd-surface text-cd-muted hover:text-cd-text",
            )}
          >
            {st.replaceAll("_", " ")}
          </button>
        ))}
      </div>
    </>
  );
}
