import type { JobApplicationDto } from "@/components/jarvis/types";
import { useCallback, useRef, useState } from "react";
import { JobReadiness } from "./browser-model";

export function useTrackedJobs() {
  const [jobsError, setJobsError] = useState("");
  const [jobsLoaded, setJobsLoaded] = useState(false);

  const jobsRequest = useRef(0);
  const [jobs, setJobs] = useState<JobApplicationDto[]>([]);
  const [jobReadiness, setJobReadiness] = useState<JobReadiness | null>(null);
  const [jobStatusFilter, setJobStatusFilter] = useState<string>("all");
  const [jobSearch, setJobSearch] = useState("");
  const [jobRoleQuery, setJobRoleQuery] = useState("");
  const [jobLocQuery, setJobLocQuery] = useState("");
  const [jobDraftUrl, setJobDraftUrl] = useState("");
  const [jobsBusy, setJobsBusy] = useState(false);
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [jobCoverDraft, setJobCoverDraft] = useState("");
  const [jobNotesDraft, setJobNotesDraft] = useState("");

  const fetchJobs = useCallback(async () => {
    const request = ++jobsRequest.current;
    try {
      const res = await fetch("/api/browser/jobs", { cache: "no-store" });
      if (!res.ok) throw new Error();
      const data = (await res.json()) as {
        jobs?: JobApplicationDto[];
        readiness?: JobReadiness | null;
        readinessError?: string;
      };
      if (request !== jobsRequest.current) return;
      if (!Array.isArray(data.jobs)) throw new Error();
      setJobs(data.jobs);
      setJobsLoaded(true);
      setJobReadiness(data.readiness ?? null);
      setJobsError(data.readinessError ?? "");
    } catch {
      if (request !== jobsRequest.current) return;
      setJobReadiness(null);
      setJobsError(
        "Could not refresh tracked jobs. Any visible results may be outdated.",
      );
    }
  }, []);
  return {
    fetchJobs,
    setJobRoleQuery,
    setJobsBusy,
    jobRoleQuery,
    jobLocQuery,
    jobs,
    jobDraftUrl,
    setJobDraftUrl,
    jobsBusy,
    setEditingJobId,
    jobsLoaded,
    jobsError,
    jobReadiness,
    setJobLocQuery,
    jobSearch,
    setJobSearch,
    setJobStatusFilter,
    jobStatusFilter,
    editingJobId,
    setJobCoverDraft,
    setJobNotesDraft,
    jobCoverDraft,
    jobNotesDraft,
  };
}
