"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { Mic } from "lucide-react";
import { DEFAULT_COMMAND_CENTER_LAYOUT } from "@/server/jarvis/v13/command-center-layout";
import { ArtifactViewerModal } from "./ArtifactViewerModal";
import { ActiveJobsDock } from "./ActiveJobsDock";
import { CommandCenterUiBusProvider } from "./CommandCenterUiBus";
import { CommandOrbStage } from "./CommandOrbStage";
import { RuntimeModePill } from "./RuntimeModePill";
import type { ArtifactCard, CommandCenterProps } from "./types";
import { CalendarClockWidget } from "./widgets/CalendarClockWidget";
import { InboxTriageWidget } from "./widgets/InboxTriageWidget";
import { MicroAppsWidget } from "./widgets/MicroAppsWidget";
import { RoutinesBoardWidget } from "./widgets/RoutinesBoardWidget";
import { SkillsDeckWidget } from "./widgets/SkillsDeckWidget";
import { TodayPulseWidget } from "./widgets/TodayPulseWidget";
import { VaultSkillEditorDrawer } from "./VaultSkillEditorDrawer";
import { BrowserFleetWidget } from "./widgets/owner/BrowserFleetWidget";
import { OwnerSkillsDeckWidget } from "./widgets/owner/OwnerSkillsDeckWidget";
import { PlatformPulseWidget } from "./widgets/owner/PlatformPulseWidget";
import { TenantFunnelWidget } from "./widgets/owner/TenantFunnelWidget";
import { OwnerTerminalDrawer } from "./owner/OwnerTerminalDrawer";
import { DEFAULT_OWNER_HQ_LAYOUT } from "@/server/jarvis/v14/owner-hq-layout";
import { useJobOrbStream, type OrbJob } from "@/hooks/use-job-orb-stream";

const EditableGrid = dynamic(() => import("./EditableGrid"), { ssr: false });

interface LayoutItem {
  i: string;
  x: number;
  y: number;
  w: number;
}

