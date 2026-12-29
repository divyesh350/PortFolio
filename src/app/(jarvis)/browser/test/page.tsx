"use client";

import { useEffect } from "react";
import { TestWorkspace } from "@/components/jarvis/test-workspace";
import ProfilePanel from "@/components/jarvis/browser/profile-panel";
import { useCandidateProfile } from "@/components/jarvis/browser/use-candidate-profile";

export default function TestProfile() {
  const profile = useCandidateProfile({
    testWindow: true,
    setJobRoleQuery: () => {},
    fetchJobs: async () => {},
    setNotice: () => {},
  });
  useEffect(() => {
    const controller = new AbortController();
    const check = async () => {
      try {
        const response = await fetch("/api/auth/test/status", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.ok && (await response.json()).authenticated) return;
      } catch {
        if (controller.signal.aborted) return;
      }
      window.location.replace("/login");
    };
    void check();
    const timer = window.setInterval(check, 15000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, []);
  return (
    <main className="jv-test-workspace mx-auto max-w-5xl space-y-5 px-4 py-8 text-cd-text">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">JARVIS · Test workspace</h1>
        <button
          type="button"
          className="underline"
          onClick={async () => {
            const response = await fetch("/api/auth/logout", {
              method: "POST",
              headers: { Accept: "application/json" },
            });
            if (response.ok) window.location.replace("/login");
          }}
        >
          Sign out
        </button>
      </header>
      <p className="text-sm text-cd-muted">
        Use synthetic data only. This profile is saved separately from the
        owner’s profile. Live checks use server quota. Job submissions and
        messaging are simulated.
      </p>
      <TestWorkspace
        candidate={[
          profile.profile.fullName,
          profile.profile.email,
          profile.profile.skills,
        ]
          .filter(Boolean)
          .join(" · ")}
      >
        <ProfilePanel {...profile} testWindow />
      </TestWorkspace>
    </main>
  );
}
