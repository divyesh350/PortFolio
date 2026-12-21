import type { JobApplicationDto } from "@/components/jarvis/types";

import type { useBrowserState } from "./use-browser-state";
import type { useCandidateProfile } from "./use-candidate-profile";
import type { useLiveSession } from "./use-live-session";
import type { useTrackedJobs } from "./use-tracked-jobs";
export function useApplications({
  dirty,
  profileSaving,
  resumeBusy,
  setNotice,
  setActiveTab,
  setJobsBusy,
  jobRoleQuery,
  jobLocQuery,
  fetchJobs,
  jobDraftUrl,
  setJobDraftUrl,
  jobsBusy,
  savedProfile,
  career,
  router,
  setLiveFrameB64,
  setLiveSteps,
  setLiveStatus,
  setActiveSessionId,
  setEditingJobId,
}: Pick<
  ReturnType<typeof useCandidateProfile>,
  "dirty" | "profileSaving" | "resumeBusy" | "savedProfile"
> &
  Pick<
    ReturnType<typeof useBrowserState>,
    "setNotice" | "setActiveTab" | "career" | "router" | "setActiveSessionId"
  > &
  Pick<
    ReturnType<typeof useTrackedJobs>,
    | "setJobsBusy"
    | "jobRoleQuery"
    | "jobLocQuery"
    | "jobs"
    | "fetchJobs"
    | "jobDraftUrl"
    | "setJobDraftUrl"
    | "jobsBusy"
    | "setEditingJobId"
  > &
  Pick<
    ReturnType<typeof useLiveSession>,
    "setLiveFrameB64" | "setLiveSteps" | "setLiveStatus"
  >) {
  const handleDiscoverJobs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (dirty || profileSaving || resumeBusy) {
      setNotice({
        tone: "bad",
        text: "Review and save your profile before searching with the new details.",
      });
      setActiveTab("profile");
      return;
    }
    setJobsBusy(true);
    try {
      const res = await fetch("/api/browser/jobs/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: jobRoleQuery.trim() || null,
          location: jobLocQuery.trim() || null,
          limit: 8,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        reply?: string;
        needsInput?: boolean;
        jobs?: JobApplicationDto[];
      };
      if (!res.ok || !data.ok || data.needsInput) {
        setNotice({
          tone: "bad",
          text:
            data.reply ||
            "Job search failed. Check your connection and sign-in.",
        });
      } else {
        setNotice({
          tone: "ok",
          text:
            data.reply || `Discovered ${data.jobs?.length ?? 0} matching jobs.`,
        });
      }
      await fetchJobs();
    } catch {
      setNotice({ tone: "bad", text: "Job discovery request failed." });
    } finally {
      setJobsBusy(false);
    }
  };

  const handleDraftFromUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!jobDraftUrl.trim()) return;
    setJobsBusy(true);
    try {
      const res = await fetch("/api/browser/jobs/draft-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobUrl: jobDraftUrl.trim() }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        reply?: string;
        needsInput?: boolean;
      };
      if (!res.ok || !data.ok || data.needsInput) {
        setNotice({
          tone: "bad",
          text:
            data.reply ||
            "Could not prepare this draft. Check the posting URL and profile.",
        });
        return;
      }
      setNotice({
        tone: "ok",
        text: data.reply || "Application draft prepared.",
      });
      setJobDraftUrl("");
      await fetchJobs();
    } catch {
      setNotice({
        tone: "bad",
        text: "Could not confirm draft creation. Check the tracker before retrying.",
      });
    } finally {
      setJobsBusy(false);
    }
  };

  const handlePrepareJobDraft = async (jobId: string, launch = false) => {
    if (jobsBusy) return;
    if (dirty || profileSaving || !savedProfile) {
      setNotice({
        tone: "bad",
        text: "Load and save your candidate profile before preparing an application.",
      });
      setActiveTab("profile");
      return;
    }
    setNotice(null);
    setJobsBusy(true);
    try {
      const res = await fetch(
        `/api/browser/jobs/${encodeURIComponent(jobId)}/draft`,
        { method: "POST" },
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setNotice({
          tone: "bad",
          text: data.reply || "Could not prepare this application.",
        });
        return;
      }
      void fetchJobs().catch(() => undefined);
      if (!launch) {
        setNotice({ tone: "ok", text: data.reply });
        return;
      }
      const url = new URL(data.job.canonicalUrl || data.job.jobUrl);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        ![
          "jobs.lever.co",
          "boards.greenhouse.io",
          "job-boards.greenhouse.io",
          "jobs.ashbyhq.com",
        ].includes(url.host)
      ) {
        setNotice({
          tone: "bad",
          text: "Draft ready. Open this posting manually to continue.",
        });
        return;
      }
      if (
        !window.confirm(
          "Start assisted fill at " +
            url.host +
            " for " +
            data.job.role +
            " at " +
            data.job.company +
            "? The site may save profile details and resume data before submission. Final submission requires separate approval.",
        )
      )
        return;
      const response = await fetch("/api/browser/launch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: url.href,
          mode: "job_apply",
          sessionKind: "job_apply",
        }),
      });
      const session = await response.json();
      if (!response.ok || !session.sessionId) {
        setNotice({
          tone: "bad",
          text:
            typeof session.detail === "string"
              ? session.detail
              : "Draft ready. Could not start the browser.",
        });
        return;
      }
      if (career) {
        router.push(
          "/browser?session=" + encodeURIComponent(session.sessionId),
        );
        return;
      }
      setLiveFrameB64(null);
      setLiveSteps([]);
      setLiveStatus("queued");
      setActiveSessionId(session.sessionId);
      setActiveTab("live");
      setNotice({
        tone: "ok",
        text: "Assisted fill queued. Review the application before submission.",
      });
    } catch {
      setNotice({
        tone: "bad",
        text: "Could not confirm the operation. Check Jobs and Sessions before retrying.",
      });
    } finally {
      setJobsBusy(false);
    }
  };

  const handleUpdateJob = async (
    jobId: string,
    patch: {
      status?: string;
      notes?: string;
      coverNote?: string;
      followUpDays?: number;
    },
  ) => {
    const res = await fetch(`/api/browser/jobs/${encodeURIComponent(jobId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Application tracker updated." });
      setEditingJobId(null);
      await fetchJobs();
    } else {
      setNotice({ tone: "bad", text: "Could not update job record." });
    }
  };
  return {
    handleDiscoverJobs,
    handleDraftFromUrl,
    handlePrepareJobDraft,
    handleUpdateJob,
  };
}
