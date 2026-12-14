/**
 * @file brain-page-client.tsx
 * @description Main client entry for /admin/brain — Neural Sphere Workspace.
 *              Replaces BrainDashboard with monochrome neural sphere + tabbed workspace.
 *
 * @responsibilities
 * - Fetch initial brain data (memories, profile, rules, training artifact)
 * - Render neural sphere (Three.js) in left panel
 * - Render BrainWorkspace (6 tabs) in right panel
 * - Handle search query filtering for sphere
 * - Coordinate pipeline animations between retrieve tab and sphere
 * - Respect prefers-reduced-motion
 *
 * @dependencies
 * - react: useState, useEffect, useMemo, useCallback
 * - next/dynamic: Client-only loading for NeuralSphere
 * - lucide-react: Search, Sparkles, Plus, Trash2, X, RotateCcw, Maximize2, Minimize2
 * - src/components/admin/page-header.tsx
 * - src/components/admin/brain/neural-sphere.tsx
 * - src/components/admin/brain/brain-workspace.tsx
 * - src/components/admin/brain/knowledge-graph.tsx: buildKnowledgeGraphData (for stats)
 * - src/components/admin/system-reset-modal.tsx
 * - src/server/actions/jarvis.actions.ts: getBrainInitialDataAction
 * - src/server/jarvis/default-persona.ts
 *
 * @usedBy
 * - src/app/admin/(dashboard)/brain/page.tsx
 *
 * @author Divyesh
 * @created 2026-12-14
 */

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Search,
  Sparkles,
  Trash2,
  RotateCcw,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { PageHeader } from "@/components/admin/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { getBrainInitialDataAction } from "@/server/actions/jarvis.actions";
import { getPendingProposalsAction } from "@/server/actions/jarvis-phase2.actions";
import type { ChatMessageRecord } from "@/server/jarvis/chat-service";
import type { KnowledgeMemoryItem } from "@/server/jarvis/memory-repository";
import type { PersonaConfigItem } from "@/server/jarvis/persona-repository";
import type { UserProfileSnapshot } from "@/server/jarvis/profile-repository";
import type { JarvisProposalRecord } from "@/server/jarvis/proposal-repository";
import type { SystemResetReceipt } from "@/server/jarvis/system-reset-service";
import {
  DEFAULT_JARVIS_PERSONA_PROMPT,
  DEFAULT_JARVIS_PERSONA_SUMMARY,
  DEFAULT_JARVIS_PERSONA_VERSION,
} from "@/server/jarvis/default-persona";
import { buildKnowledgeGraphData } from "./knowledge-graph";
import { NeuralSphere } from "./neural-sphere";
import { BrainWorkspace } from "./brain-workspace";
import { SystemResetModal } from "@/components/admin/system-reset-modal";

const EMPTY_PROFILE: UserProfileSnapshot = {
  goals: [],
  habits: [],
  scheduleWindows: [],
  isEmpty: true,
  missingSlots: [],
};

interface BrainPageClientProps {
  initialActivePersona: PersonaConfigItem;
  initialPersonaHistory: PersonaConfigItem[];
  initialMemories: KnowledgeMemoryItem[];
  initialMessages: ChatMessageRecord[];
  initialProfile?: UserProfileSnapshot;
  initialTrainingArtifact: {
    id: string;
    version: number;
    dossierB2Key: string | null;
    sftB2Key: string | null;
    dpoB2Key: string | null;
    dossierTokenCount: number;
    sftExampleCount: number;
    dpoPairCount: number;
    dossierText: string;
    createdAt: string;
  } | null;
  initialB2Configured: boolean;
}

