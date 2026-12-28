import { type JarvisBannerNotice } from "@/components/jarvis/jarvis-hud-nav";
import { useEffect, useState } from "react";
import { CandidateProfile, ResumeReview } from "./browser-model";

import type { useBrowserState } from "./use-browser-state";
import type { useTrackedJobs } from "./use-tracked-jobs";
export function useCandidateProfile({
  testWindow = false,
  setJobRoleQuery,
  fetchJobs,
  setNotice,
}: Pick<ReturnType<typeof useTrackedJobs>, "setJobRoleQuery" | "fetchJobs"> &
  Pick<ReturnType<typeof useBrowserState>, "setNotice"> & {
    testWindow?: boolean;
  }) {
  const endpoint = testWindow
    ? "/api/browser/candidate-profile?workspace=test"
    : "/api/browser/candidate-profile";
  const [profileMessage, setProfileMessage] =
    useState<JarvisBannerNotice | null>(null);
  const [profileAttempt, setProfileAttempt] = useState(0);
  const [dirty, setDirty] = useState(false);

  // Candidate Profile
  const [profileSaving, setProfileSaving] = useState(false);
  const [savedProfile, setSavedProfile] = useState<{ version: number } | null>(
    null,
  );
  const [profileLoadError, setProfileLoadError] = useState("");
  const [profile, setProfile] = useState<CandidateProfile>({
    fullName: "",
    email: "",
    phone: "",
    location: "",
    linkedinUrl: "",
    githubUrl: "",
    portfolioUrl: "",
    yearsExperience: "",
    currentTitle: "",
    noticePeriod: "",
    expectedSalary: "",
    workAuthorization: "",
    targetRoles: "",
    preferredLocations: "",
    workModes: "remote, hybrid, onsite",
    skills: "",
    targetSalaryMin: "",
    targetSalaryCurrency: "INR",
  });

  useEffect(() => {
    const controller = new AbortController();
    const loadProfile = async () => {
      try {
        const res = await fetch(endpoint, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(
            res.status === 401 || res.status === 403
              ? "Sign in again to load your candidate profile."
              : res.status === 503
                ? "Profile unavailable. Check database migrations on the active server."
                : "Could not load your candidate profile. Retry to reconnect.",
          );
        }
        setProfileLoadError("");
        const cp = (await res.json()) as Record<string, unknown>;
        if (controller.signal.aborted) return;
        if (typeof cp.version !== "number")
          throw new Error("Invalid profile version.");
        setSavedProfile({ version: cp.version });
        setProfile({
          fullName: String(cp.fullName ?? ""),
          email: String(cp.email ?? ""),
          phone: String(cp.phone ?? ""),
          location: String(cp.location ?? ""),
          linkedinUrl: String(cp.linkedinUrl ?? ""),
          githubUrl: String(cp.githubUrl ?? ""),
          portfolioUrl: String(cp.portfolioUrl ?? ""),
          yearsExperience:
            cp.yearsExperience != null ? String(cp.yearsExperience) : "",
          currentTitle: String(cp.currentTitle ?? ""),
          noticePeriod: String(cp.noticePeriod ?? ""),
          expectedSalary: String(cp.expectedSalary ?? ""),
          workAuthorization: String(cp.workAuthorization ?? ""),
          targetRoles: Array.isArray(cp.targetRoles)
            ? cp.targetRoles.join(", ")
            : String(cp.targetRoles ?? ""),
          preferredLocations: Array.isArray(cp.preferredLocations)
            ? cp.preferredLocations.join(", ")
            : String(cp.preferredLocations ?? ""),
          workModes: Array.isArray(cp.workModes)
            ? cp.workModes.join(", ")
            : String(cp.workModes ?? "remote, hybrid, onsite"),
          skills: Array.isArray(cp.skills)
            ? cp.skills.join(", ")
            : String(cp.skills ?? ""),
          targetSalaryMin:
            cp.targetSalaryMin != null ? String(cp.targetSalaryMin) : "",
          targetSalaryCurrency: String(cp.targetSalaryCurrency ?? "INR"),
        });
      } catch (error) {
        if (!controller.signal.aborted) {
          setProfileLoadError(
            error instanceof Error
              ? error.message
              : "Could not load your candidate profile.",
          );
        }
      }
    };
    void loadProfile();
    return () => controller.abort();
  }, [profileAttempt, endpoint]);
  const [resumeReview, setResumeReview] = useState<ResumeReview | null>(null);
  const [resumeBusy, setResumeBusy] = useState(false);
  const [resumeError, setResumeError] = useState("");
  const [showDetails, setShowDetails] = useState(false);

  const required = {
    fullName: "What name should applications use?",
    email: "Which email should employers use?",
    phone: "Which phone number should employers use?",
    location: "What city are you based in?",
    currentTitle: "What is your current or most recent role?",
    skills: "Which skills should I match?",
    workModes: "Which work modes do you prefer?",
  };

  const gaps = (Object.keys(required) as (keyof typeof required)[]).filter(
    (key) => {
      const value = profile[key].trim();
      if (key === "email") return !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value);
      if (key === "phone")
        return (
          !/^\+?[0-9 ()-]+$/.test(value) ||
          !/^[0-9]{7,15}$/.test(value.replace(/\D/g, ""))
        );
      return !value;
    },
  );

  async function analyzeResume(file: File) {
    setResumeError("");
    setResumeReview(null);
    if (file.size > 8 * 1024 * 1024) {
      setResumeError("Choose a PDF up to 8 MB.");
      return;
    }
    setResumeBusy(true);
    try {
      const body = new FormData();
      body.append("file", file);
      body.append("consentExternalProcessing", "true");
      const res = await fetch("/api/browser/candidate-profile/resume", {
        method: "POST",
        body,
        signal: AbortSignal.timeout(90000),
      });
      const data = await res.json();
      if (!res.ok || !data.fields || !Array.isArray(data.roles))
        throw new Error(
          typeof data.detail === "string"
            ? data.detail
            : "Could not read this resume.",
        );
      setResumeReview(data);
      setProfile((prev) => {
        const next = { ...prev };
        for (const key of Object.keys(prev) as (keyof CandidateProfile)[]) {
          if (!prev[key].trim() && typeof data.fields[key] === "string")
            next[key] = data.fields[key];
        }
        return next;
      });
      setDirty(true);
      setProfileMessage(null);
    } catch (error) {
      setResumeError(
        error instanceof Error ? error.message : "Could not analyze this PDF.",
      );
    } finally {
      setResumeBusy(false);
    }
  }

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (profileSaving || !savedProfile) return;
    setProfileSaving(true);
    setProfileMessage(null);
    try {
      const res = await fetch(endpoint, {
        method: "PUT",
        signal: AbortSignal.timeout(20_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...profile, version: savedProfile.version }),
      });
      if (res.ok) {
        const data = await res.json();
        const check = await fetch(endpoint, {
          cache: "no-store",
          signal: AbortSignal.timeout(10000),
        });
        const actual = check.ok ? await check.json() : null;
        const normalize = (key: string, value: unknown) => {
          if (
            [
              "targetRoles",
              "preferredLocations",
              "skills",
              "workModes",
            ].includes(key)
          ) {
            return JSON.stringify(
              Array.isArray(value)
                ? value
                : String(value ?? "")
                    .split(",")
                    .map((x) => x.trim())
                    .filter(Boolean),
            );
          }
          if (key === "targetSalaryMin" || key === "yearsExperience") {
            const raw = String(value ?? "")
              .trim()
              .replaceAll(",", "");
            return raw ? String(Number(raw)) : "";
          }
          return String(value ?? "");
        };
        if (
          !actual ||
          data.version !== savedProfile.version + 1 ||
          actual.version !== data.version ||
          Object.entries(profile).some(
            ([key, val]) => normalize(key, val) !== normalize(key, actual[key]),
          )
        ) {
          setProfileMessage({
            tone: "bad",
            text: "Could not verify the saved profile. Your draft is intact. Check your connection and reload before retrying.",
          });
          return;
        }
        setSavedProfile({ version: actual.version });
        if (resumeReview) setJobRoleQuery(actual.targetRoles?.[0] ?? "");
        setDirty(false);
        setProfileMessage({
          tone: "ok",
          text: "Candidate profile saved.",
        });
        void fetchJobs().catch(() =>
          setNotice({
            tone: "bad",
            text: "Refresh Jobs to see updated readiness.",
          }),
        );
      } else {
        const body = (await res.json().catch(() => ({}))) as {
          detail?: string | Array<{ loc?: string[] }>;
        };
        const fields = Array.isArray(body.detail)
          ? body.detail.map((issue) => issue.loc?.[1])
          : [];
        const invalidNumbers = [
          fields.includes("yearsExperience") && "Years of Experience",
          fields.includes("targetSalaryMin") && "Minimum Target Salary",
        ].filter(Boolean);
        setProfileMessage({
          tone: "bad",
          text: invalidNumbers.length
            ? `Enter a non-negative whole number for ${invalidNumbers.join(" and ")}.`
            : res.status === 401 || res.status === 403
              ? "Sign in again to save your candidate profile."
              : res.status === 409
                ? "Another session saved a newer profile. Copy your edits before reloading."
                : "Profile save failed. Your edits are still here.",
        });
      }
    } catch (error) {
      setProfileMessage({
        tone: "bad",
        text:
          error instanceof DOMException && error.name === "TimeoutError"
            ? "Save timed out. Your edits are still here. The server may have saved them."
            : "Could not reach the server. Your edits are still here.",
      });
    } finally {
      setProfileSaving(false);
    }
  };
  return {
    dirty,
    profileSaving,
    resumeBusy,
    savedProfile,
    profile,
    handleSaveProfile,
    profileLoadError,
    setProfileAttempt,
    analyzeResume,
    resumeError,
    resumeReview,
    setProfile,
    setDirty,
    setProfileMessage,
    gaps,
    required,
    setShowDetails,
    showDetails,
    profileMessage,
  };
}