export function AgenticCommandCenter({
  initial,
  plane = "tenant",
  layoutEndpoint = "/api/jarvis/command-center/layout",
  chatHref = "/admin/chat",
}: CommandCenterProps) {
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const [editable, setEditable] = useState(false);
  const [layouts, setLayouts] = useState<Record<string, unknown>>(
    initial.layout,
  );
  const [selectedArtifact, setSelectedArtifact] = useState<ArtifactCard | null>(
    null,
  );
  const [vaultEditorOpen, setVaultEditorOpen] = useState(false);
  const [runtimePreset, setRuntimePreset] = useState("auto");
  const router = useRouter();
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1200);

  useEffect(() => {
    if (!containerRef.current) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) setWidth(w);
    });
    ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, [mounted]);

  const viewItems = useMemo(
    () =>
      [...((layouts.lg as LayoutItem[] | undefined) ?? [])].sort(
        (a, b) => a.y - b.y || a.x - b.x,
      ),
    [layouts],
  );

  const activePlane = plane;
  const orbJobs = useJobOrbStream(activePlane !== "owner_hq");

  const openArtifactById = useCallback(
    (artifactId: string) => {
      const hit = initial.artifacts.find((a) => a.id === artifactId);
      if (hit) setSelectedArtifact(hit);
    },
    [initial.artifacts],
  );

  const saveLayout = useCallback(async () => {
    const body =
      activePlane === "owner_hq"
        ? { ownerHqLayoutJson: layouts }
        : { commandCenterLayoutJson: layouts };
    await fetch(
      activePlane === "owner_hq"
        ? "/api/owner/command-center/layout"
        : activePlane === "owner_personal"
          ? "/api/owner/personal/command-center/layout"
          : layoutEndpoint,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    setEditable(false);
  }, [layouts, activePlane, layoutEndpoint]);

  const resetLayout = useCallback(() => {
    setLayouts(
      activePlane === "owner_hq"
        ? DEFAULT_OWNER_HQ_LAYOUT
        : DEFAULT_COMMAND_CENTER_LAYOUT,
    );
  }, [activePlane]);

  const isMobile = width < 1024;

  const onSelectJob = useCallback(
    (job: OrbJob) => {
      if (job.artifactId) openArtifactById(job.artifactId);
      else if (job.sessionId || job.kind === "browser") router.push(chatHref);
    },
    [openArtifactById, router, chatHref],
  );

  const widgetMap = useMemo(() => {
    const fleet =
      (initial.browserFleet as Array<{
        id: string;
        tenantId: string;
        site: string;
        status: string;
        startedAt: string;
      }>) ?? [];
    return {
      micro_apps: (
        <MicroAppsWidget
          includeOwnerTiles={activePlane === "owner_personal"}
          onOpenVaultEditor={
            activePlane === "tenant"
              ? () => setVaultEditorOpen(true)
              : undefined
          }
        />
      ),
      calendar_clocks: (
        <CalendarClockWidget
          zones={initial.dashboardTimezones ?? []}
          agenda={initial.calendarAgenda ?? []}
        />
      ),
      tenant_funnel: (
        <TenantFunnelWidget
          funnel={initial.tenantFunnel as Record<string, unknown>}
        />
      ),
      command_orb: (
        <CommandOrbStage
          artifacts={initial.artifacts}
          onSelectArtifact={setSelectedArtifact}
          onSelectJob={onSelectJob}
          hqMode={activePlane === "owner_hq"}
          chatHref={chatHref}
          orbJobs={orbJobs}
          globeVisualState={orbJobs.length ? "thinking" : "idle"}
        />
      ),
      inbox_triage: (
        <InboxTriageWidget
          items={(initial.inboxTriage ?? []) as Array<Record<string, string>>}
          refreshEndpoint={
            activePlane === "owner_personal"
              ? "/api/owner/personal/inbox/triage/refresh"
              : "/api/jarvis/inbox/triage/refresh"
          }
        />
      ),
      browser_fleet: <BrowserFleetWidget fleet={fleet} />,
      platform_pulse: (
        <PlatformPulseWidget
          pulse={initial.platformPulse as Record<string, number>}
        />
      ),
      today_pulse: <TodayPulseWidget pulse={initial.todayPulse as never} />,
      skills_deck: <SkillsDeckWidget skills={initial.skills ?? []} />,
      owner_skills_deck: (
        <OwnerSkillsDeckWidget skills={initial.ownerSkills ?? []} />
      ),
      routines_board: <RoutinesBoardWidget routines={initial.routines} />,
    };
  }, [initial, activePlane, orbJobs, onSelectJob, chatHref]);

  if (!mounted) {
    return (
      <div className="min-h-[60vh] animate-pulse rounded-sm bg-cd-surface-2" />
    );
  }

  return (
    <CommandCenterUiBusProvider onOpenArtifact={openArtifactById}>
      <div className="flex min-h-0 flex-1 flex-col gap-4 pb-10">
        <header className="flex h-12 items-center justify-between border-b border-line px-2">
          <div className="flex items-center gap-2 text-xs tracking-wide text-ink uppercase">
            <span className="size-2 rounded-full bg-ink" />
            {activePlane === "owner_hq" ? "SaaS HQ" : "JARVIS OS"}
            {plane !== "tenant" ? (
              <span className="flex gap-1 font-mono text-2xs normal-case">
                <button
                  type="button"
                  className={
                    activePlane === "owner_hq"
                      ? "border-b border-ink text-ink"
                      : "text-ink-soft"
                  }
                  onClick={() => router.push("/hq?mode=hq")}
                >
                  SaaS HQ
                </button>
                <button
                  type="button"
                  className={
                    activePlane === "owner_personal"
                      ? "border-b border-ink text-ink"
                      : "text-ink-soft"
                  }
                  onClick={() => router.push("/hq?mode=personal")}
                >
                  My OS
                </button>
              </span>
            ) : null}
          </div>
          <div className="hidden shrink-0 items-center md:flex">
            <RuntimeModePill
              value={runtimePreset}
              onChange={setRuntimePreset}
              allowCode={activePlane !== "tenant"}
            />
          </div>
          <div className="flex items-center gap-2 whitespace-nowrap">
            <Link
              href={chatHref}
              className="flex items-center gap-1 rounded-sm border border-line px-2 py-1 font-mono text-xs text-ink-soft hover:text-ink"
            >
              <Mic className="size-3" /> Live Voice
            </Link>
            {activePlane === "owner_hq" ? <OwnerTerminalDrawer /> : null}
            <button
              type="button"
              className="rounded-sm border border-line px-2 py-1 font-mono text-xs text-ink-soft hover:text-ink"
              onClick={() => (editable ? void saveLayout() : setEditable(true))}
            >
              {editable ? "Save layout" : "Edit layout"}
            </button>
            <button
              type="button"
              className="rounded-sm border border-line px-2 py-1 font-mono text-xs text-ink-soft hover:text-ink"
              onClick={resetLayout}
            >
              Reset
            </button>
            <Link
              href={chatHref}
              className="rounded-sm border border-line bg-surface px-2 py-1 font-mono text-xs text-ink"
            >
              Full Chat ↗
            </Link>
          </div>
        </header>

        <div ref={containerRef} className="min-h-0 flex-1">
          {isMobile ? (
            <MobileAccordionStack layouts={layouts} widgetMap={widgetMap} />
          ) : editable ? (
            <EditableGrid
              width={width}
              layouts={layouts}
              onLayoutsChange={setLayouts}
              widgetMap={widgetMap}
            />
          ) : (
            <div className="grid grid-cols-12 gap-4">
              {viewItems.map((item) => (
                <section
                  key={item.i}
                  id={`widget-${item.i}`}
                  style={{
                    gridColumn: `span ${item.i === "command_orb" ? 6 : Math.min(12, Math.max(3, item.w))}`,
                  }}
                  className="min-w-0 rounded-sm border border-line bg-surface p-4 backdrop-blur-md"
                >
                  {widgetMap[item.i as keyof typeof widgetMap]}
                </section>
              ))}
            </div>
          )}
        </div>

        <ArtifactViewerModal
          artifact={selectedArtifact}
          onClose={() => setSelectedArtifact(null)}
          previewBase={
            activePlane === "owner_hq"
              ? "/api/owner/artifacts"
              : "/api/jarvis/artifacts"
          }
        />
        <VaultSkillEditorDrawer
          open={vaultEditorOpen}
          onClose={() => setVaultEditorOpen(false)}
        />
        <ActiveJobsDock jobs={orbJobs} onSelectArtifact={openArtifactById} />
      </div>
    </CommandCenterUiBusProvider>
  );
}

function MobileAccordionStack({
  layouts,
  widgetMap,
}: {
  layouts: Record<string, unknown>;
  widgetMap: Record<string, React.ReactNode>;
}) {
  const enabled = (layouts.enabledWidgets as string[] | undefined) ?? [];
  const order = [
    "command_orb",
    "skills_deck",
    "calendar_clocks",
    "inbox_triage",
    "routines_board",
    "today_pulse",
    "micro_apps",
  ];
  return (
    <div className="space-y-3">
      {order.map((id) =>
        enabled.includes(id) ? (
          <details
            key={id}
            className="cd-surface rounded-sm border border-line bg-surface p-3"
            open={id === "command_orb" || id === "skills_deck"}
          >
            <summary className="cursor-pointer text-xs tracking-wide uppercase">
              {id.replace(/_/g, " ")}
            </summary>
            <div className="mt-3">{widgetMap[id]}</div>
          </details>
        ) : null,
      )}
    </div>
  );
}
