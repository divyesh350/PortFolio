"use client";
import { PageHeader } from "@/components/jarvis/spatial/workspace-page-header";
import {
  JarvisPageShell,
  JarvisStatusBanner,
} from "@/components/jarvis/jarvis-hud-nav";
import { StatStrip } from "@/components/ui/stat-strip";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import CopilotPanel from "@/components/jarvis/browser/copilot-panel";
import ThreadsPanel from "@/components/jarvis/browser/threads-panel";
import { useBrowserWorkspace } from "@/components/jarvis/browser/use-browser-workspace";
import ViewportPanel from "@/components/jarvis/browser/viewport-panel";
import { PanelLoading } from "@/components/ui/tabs";
import dynamic from "next/dynamic";
const SearchPanel = dynamic(
  () => import("@/components/jarvis/browser/search-panel"),
  {
    loading: PanelLoading,
  },
);
const ApplicationsPanel = dynamic(
  () => import("@/components/jarvis/browser/applications-panel"),
  {
    loading: PanelLoading,
  },
);
const SessionsPanel = dynamic(
  () => import("@/components/jarvis/browser/sessions-panel"),
  {
    loading: PanelLoading,
  },
);
const ConnectionsPanel = dynamic(
  () => import("@/components/jarvis/browser/connections-panel"),
  {
    loading: PanelLoading,
  },
);
const ProfilePanel = dynamic(
  () => import("@/components/jarvis/browser/profile-panel"),
  {
    loading: PanelLoading,
  },
);
const RulesPanel = dynamic(
  () => import("@/components/jarvis/browser/rules-panel"),
  {
    loading: PanelLoading,
  },
);
const ProvidersPanel = dynamic(
  () => import("@/components/jarvis/browser/providers-panel"),
  {
    loading: PanelLoading,
  },
);
export default function BrowserPage() {
  const workspace = useBrowserWorkspace();
  const {
    career,
    notice,
    setNotice,
    stats,
    jobsLoaded,
    jobs,
    activeTab,
    setActiveTab,
    sessions,
    activeVaultCount,
    siteConfigs,
    jobsError,
    fetchJobs,
  } = workspace;
  return (
    <JarvisPageShell>
      <PageHeader
        title={career ? "Career" : "Browser"}
        description={
          career
            ? "Find openings, review your profile and track applications."
            : "Start a session or pick up a previous chat."
        }
      />

      <JarvisStatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      {!career && (
        <StatStrip
          items={stats}
          className="mb-4 grid-cols-4 divide-x divide-y-0 max-sm:[&_span]:tracking-normal max-sm:[&>div>div]:px-1.5"
        />
      )}
      {career && activeTab !== "profile" && (
        <section className="mb-4 rounded-xl border border-cd-line bg-cd-surface p-4">
          <h2 className="font-semibold">Profile readiness</h2>
          <p className="mt-1 text-sm text-cd-muted" role="status">
            {!workspace.savedProfile
              ? workspace.profileLoadError || "Checking saved profile…"
              : workspace.dirty
                ? "Review your unsaved changes before searching."
                : workspace.gaps.length
                  ? workspace.gaps
                      .map((key) => workspace.required[key])
                      .join(" ")
                  : "Required profile fields are complete."}
          </p>
          <button
            className="mt-2 text-sm underline"
            type="button"
            onClick={() => setActiveTab("profile")}
          >
            Review profile
          </button>
        </section>
      )}
      {career && jobsLoaded && (
        <StatStrip
          className="mb-4"
          items={[
            {
              id: "tracked",
              label: "Tracked openings",
              value: jobs.length,
              sublabel: "Latest 40 records",
            },
            {
              id: "review",
              label: "Awaiting review",
              value: jobs.filter((j) => j.status === "awaiting_approval")
                .length,
            },
            {
              id: "submitted",
              label: "Submitted",
              value: jobs.filter((j) => j.status === "submitted").length,
            },
            {
              id: "interviews",
              label: "Interviews & offers",
              value: jobs.filter((j) =>
                ["interview", "offer"].includes(j.status),
              ).length,
            },
          ]}
        />
      )}

      <Tabs
        value={activeTab}
        onValueChange={(v) =>
          setActiveTab(
            v as
              | "live"
              | "jobs"
              | "sessions"
              | "vault"
              | "profile"
              | "sites"
              | "providers",
          )
        }
      >
        <TabsList className="mb-4 h-auto flex-wrap">
          {!career && <TabsTrigger value="live">Live</TabsTrigger>}
          <TabsTrigger value="jobs">
            Jobs {jobsLoaded ? `(${jobs.length})` : ""}
          </TabsTrigger>
          <TabsTrigger value="profile">Profile</TabsTrigger>
          {!career && (
            <>
              {" "}
              <TabsTrigger value="sessions">
                Sessions ({sessions.length})
              </TabsTrigger>
              <TabsTrigger value="vault">
                Logins ({activeVaultCount})
              </TabsTrigger>
              <TabsTrigger value="sites">
                Rules ({siteConfigs.length})
              </TabsTrigger>
              <TabsTrigger value="providers">Providers</TabsTrigger>
            </>
          )}
        </TabsList>

        <TabsContent value="live">
          <div className="flex gap-4">
            {/* Multi-Chat Sidebar (same pattern as /chat) */}
            <ThreadsPanel {...workspace} />

            <div className="grid min-w-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-12">
              <ViewportPanel {...workspace} />

              {/* Right Side: JARVIS Browser Copilot Chat */}
              <CopilotPanel {...workspace} />
            </div>
          </div>
        </TabsContent>

        <TabsContent value="jobs">
          {jobsError && (
            <p role="alert" className="mb-4 text-sm text-cd-muted">
              {jobsError}{" "}
              <button
                type="button"
                className="underline active:opacity-80"
                onClick={() => void fetchJobs()}
              >
                Retry
              </button>
            </p>
          )}
          <div className="space-y-4">
            <SearchPanel {...workspace} />
            <ApplicationsPanel {...workspace} />
          </div>
        </TabsContent>

        <TabsContent value="sessions">
          <SessionsPanel {...workspace} />
        </TabsContent>

        <TabsContent value="vault">
          <ConnectionsPanel {...workspace} />
        </TabsContent>

        <TabsContent value="profile">
          <ProfilePanel {...workspace} />
        </TabsContent>

        <TabsContent value="sites">
          <RulesPanel {...workspace} />
        </TabsContent>

        <TabsContent value="providers">
          <ProvidersPanel {...workspace} />
        </TabsContent>
      </Tabs>
    </JarvisPageShell>
  );
}
