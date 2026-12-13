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
import { ResponsiveGridLayout, type Layout } from "react-grid-layout/react";
import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import { TodayClient } from "@/components/admin/today/TodayClient";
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
import { useJobOrbStream } from "@/hooks/use-job-orb-stream";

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
  const [artifactFilter, setArtifactFilter] = useState("");
  const [artifactType, setArtifactType] = useState("All");
  const [selectedArtifact, setSelectedArtifact] = useState<ArtifactCard | null>(
    null,
  );
  const [showLegacyToday, setShowLegacyToday] = useState(false);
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

  const onLayoutChange = useCallback(
    (current: Layout) => {
      if (!editable) return;
      setLayouts((prev) => ({ ...prev, lg: [...current] }));
    },
    [editable],
  );

  const gridLayouts = useMemo(
    () => ({
      lg: (layouts.lg as Layout) ?? [],
      md: (layouts.md as Layout) ?? [],
      sm: (layouts.sm as Layout) ?? [],
    }),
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

  const artifactPills =
    activePlane === "owner_hq"
      ? ["All", "Fleet", "Storage", "MRR", "Audit", "Report"]
      : ["All", "HTML", "Report", "Prep Kit", "Dossier", "Vault"];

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
          onOpenVaultEditor={
            activePlane === "tenant"
              ? () => setVaultEditorOpen(true)
              : undefined
          }
        />
      ),
      calendar_clocks: (
        <CalendarClockWidget zones={initial.dashboardTimezones ?? []} />
      ),
      tenant_funnel: (
        <TenantFunnelWidget
          funnel={initial.tenantFunnel as Record<string, unknown>}
        />
      ),
      command_orb: (
        <CommandOrbStage
          artifacts={initial.artifacts}
          artifactFilter={artifactFilter}
          artifactTypeFilter={artifactType}
          onSelectArtifact={setSelectedArtifact}
          orbJobs={orbJobs}
          globeVisualState={orbJobs.length ? "thinking" : "idle"}
        />
      ),
      inbox_triage: (
        <InboxTriageWidget
          items={(initial.inboxTriage ?? []) as Array<Record<string, string>>}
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
  }, [initial, artifactFilter, artifactType, activePlane, orbJobs]);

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
          <div className="hidden flex-col items-center gap-1 md:flex">
            <RuntimeModePill
              value={runtimePreset}
              onChange={setRuntimePreset}
              allowCode={activePlane !== "tenant"}
            />
            <input
              type="search"
              placeholder="Filter artifacts…"
              className="max-w-xs rounded-sm border border-line bg-bg px-2 py-1 font-mono text-xs text-ink"
              value={artifactFilter}
              onChange={(e) => setArtifactFilter(e.target.value)}
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="rounded-sm border border-line px-2 py-1 font-mono text-xs text-ink-soft hover:text-ink"
              onClick={() => setShowLegacyToday((v) => !v)}
            >
              Today
            </button>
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
              Open chat
            </Link>
            {activePlane === "owner_hq" ? <OwnerTerminalDrawer /> : null}
          </div>
        </header>

        {showLegacyToday && initial.todayPulse ? (
          <TodayClient
            initialSummary={initial.todayPulse}
            initialError={null}
          />
        ) : null}

        <div className="flex flex-wrap gap-2 px-1">
          {artifactPills.map((pill) => (
            <button
              key={pill}
              type="button"
              className={`rounded-sm border px-2 py-1 text-3xs tracking-wide uppercase ${
                artifactType === pill
                  ? "border-ink text-ink"
                  : "border-line text-ink-soft"
              }`}
              onClick={() => setArtifactType(pill)}
            >
              {pill}
            </button>
          ))}
        </div>

        <div ref={containerRef} className="min-h-0 flex-1">
          {isMobile ? (
            <MobileAccordionStack layouts={layouts} widgetMap={widgetMap} />
          ) : (
            <ResponsiveGridLayout
              width={width}
              breakpoints={{ lg: 1280, md: 1024, sm: 640 }}
              cols={{ lg: 12, md: 12, sm: 12 }}
              rowHeight={28}
              margin={[8, 8] as [number, number]}
              layouts={gridLayouts}
              onLayoutChange={onLayoutChange}
              dragConfig={{ enabled: editable }}
              resizeConfig={{ enabled: editable }}
            >
              {((layouts.lg as Array<{ i: string }>) ?? []).map((item) => (
                <div
                  key={item.i}
                  className="overflow-hidden rounded-sm border border-line bg-surface p-3"
                >
                  {widgetMap[item.i as keyof typeof widgetMap]}
                </div>
              ))}
            </ResponsiveGridLayout>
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
