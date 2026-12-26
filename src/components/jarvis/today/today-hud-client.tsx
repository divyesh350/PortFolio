"use client";
import { ApprovalEditor } from "@/components/jarvis/approvals/approval-editor";
import { ProposalPreview } from "@/components/jarvis/proposal-preview";
import { ConnectedToolsPanel } from "@/components/jarvis/today/connected-tools-panel";
import { NeuralCoreCanvas } from "@/components/jarvis/today/neural-core-canvas";
import { cn } from "@/lib/cn";
import { Check, X } from "lucide-react";
import Link from "next/link";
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
    decisionBusy,
    handleBatchApproveAll,
    handleDecideProposal,
    events,
    inspector,
    onActivity,
    brainActivity,
    openBrainActivity,
    skillResult,
    closeSkill,
    voice,
  } = workspace;
  return (
    <div
      data-phase={phase}
      data-workers={workers}
      data-pane={mobilePane}
      className="ja-hud relative h-dvh w-full overflow-hidden bg-cd-bg text-cd-text"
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
      {/* Top Center Header & Status Chip */}
      <HeaderPanel {...workspace} />

      {/* Left Floating Rail */}
      <OverviewPanel {...workspace} />

      {/* Right Floating Rail */}
      <aside
        className={cn(
          "absolute inset-y-4 right-4 z-20 w-79 flex-col gap-2.5 overflow-y-auto",
          mobilePane === "right"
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
        {(snapshot?.pendingProposals?.length ?? 0) > 0 ? (
          <section className="border-cd-warn/40 rounded-xl border bg-cd-surface/85 p-3 backdrop-blur-md">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-cd-warn font-mono text-3xs tracking-label uppercase">
                Approvals required ({snapshot?.pendingProposals.length})
              </span>
              {(snapshot?.pendingProposals.length ?? 0) > 1 &&
              !snapshot?.pendingProposals.some((p) =>
                [
                  "browser_apply_submit",
                  "gmail_send",
                  "workspace_write",
                ].includes(p.kind),
              ) ? (
                <button
                  type="button"
                  disabled={decisionBusy}
                  onClick={() => void handleBatchApproveAll()}
                  className="rounded-sm bg-cd-btn-bg px-2 py-0.5 font-mono text-3xs font-semibold text-cd-btn-ink uppercase"
                >
                  Approve all
                </button>
              ) : null}
            </div>
            <div className="max-h-28 space-y-1.5 overflow-y-auto">
              {snapshot?.pendingProposals.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-cd-line bg-cd-bg/60 px-2.5 py-1.5 text-xs"
                >
                  <div className="min-w-0 wrap-anywhere text-cd-text">
                    {p.summary}
                    <ProposalPreview payload={p.payload} />
                    <ApprovalEditor proposalId={p.id} payload={p.payload} />
                  </div>
                  {p.kind === "browser_apply_submit" ? (
                    <Link href="/browser" className="shrink-0 underline">
                      Review form
                    </Link>
                  ) : (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={decisionBusy}
                        aria-label={`Approve ${p.summary}`}
                        onClick={() =>
                          void handleDecideProposal(p.id, "approve")
                        }
                        className="rounded-sm bg-cd-btn-bg px-2 py-0.5 font-mono text-3xs font-semibold text-cd-btn-ink uppercase"
                      >
                        <Check className="inline size-3" />
                      </button>
                      <button
                        type="button"
                        disabled={decisionBusy}
                        aria-label={`Reject ${p.summary}`}
                        onClick={() =>
                          void handleDecideProposal(p.id, "reject")
                        }
                        className="rounded-sm border border-cd-line px-1.5 py-0.5 font-mono text-3xs text-cd-muted uppercase hover:text-cd-bad"
                      >
                        <X className="inline size-3" />
                      </button>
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
        <ConnectedToolsPanel
          connectors={snapshot?.tools.connectors ?? []}
          activeToolIds={activeToolIds}
          recentEvents={events}
          selectedToolId={inspector.kind === "tool" ? inspector.tool.id : null}
          onSelectTool={(tool) => {
            setInspector({ kind: "tool", tool });
            coreRef.current?.pulseRegion(tool.regionId, null, 2000);
          }}
        />
      </aside>

      <ExecutionConsole onActivity={onActivity}>
        {/* Glass-box Trace · SSE */}
        <TracePanel {...workspace} />
      </ExecutionConsole>
      {/* Bottom Center Command Dock */}
      <CommandPanel {...workspace} />
    </div>
  );
}