export function BrainPageClient({
  initialActivePersona,
  initialPersonaHistory,
  initialMemories,
  initialMessages,
  initialProfile = EMPTY_PROFILE,
  initialTrainingArtifact,
  initialB2Configured,
}: BrainPageClientProps) {
  const [_activePersona, setActivePersona] =
    useState<PersonaConfigItem>(initialActivePersona);
  const [personaHistory, setPersonaHistory] = useState<PersonaConfigItem[]>(
    initialPersonaHistory,
  );
  const [memories, setMemories] =
    useState<KnowledgeMemoryItem[]>(initialMemories);
  const [_messages, setMessages] =
    useState<ChatMessageRecord[]>(initialMessages);
  const [profile, setProfile] = useState<UserProfileSnapshot>(initialProfile);
  const [trainingArtifact, setTrainingArtifact] = useState(
    initialTrainingArtifact,
  );
  const [b2Configured, setB2Configured] = useState(initialB2Configured);
  const [pendingProposals, setPendingProposals] = useState<
    JarvisProposalRecord[]
  >([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(
    typeof window !== "undefined"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );

  // Pipeline animation state
  const [pipelineStages, setPipelineStages] = useState<
    Array<{ name: string; color: string }>
  >([]);
  const [activePipelineStage, setActivePipelineStage] = useState(-1);
  const [pipelineProgress, setPipelineProgress] = useState<
    Record<number, number>
  >({});

  // Check reduced motion preference
  useEffect(() => {
    const mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const handler = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mediaQuery.addEventListener("change", handler);
    return () => mediaQuery.removeEventListener("change", handler);
  }, []);

  // Fetch pending proposals on mount
  useEffect(() => {
    getPendingProposalsAction().then((res) => {
      if (res.success && res.proposals) setPendingProposals(res.proposals);
    });
  }, []);

  const graphStats = useMemo(
    () => buildKnowledgeGraphData(memories, profile, searchQuery, []),
    [memories, profile, searchQuery],
  );

  const refreshBrainData = useCallback(async () => {
    const res = await getBrainInitialDataAction();
    if (res.success && res.data) {
      setActivePersona(res.data.activePersona);
      setPersonaHistory(res.data.personaHistory);
      setMemories(res.data.memories);
      setMessages(res.data.messages);
      setProfile(res.data.profile ?? EMPTY_PROFILE);

      // Fetch extended data
      const prisma = (await import("@/server/db/prisma")).getPrisma();
      const { listPersonaRules } =
        await import("@/server/jarvis/persona-rules-repository");
      const { isB2Configured } =
        await import("@/server/jarvis/storage/b2-client");

      const [_extendedRows, _ruleRows, latestArtifact, b2Config] =
        await Promise.all([
          prisma.knowledgeEmbedding
            .findMany({
              orderBy: { createdAt: "desc" },
              take: 150,
              select: {
                id: true,
                title: true,
                content: true,
                category: true,
                sourceType: true,
                sourceRef: true,
                isPublic: true,
                isActive: true,
                supersededById: true,
                createdAt: true,
              },
            })
            .catch(() => []),
          listPersonaRules().catch(() => []),
          prisma.trainingArtifact
            .findFirst({
              where: { isLatest: true },
              orderBy: { version: "desc" },
            })
            .catch(() => null),
          isB2Configured().catch(() => false),
        ]);

      // Note: We don't update memories from extendedRows here to avoid flicker
      // The workspace tabs fetch fresh data on their own
      if (latestArtifact) {
        setTrainingArtifact({
          id: latestArtifact.id,
          version: latestArtifact.version,
          dossierB2Key: latestArtifact.dossierB2Key,
          sftB2Key: latestArtifact.sftB2Key,
          dpoB2Key: latestArtifact.dpoB2Key,
          dossierTokenCount: latestArtifact.dossierTokenCount,
          sftExampleCount: latestArtifact.sftExampleCount,
          dpoPairCount: latestArtifact.dpoPairCount,
          dossierText: latestArtifact.dossierText,
          createdAt: latestArtifact.createdAt.toISOString(),
        });
      }
      setB2Configured(b2Config);
    }
  }, []);

  const _handlePersonaUpdated = useCallback(
    (updatedActive: PersonaConfigItem, updatedHistory: PersonaConfigItem[]) => {
      setActivePersona(updatedActive);
      setPersonaHistory(updatedHistory);
    },
    [],
  );

  const _handleMemoriesUpdated = useCallback(
    (updatedMemories: KnowledgeMemoryItem[]) => {
      setMemories(updatedMemories);
    },
    [],
  );

  const handleResetComplete = useCallback((receipt: SystemResetReceipt) => {
    const wiped = new Set(receipt.categories);
    if (wiped.has("chat_proposals")) {
      setMessages([]);
      setPendingProposals([]);
    }
    if (wiped.has("persona_rules")) {
      const seeded: PersonaConfigItem = {
        id: "reset-persona-v1",
        version: DEFAULT_JARVIS_PERSONA_VERSION,
        systemPrompt: DEFAULT_JARVIS_PERSONA_PROMPT,
        changeSummary: DEFAULT_JARVIS_PERSONA_SUMMARY,
        isActive: true,
        createdAt: new Date(),
      };
      setActivePersona(seeded);
      setPersonaHistory([seeded]);
    }
    if (wiped.has("brain_memory")) {
      setMemories([]);
    }
    if (wiped.has("training_feedback")) {
      setTrainingArtifact(null);
    }
    if (
      wiped.has("areas_goals_projects") ||
      wiped.has("habits") ||
      wiped.has("schedules_alerts")
    ) {
      setProfile(EMPTY_PROFILE);
    }
  }, []);

  // Neural sphere callbacks
  const handlePipelineStart = useCallback(
    (stages: Array<{ name: string; color: string }>) => {
      setPipelineStages(stages);
      setActivePipelineStage(0);
      setPipelineProgress({});
    },
    [],
  );

  const handlePipelineProgress = useCallback(
    (stageIndex: number, _particleIndices: number[]) => {
      setActivePipelineStage(stageIndex);
      setPipelineProgress((prev) => ({ ...prev, [stageIndex]: 100 }));
    },
    [],
  );

  const handlePipelineComplete = useCallback(
    (_keptIndices: number[]) => {
      setActivePipelineStage(pipelineStages.length);
      setPipelineProgress((prev) => {
        const next = { ...prev };
        pipelineStages.forEach((_, i) => {
          next[i] = 100;
        });
        return next;
      });
      // Reset after delay
      setTimeout(() => {
        setPipelineStages([]);
        setActivePipelineStage(-1);
        setPipelineProgress({});
      }, 2000);
    },
    [pipelineStages],
  );

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <PageHeader
        eyebrow="SYSTEMS"
        title="Brain"
        description="Neural memory map — hybrid RAG retrieval, ingestion studio, living training vault, and failure triage."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => setSidebarCollapsed((v) => !v)}
              className={cn(
                "rounded-lg border font-mono text-xs",
                sidebarCollapsed
                  ? "border-line-strong bg-ink/10 text-ink"
                  : "border-line bg-surface hover:border-ink/40",
              )}
            >
              {sidebarCollapsed ? (
                <>
                  <Maximize2 className="mr-1.5 size-3.5" />
                  Show Workspace
                </>
              ) : (
                <>
                  <Minimize2 className="mr-1.5 size-3.5" />
                  Hide Workspace
                </>
              )}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setSearchQuery("");
                // Trigger a test retrieval to show pipeline
              }}
              className="rounded-lg border border-line bg-surface font-mono text-xs hover:border-arc/60"
            >
              <RotateCcw className="mr-1.5 size-3.5" />
              Rebuild Routers
            </Button>
            <Button
              type="button"
              size="sm"
              data-testid="brain-open-system-reset"
              onClick={() => setResetModalOpen(true)}
              className="rounded-lg border border-danger/40 bg-danger/10 font-mono text-xs text-danger hover:bg-danger/20"
            >
              <Trash2 className="mr-1.5 size-3.5" />
              Reset Data
            </Button>
          </div>
        }
      />

      {/* Metadata Chips + Search */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Badge className="border-line bg-surface/80 px-3 py-1 font-mono text-xs text-ink">
            {memories.length} Knowledge Chunks
          </Badge>
          <Badge className="border-line bg-surface/80 px-3 py-1 font-mono text-xs text-ink">
            {personaHistory.length} Persona Versions
          </Badge>
          <Badge className="border-line bg-surface/80 px-3 py-1 font-mono text-xs text-arc">
            {graphStats.totalNodes} Graph Nodes
          </Badge>
          {pendingProposals.length > 0 && (
            <a href="/admin/chat">
              <Badge className="border-line-strong bg-cd-surface-2 px-3 py-1 font-mono text-xs transition-colors hover:bg-white/10">
                {pendingProposals.length} Pending Proposal
                {pendingProposals.length === 1 ? "" : "s"} →
              </Badge>
            </a>
          )}
        </div>

        <div className="relative w-full lg:w-72">
          <label htmlFor="brain-graph-search" className="sr-only">
            Filter neural sphere by topic or keyword
          </label>
          <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-mute" />
          <Input
            id="brain-graph-search"
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter nodes by topic or keyword…"
            className="h-9 rounded-lg border-line bg-surface/80 pl-8 font-mono text-xs"
          />
        </div>
      </div>

      {/* Pipeline Visualization (when active) */}
      {pipelineStages.length > 0 && (
        <Card className="border-line bg-cd-surface/60 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-display text-sm font-bold tracking-wide text-ink uppercase">
              Retrieval Pipeline
            </h3>
            <span className="font-mono text-2xs text-mute">Live</span>
          </div>
          <div className="space-y-2">
            {pipelineStages.map((stage, idx) => {
              const isComplete = idx < activePipelineStage;
              const isActive = idx === activePipelineStage;
              const progress = pipelineProgress[idx] ?? (isComplete ? 100 : 0);

              return (
                <div
                  key={idx}
                  className={cn(
                    "pl relative transition-opacity",
                    isComplete || isActive ? "opacity-100" : "opacity-50",
                  )}
                >
                  <div className="mb-1 flex items-center gap-2">
                    <span
                      className={cn(
                        "size-2 shrink-0 rounded-full border",
                        isComplete
                          ? "border-ink bg-ink"
                          : isActive
                            ? "animate-pulse border-ink"
                            : "border-line bg-transparent",
                      )}
                    />
                    <span className="font-mono text-xs text-ink">
                      {stage.name}
                    </span>
                  </div>
                  <div className="ml-5 h-1.5 overflow-hidden rounded-full bg-line">
                    <div
                      className="h-full transition-all duration-300 ease-out"
                      style={{
                        width: `${progress}%`,
                        backgroundColor: stage.color,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {/* Main Layout: Neural Sphere + Workspace */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Neural Sphere Panel */}
        <div
          className={cn(
            "space-y-4",
            sidebarCollapsed ? "xl:col-span-12" : "xl:col-span-7",
          )}
        >
          <Card className="relative space-y-3 rounded-xl border-line bg-surface/75 p-4">
            {/* Legend Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-2xs">
              <div className="flex flex-wrap items-center gap-3.5">
                <span className="inline-flex items-center gap-1.5 text-ink-soft">
                  <span className="size-2 rounded-full bg-emerald-400" />
                  Goals ({profile.goals.length})
                </span>
                <span className="inline-flex items-center gap-1.5 text-ink-soft">
                  <span className="size-2 rounded-full bg-cyan-400" />
                  Habits ({profile.habits.length})
                </span>
                <span className="inline-flex items-center gap-1.5 text-ink-soft">
                  <span className="size-2 rounded-full bg-ink" />
                  Memories
                </span>
                <span className="inline-flex items-center gap-1.5 text-ink-soft">
                  <span className="size-2 rounded-full bg-red" />
                  Career &amp; Finance
                </span>
                <span className="inline-flex items-center gap-1.5 text-ink-soft">
                  <span className="size-2 rounded-full bg-slate-300" />
                  Routines
                </span>
                <span className="inline-flex items-center gap-1.5 text-ink-soft">
                  <span className="size-2 rounded-full bg-ink" />
                  Rules
                </span>
                <span className="inline-flex items-center gap-1.5 text-ink-soft">
                  <span className="size-2 rounded-full bg-teal-300" />
                  Channels
                </span>
              </div>
              <span className="text-mute">
                Drag to rotate · Click particle to inspect · Scroll to zoom
              </span>
            </div>

            {/* Neural Sphere Canvas */}
            <div className="relative min-h-[500px]">
              <NeuralSphere
                memories={memories}
                profile={profile}
                rules={[]}
                searchQuery={searchQuery}
                onParticleClick={(memory) => {
                  // Switch to retrieve tab via workspace
                  window.dispatchEvent(
                    new CustomEvent("brain:particle-select", {
                      detail: { memoryId: memory.id },
                    }),
                  );
                }}
                onPipelineStart={handlePipelineStart}
                onPipelineProgress={handlePipelineProgress}
                onPipelineComplete={handlePipelineComplete}
                reducedMotion={reducedMotion}
              />
            </div>
          </Card>
        </div>

        {/* Workspace Panel */}
        {!sidebarCollapsed && (
          <BrainWorkspace
            key={memories.length} // Remount when memories change to refresh data
            memories={memories}
            _profile={profile}
            rules={[]}
            trainingArtifact={trainingArtifact}
            b2Configured={b2Configured}
            onRefresh={refreshBrainData}
          />
        )}

        {sidebarCollapsed && (
          <Button
            type="button"
            onClick={() => setSidebarCollapsed(false)}
            className="border-line-strong justify-self-center border bg-ink/10 px-4 py-2 font-mono text-xs text-ink xl:col-span-12"
          >
            <Sparkles className="mr-1.5 size-3.5" />
            Show Workspace
          </Button>
        )}
      </div>

      <SystemResetModal
        open={resetModalOpen}
        onClose={() => setResetModalOpen(false)}
        onResetComplete={handleResetComplete}
      />
    </div>
  );
}
