import { type StatStripItem } from "@/components/ui/stat-strip";

import { useApplications } from "./use-applications";
import { useBrowserData } from "./use-browser-data";
import { useBrowserState } from "./use-browser-state";
import { useCandidateProfile } from "./use-candidate-profile";
import { useCopilot } from "./use-copilot";
import { useJobScout } from "./use-job-scout";
import { useLiveSession } from "./use-live-session";
import { useSessionControls } from "./use-session-controls";
import { useSiteAccess } from "./use-site-access";
import { useThreads } from "./use-threads";
import { useTrackedJobs } from "./use-tracked-jobs";
export function useBrowserWorkspace() {
  const browserState = useBrowserState();
  const jobScout = useJobScout();
  const trackedJobs = useTrackedJobs();
  const liveSession = useLiveSession(browserState);
  const browserData = useBrowserData({
    ...browserState,
    ...trackedJobs,
    ...liveSession,
  });
  const threads = useThreads({
    ...browserState,
    ...browserData,
    ...liveSession,
  });
  const copilot = useCopilot({
    ...browserState,
    ...threads,
    ...liveSession,
    ...browserData,
  });
  const sessionControls = useSessionControls({
    ...browserState,
    ...liveSession,
    ...browserData,
  });
  const siteAccess = useSiteAccess({
    ...browserState,
    ...liveSession,
    ...browserData,
  });
  const candidateProfile = useCandidateProfile({
    ...trackedJobs,
    ...browserState,
  });
  const applications = useApplications({
    ...candidateProfile,
    ...browserState,
    ...trackedJobs,
    ...liveSession,
  });
  const runningCount = browserState.sessions.filter((s) =>
    ["running", "takeover", "paused", "review"].includes(s.status),
  ).length;

  const activeVaultCount = siteAccess.now
    ? browserState.vaultEntries.filter(siteAccess.usable).length
    : 0;

  const stats: StatStripItem[] = [
    {
      id: "sessions",
      label: "Sessions",
      value: browserState.sessions.length,
      sublabel: `${runningCount} active now`,
      tone: runningCount > 0 ? "ok" : "default",
    },
    {
      id: "engines",
      label: "Engines",
      value: `${browserState.availableEngines.filter((e) => e.configured).length}/${browserState.availableEngines.length || 4}`,
      sublabel: "Docker, Browserless, Anchor, Kernel",
    },
    {
      id: "vault",
      label: "Saved",
      value: activeVaultCount,
      sublabel: "Within retention period",
      tone: activeVaultCount > 0 ? "ok" : "default",
    },
    {
      id: "connections",
      label: "Logins",
      value: browserState.connections.length,
      sublabel: "Verified logins",
    },
  ];

  const statusTone = (status: string) => {
    if (
      status === "completed" ||
      status === "running" ||
      status === "submitted" ||
      status === "interview" ||
      status === "offer"
    )
      return "ok";
    if (status === "failed" || status === "rejected") return "bad";
    if (
      status === "takeover" ||
      status === "review" ||
      status === "pending" ||
      status === "awaiting_approval" ||
      status === "drafting"
    )
      return "signal";
    return "default";
  };

  return {
    ...browserState,
    ...jobScout,
    ...trackedJobs,
    ...liveSession,
    ...browserData,
    ...threads,
    ...copilot,
    ...sessionControls,
    ...siteAccess,
    ...candidateProfile,
    ...applications,
    stats,
    runningCount,
    activeVaultCount,
    statusTone,
  };
}
export type BrowserWorkspace = ReturnType<typeof useBrowserWorkspace>;
