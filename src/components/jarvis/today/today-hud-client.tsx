"use client";

import { SpatialImmersiveWorkspace } from "@/components/jarvis/spatial/spatial-shell";
import { ApprovalEditor } from "@/components/jarvis/approvals/approval-editor";
import { ProposalPreview } from "@/components/jarvis/proposal-preview";
import { ConnectedToolsPanel } from "@/components/jarvis/today/connected-tools-panel";
import { NeuralCoreCanvas } from "@/components/jarvis/today/neural-core-canvas";
import type { PendingProposalDto } from "@/components/jarvis/types";
import { cn } from "@/lib/cn";
import { registerClientResetListener } from "@/lib/jarvis/client-reset";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ExecutionConsole } from "../agent-inbox";
import "./command.css";
import { DEFAULT_REGION } from "./today-model";
import { AppOrbit } from "./workspace";

import ActivityPanel from "./activity-panel";
import { BrainActivityTags } from "./brain-activity-tags";
import CommandPanel from "./command-panel";
import HeaderPanel from "./header-panel";
import InspectorPanel from "./inspector-panel";
import OverviewPanel from "./overview-panel";
import { SkillDocumentOverlay } from "./skill-document-overlay";
import TracePanel from "./trace-panel";
import { useTodayWorkspace } from "./use-today-workspace";
export function TodayHudClient() {
  const workspace = useTodayWorkspace();
  const {
    phase,
    workers,
    mobilePane,
    coreRef,
    apps,
    snapshot,
    todayError,
    selectedRegionId,
    activeToolIds,
    activeOrbitIds,
    subscribeSignals,
    setInspector,
    toggleVoice,
    decisionError,
    events,
    inspector,
    onActivity,
    brainActivity,
    openBrainActivity,
    skillResult,
    closeSkill,
    voice,
  } = workspace;
  const [coreExpanded, setCoreExpanded] = useState(false);
  const pendingApprovals = snapshot?.pendingProposals ?? [];
  const [approvedReceipts, setApprovedReceipts] = useState<
    PendingProposalDto[]
  >([]);
  useEffect(
    () => registerClientResetListener(() => setApprovedReceipts([])),
    [],
  );
  const reviewProposals = [
    ...pendingApprovals,
    ...approvedReceipts.filter(
      (item) => !pendingApprovals.some((pending) => pending.id === item.id),
    ),
  ];
  return (
    <SpatialImmersiveWorkspace title="Today">
      <div
        data-phase={phase}
        data-workers={workers}
        data-pane={mobilePane}
        className="jv-hud-stage ja-hud relative h-dvh w-full overflow-hidden bg-cd-bg text-cd-text"
      >
        {/* Interactive 3D Point-Cloud Neural Core Canvas */}
        <NeuralCoreCanvas
          ref={coreRef}
          orbitItems={apps ? [] : (snapshot?.orbitItems ?? [])}
          selectedRegionId={selectedRegionId}
          activeToolIds={activeToolIds}
          activeOrbitIds={activeOrbitIds}
          subscribeSignals={subscribeSignals}
          onSelectRegion={(region) => setInspector({ kind: "region", region })}
          onClickCoreOrb={toggleVoice}
          onSelectOrbitLoom={(loom) => {
            if (loom) {
              setInspector({ kind: "loom", loom });
            } else {
              setInspector({ kind: "region", region: DEFAULT_REGION });
            }
          }}
        />

        {todayError ? (
          <p
            role="alert"
            className="absolute top-16 left-1/2 z-30 -translate-x-1/2 rounded-md border border-cd-line bg-cd-surface px-3 py-1.5 text-xs text-cd-text"
          >
            {todayError}
          </p>
        ) : null}
        {apps && <AppOrbit />}
        <BrainActivityTags tags={brainActivity} onSelect={openBrainActivity} />
        {skillResult ? (
          <SkillDocumentOverlay
            title={skillResult.title}
            text={skillResult.text}
            running={skillResult.running}
            canSpeak={voice.voiceState === "idle"}
            onSpeak={() => void voice.speakText(skillResult.text)}
            onStopSpeak={voice.stopPlayback}
            onClose={closeSkill}
          />
        ) : null}
        <button
          type="button"
          aria-pressed={coreExpanded}
          aria-label={
            coreExpanded ? "Restore dashboard panels" : "Expand Neural Core"
          }
          onClick={() => setCoreExpanded((prev) => !prev)}
          className="absolute right-4 bottom-4 z-30 hidden rounded-md border border-cd-line bg-cd-surface/85 px-2.5 py-1 font-mono text-3xs tracking-label text-cd-text uppercase backdrop-blur-md transition-colors hover:border-cd-text lg:inline-flex"
        >
          {coreExpanded ? "Show panels" : "Expand core"}
        </button>

        {/* Top Center Header & Status Chip */}
        <HeaderPanel {...workspace} />

        {/* Left Floating Rail */}
        {!coreExpanded && <OverviewPanel {...workspace} />}

        {/* Right Floating Rail */}
        <aside
          className={cn(
            "jv-hud-right absolute inset-y-4 right-4 z-20 w-79 flex-col gap-2.5 overflow-y-auto",
            coreExpanded
              ? "hidden"
              : mobilePane === "right"
                ? "top-36 bottom-28 left-4 flex w-auto lg:inset-y-4 lg:left-auto lg:w-79"
                : "hidden lg:flex",
          )}
        >
          {decisionError && (
            <p role="alert" className="text-sm text-cd-muted">
              {decisionError}
            </p>
          )}
          {/* Pending Approvals Banner (when any exist) */}
          {reviewProposals.length > 0 ? (
            <section className="rounded-xl border border-cd-warn/40 bg-cd-surface/85 p-3 backdrop-blur-md">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-mono text-3xs tracking-label text-cd-warn uppercase">
                  Approvals required ({pendingApprovals.length})
                </span>
              </div>
              <div className="max-h-[min(70vh,32rem)] space-y-1.5 overflow-y-auto">
                {reviewProposals.map((p) => (
                  <div
                    key={p.id}
                    className="flex flex-col gap-2 rounded-lg border border-cd-line bg-cd-bg/60 px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0 wrap-anywhere text-cd-text">
                      {p.summary}
                      <ProposalPreview payload={p.payload} />
                      <ApprovalEditor
                        proposalId={p.id}
                        payload={p.payload}
                        onResolved={(status) => {
                          if (status === "approved") {
                            setApprovedReceipts((prev) =>
                              prev.some((item) => item.id === p.id)
                                ? prev
                                : [...prev, p],
                            );
                            return;
                          }
                          setApprovedReceipts((prev) =>
                            prev.filter((item) => item.id !== p.id),
                          );
                        }}
                      />
                    </div>
                    {p.kind === "browser_apply_submit" ? (
                      <Link href="/browser" className="shrink-0 underline">
                        Review form
                      </Link>
                    ) : (
                      <div className="flex shrink-0 items-center gap-1">
                        {/* editorOwnsDecision: the shared editor binds revision before approve. */}
                        <span className="sr-only">editorOwnsDecision</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {/* Gmail Attention Monitor */}
          <ActivityPanel {...workspace} />
          {/* Dynamic Inspector Box */}
          <InspectorPanel {...workspace} />

          {/* Connected Tools Matrix */}
          <details className="rounded-xl border border-cd-line bg-cd-surface/90 p-3">
            <summary className="cursor-pointer text-xs">
              Connected tools
            </summary>
            <ConnectedToolsPanel
              connectors={snapshot?.tools.connectors ?? []}
              activeToolIds={activeToolIds}
              recentEvents={events}
              selectedToolId={
                inspector.kind === "tool" ? inspector.tool.id : null
              }
              onSelectTool={(tool) => {
                setInspector({ kind: "tool", tool });
                coreRef.current?.pulseRegion(tool.regionId, null, 2000);
              }}
            />
          </details>
        </aside>

        <ExecutionConsole onActivity={onActivity}>
          {/* Glass-box Trace · SSE */}
          <TracePanel {...workspace} />
        </ExecutionConsole>
        {/* Bottom Center Command Dock */}
        <CommandPanel {...workspace} />
      </div>
    </SpatialImmersiveWorkspace>
  );
}
