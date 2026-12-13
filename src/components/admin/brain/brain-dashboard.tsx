/**
 * @file brain-dashboard.tsx
 * @description Main client container for /admin/brain ("Everything your agent knows").
 *              Opens directly on an inline SVG radial knowledge graph with a corner
 *              client-only GLTF particle globe, search filtering, legend, and an
 *              on-demand inspector side panel for Persona, Memory CRUD, Profile Goals/Habits,
 *              and Live Test Chat, plus the docked VoiceOrb.
 *
 * @responsibilities
 * - Render header chips (knowledge docs, persona versions, total graph nodes) and search bar.
 * - Render the radial SVG KnowledgeGraph centered on active PersonaConfig.
 * - Mount the client-only ParticleGlobe (loads /models/particles-globe.gltf via next/dynamic ssr: false).
 * - Open an accessible inspector panel when a graph node is clicked (Persona, Memory, Goals, Habits, or Test Chat).
 * - Sync activePersona and memories live across graph and inspector mutations.
 *
 * @dependencies
 * - next/dynamic: Client-only loading for ParticleGlobe and VoiceOrb
 * - src/components/admin/page-header.tsx
 * - src/components/admin/brain/knowledge-graph.tsx
 * - src/components/admin/brain/persona-manager.tsx
 * - src/components/admin/brain/memory-inspector.tsx
 * - src/components/admin/brain/test-chat.tsx
 *
 * @usedBy
 * - src/app/admin/(dashboard)/brain/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { MessageSquare, Plus, Search, Sparkles, Trash2, X } from "lucide-react";
import { PageHeader } from "@/components/admin/page-header";
import { ADMIN_NOTIFICATIONS_UPDATED_EVENT } from "@/components/admin/notifications/notification-center";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { getUserProfileSnapshotAction } from "@/server/actions/jarvis.actions";
import { getPendingProposalsAction } from "@/server/actions/jarvis-phase2.actions";
import type { ChatMessageRecord } from "@/server/jarvis/chat-service";
import type { KnowledgeMemoryItem } from "@/server/jarvis/memory-repository";
import type { PersonaConfigItem } from "@/server/jarvis/persona-repository";
import type { UserProfileSnapshot } from "@/server/jarvis/profile-repository";
import type { JarvisProposalRecord } from "@/server/jarvis/proposal-repository";
import {
  buildKnowledgeGraphData,
  KnowledgeGraph,
  type SelectedGraphNode,
} from "./knowledge-graph";
import {
  KnowledgeUploader,
  type BrainKnowledgeEntry,
  type BrainPersonaRuleEntry,
} from "./knowledge-uploader";
import { MemoryInspector } from "./memory-inspector";
import { PersonaManager } from "./persona-manager";
import { TestChat } from "./test-chat";
import {
  TrainingVaultCard,
  type SerializedTrainingArtifact,
} from "./training-vault-card";
import { FailuresInbox } from "./failures-inbox";
import { SystemResetModal } from "@/components/admin/system-reset-modal";
import {
  DEFAULT_JARVIS_PERSONA_PROMPT,
  DEFAULT_JARVIS_PERSONA_SUMMARY,
  DEFAULT_JARVIS_PERSONA_VERSION,
} from "@/server/jarvis/default-persona";
import type { SystemResetReceipt } from "@/server/jarvis/system-reset-service";

const ParticleGlobe = dynamic(
  () => import("./particle-globe").then((m) => m.ParticleGlobe),
  {
    ssr: false,
    loading: () => (
      <div className="flex size-full items-center justify-center font-mono text-3xs text-mute">
        Loading globe...
      </div>
    ),
  },
);

const VoiceOrb = dynamic(
  () => import("../jarvis/voice-orb").then((m) => m.VoiceOrb),
  { ssr: false },
);

interface BrainDashboardProps {
  initialActivePersona: PersonaConfigItem;
  initialPersonaHistory: PersonaConfigItem[];
  initialMemories: KnowledgeMemoryItem[];
  initialMessages: ChatMessageRecord[];
  initialProfile?: UserProfileSnapshot;
  initialBrainEntries?: BrainKnowledgeEntry[];
  initialRules?: BrainPersonaRuleEntry[];
  initialTrainingArtifact?: SerializedTrainingArtifact | null;
  initialB2Configured?: boolean;
}

type InspectorTab = "persona" | "memory" | "profile" | "chat";

const EMPTY_PROFILE: UserProfileSnapshot = {
  goals: [],
  habits: [],
  scheduleWindows: [],
  isEmpty: true,
  missingSlots: [],
};

export function BrainDashboard({
  initialActivePersona,
  initialPersonaHistory,
  initialMemories,
  initialMessages,
  initialProfile = EMPTY_PROFILE,
  initialBrainEntries = [],
  initialRules = [],
  initialTrainingArtifact = null,
  initialB2Configured = false,
}: BrainDashboardProps) {
  const [activePersona, setActivePersona] =
    useState<PersonaConfigItem>(initialActivePersona);
  const [personaHistory, setPersonaHistory] = useState<PersonaConfigItem[]>(
    initialPersonaHistory,
  );
  const [memories, setMemories] =
    useState<KnowledgeMemoryItem[]>(initialMemories);
  const [brainEntries, setBrainEntries] = useState<BrainKnowledgeEntry[]>(
    initialBrainEntries.length > 0
      ? initialBrainEntries
      : initialMemories.map((m) => ({
          id: m.id,
          title: null,
          content: m.content,
          category: m.category,
          sourceType: "chat",
          sourceRef: null,
          isPublic: false,
          isActive: m.isActive,
          supersededById: null,
          createdAt: m.createdAt.toISOString(),
        })),
  );
  const [rules, setRules] = useState<BrainPersonaRuleEntry[]>(initialRules);
  const [messages, setMessages] =
    useState<ChatMessageRecord[]>(initialMessages);
  const [profile, setProfile] = useState<UserProfileSnapshot>(initialProfile);
  const [pendingProposals, setPendingProposals] = useState<
    JarvisProposalRecord[]
  >([]);

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("memory");
  const [inspectorCategory, setInspectorCategory] = useState("all");
  const [focusedMemoryId, setFocusedMemoryId] = useState<string | null>(null);
  const [voiceOrbOpen, setVoiceOrbOpen] = useState(false);
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [trainingArtifact, setTrainingArtifact] =
    useState<SerializedTrainingArtifact | null>(initialTrainingArtifact);

  const graphStats = useMemo(
    () => buildKnowledgeGraphData(memories, profile, searchQuery, rules),
    [memories, profile, searchQuery, rules],
  );

  const refreshBrainIngestState = async () => {
    const res = await fetch("/api/admin/brain/ingest");
    if (!res.ok) return;
    const json = await res.json();
    if (Array.isArray(json.memories)) {
      setBrainEntries(json.memories);
      setMemories(
        json.memories.map((m: BrainKnowledgeEntry) => ({
          id: m.id,
          content: m.content,
          category: m.category,
          dimensions: 768,
          isActive: m.isActive,
          createdAt: new Date(m.createdAt),
        })),
      );
    }
    if (Array.isArray(json.rules)) {
      setRules(json.rules);
    }
  };

  const handlePersonaUpdated = (
    updatedActive: PersonaConfigItem,
    updatedHistory: PersonaConfigItem[],
  ) => {
    setActivePersona(updatedActive);
    setPersonaHistory(updatedHistory);
  };

  const handleMemoriesUpdated = (updatedMemories: KnowledgeMemoryItem[]) => {
    setMemories(updatedMemories);
    void refreshBrainIngestState().catch(() => {});
  };

  const handleSelectNode = (key: string, target: SelectedGraphNode) => {
    setSelectedKey(key);
    setInspectorOpen(true);

    switch (target.kind) {
      case "persona":
      case "rule":
        setInspectorTab("persona");
        setFocusedMemoryId(null);
        break;
      case "category":
        setInspectorTab("memory");
        setInspectorCategory(target.category);
        setFocusedMemoryId(null);
        break;
      case "memory":
        setInspectorTab("memory");
        setInspectorCategory(target.memory.category);
        setFocusedMemoryId(target.memory.id);
        break;
      case "goals":
      case "habits":
        setInspectorTab("profile");
        setFocusedMemoryId(null);
        break;
      case "channel":
        setInspectorTab("chat");
        setFocusedMemoryId(null);
        break;
    }
  };

  const latestAssistantReply =
    [...messages].reverse().find((m) => m.role === "assistant")?.content ?? "";

  const handleResetComplete = (receipt: SystemResetReceipt) => {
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
      setRules([]);
    }
    if (wiped.has("brain_memory")) {
      setMemories([]);
      setBrainEntries([]);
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
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="SYSTEMS"
        title="Brain"
        description="Everything your agent knows — active persona, semantic memories, goals, and habits."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setSelectedKey("persona");
                setInspectorTab("persona");
                setInspectorOpen(true);
              }}
              className="rounded-lg border-line bg-surface font-mono text-xs hover:border-ink/40"
            >
              <Sparkles className="size-3.5 text-ink" aria-hidden="true" />
              Persona v{activePersona.version}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setSelectedKey(null);
                setInspectorCategory("all");
                setFocusedMemoryId(null);
                setInspectorTab("memory");
                setInspectorOpen(true);
              }}
              className="rounded-lg border-line bg-surface font-mono text-xs hover:border-arc/60"
            >
              <Plus className="size-3.5 text-arc" aria-hidden="true" />
              Memories
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => setVoiceOrbOpen((v) => !v)}
              className={`rounded-lg border font-mono text-xs ${
                voiceOrbOpen
                  ? "border-line-strong bg-ink/10 text-ink"
                  : "border-line bg-surface text-ink hover:border-ink/40"
              }`}
            >
              {voiceOrbOpen ? "Hide Voice Dock" : "Voice Dock"}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setInspectorTab("chat");
                setInspectorOpen(true);
              }}
              className="rounded-lg bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
            >
              <MessageSquare className="size-3.5" aria-hidden="true" />
              Test Chat
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                void fetch("/api/jarvis/vault/routers/rebuild", {
                  method: "POST",
                });
              }}
              className="rounded-lg border border-line bg-surface font-mono text-xs text-ink hover:border-arc/60"
            >
              Rebuild Routers
            </Button>
            <Button
              type="button"
              size="sm"
              data-testid="brain-open-system-reset"
              onClick={() => setResetModalOpen(true)}
              className="rounded-lg border border-danger/40 bg-danger/10 font-mono text-xs text-danger hover:bg-danger/20"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              Reset data
            </Button>
          </div>
        }
      />

      {voiceOrbOpen && (
        <div className="flex items-center justify-between gap-4 rounded-xl border border-line-strong bg-surface/85 p-3">
          <div className="font-mono text-xs text-mute">
            Live Brain Voice Dock (positioned cleanly outside the graph canvas)
          </div>
          <VoiceOrb
            compact
            latestAssistantReply={latestAssistantReply}
            onVoiceTurnComplete={(payload) => {
              const now = new Date();
              setMessages((prev) => {
                const next = [...prev];
                if (payload.userTranscript) {
                  next.push({
                    id: `voice_u_${Date.now()}`,
                    role: "user",
                    content: payload.userTranscript,
                    createdAt: now,
                  });
                }
                if (
                  payload.assistantReply &&
                  !next.some((m) => m.id === payload.assistantMessageId)
                ) {
                  next.push({
                    id: payload.assistantMessageId,
                    role: "assistant",
                    content: payload.assistantReply,
                    createdAt: now,
                  });
                }
                return next;
              });

              if (
                payload.mutatedDomains.includes("goals") ||
                payload.mutatedDomains.includes("habits")
              ) {
                getUserProfileSnapshotAction()
                  .then((res) => {
                    if (res.success && res.profile) {
                      setProfile(res.profile);
                    }
                  })
                  .catch(() => {});
              }

              if (payload.proposalsChanged || payload.hasProposals) {
                getPendingProposalsAction()
                  .then((res) => {
                    if (res.success && res.proposals) {
                      setPendingProposals(res.proposals);
                    }
                  })
                  .catch(() => {});
              }

              if (
                payload.mutatedDomains.some(
                  (d) => d === "reminders" || d === "tasks" || d === "habits",
                )
              ) {
                window.dispatchEvent(
                  new CustomEvent(ADMIN_NOTIFICATIONS_UPDATED_EVENT),
                );
              }
            }}
          />
        </div>
      )}

      {/* Top Metadata Chips + Search + Legend */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Badge className="border-line bg-surface/80 px-3 py-1 font-mono text-xs text-ink">
            {memories.length} Knowledge Docs
          </Badge>
          <Badge className="border-line bg-surface/80 px-3 py-1 font-mono text-xs text-ink">
            {personaHistory.length} Persona Versions
          </Badge>
          <Badge className="border-line bg-surface/80 px-3 py-1 font-mono text-xs text-arc">
            {graphStats.totalNodes} Total Nodes
          </Badge>
          {pendingProposals.length > 0 && (
            <Link href="/admin/chat">
              <Badge className="border-line-strong bg-cd-surface-2 px-3 py-1 font-mono text-xs text-ink transition-colors hover:bg-white/10">
                {pendingProposals.length} Pending Proposal
                {pendingProposals.length === 1 ? "" : "s"} →
              </Badge>
            </Link>
          )}
        </div>

        <search className="relative w-full lg:w-72">
          <label htmlFor="brain-graph-search" className="sr-only">
            Filter knowledge graph nodes
          </label>
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-mute"
            aria-hidden="true"
          />
          <Input
            id="brain-graph-search"
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter nodes by topic or keyword..."
            className="h-9 rounded-lg border-line bg-surface/80 pl-8 font-mono text-xs"
          />
        </search>
      </div>

      {/* Main Graph + Corner Particle Globe + Optional Side Inspector */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-12">
        <div
          className={
            inspectorOpen
              ? "space-y-4 xl:col-span-7"
              : "space-y-4 xl:col-span-12"
          }
        >
          <Card className="relative space-y-3 rounded-xl border-line bg-surface/75 p-4">
            {/* 7-Domain Semantic Legend Bar */}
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
                  <span className="size-2 rounded-full bg-cd-btn-bg" />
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
                  Rules ({rules.filter((r) => r.isActive).length})
                </span>
                <span className="inline-flex items-center gap-1.5 text-ink-soft">
                  <span className="size-2 rounded-full bg-teal-300" />
                  Channels
                </span>
              </div>
              <span className="text-mute">
                Scroll to zoom · Drag node to pin · Double-click unpins
              </span>
            </div>

            <div className="relative">
              <KnowledgeGraph
                activePersona={activePersona}
                memories={memories}
                profile={profile}
                rules={rules}
                searchQuery={searchQuery}
                selectedKey={selectedKey}
                onSelectNode={handleSelectNode}
              />

              {/* Non-obstructing client-only corner particle globe */}
              <div className="pointer-events-none absolute top-3 right-3 hidden size-28 overflow-hidden rounded-xl border border-line/60 bg-bg/65 opacity-85 backdrop-blur-xs sm:block">
                <ParticleGlobe className="size-full" />
              </div>
            </div>
          </Card>
        </div>

        {/* Node Inspector Side Panel */}
        {inspectorOpen && (
          <aside
            aria-label="Brain node inspector"
            className="space-y-4 rounded-xl border border-line bg-surface/90 p-4 xl:col-span-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "persona", label: "Persona" },
                    { id: "memory", label: "Memory" },
                    { id: "profile", label: "Goals & Habits" },
                    { id: "chat", label: "Test Chat" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setInspectorTab(tab.id)}
                    className={`cursor-pointer rounded-md px-2.5 py-1 font-mono text-xs transition-colors ${
                      inspectorTab === tab.id
                        ? "border border-line-strong bg-ink/10 font-bold text-ink"
                        : "border border-transparent text-mute hover:text-ink"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="Close inspector"
                onClick={() => setInspectorOpen(false)}
                className="h-7 px-2 text-mute hover:text-ink"
              >
                <X className="size-4" aria-hidden="true" />
              </Button>
            </div>

            {inspectorTab === "persona" && (
              <PersonaManager
                activePersona={activePersona}
                personaHistory={personaHistory}
                onPersonaUpdated={handlePersonaUpdated}
              />
            )}

            {inspectorTab === "memory" && (
              <MemoryInspector
                key={`${inspectorCategory}:${focusedMemoryId ?? "all"}`}
                initialMemories={memories}
                initialCategory={inspectorCategory}
                focusedMemoryId={focusedMemoryId}
                onMemoriesUpdated={handleMemoriesUpdated}
              />
            )}

            {inspectorTab === "profile" && (
              <div className="space-y-4 font-mono text-xs">
                <div className="space-y-2">
                  <h3 className="font-display text-base font-bold text-ink uppercase">
                    Stored Goals ({profile.goals.length})
                  </h3>
                  {profile.goals.length === 0 ? (
                    <p className="text-mute">
                      No life goals saved yet. Set targets in{" "}
                      <Link href="/admin/chat" className="text-ink underline">
                        Center
                      </Link>
                      .
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {profile.goals.map((goal) => (
                        <li
                          key={goal.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-line bg-bg/60 p-3"
                        >
                          <div>
                            <p className="font-semibold text-ink">
                              {goal.title}
                            </p>
                            <p className="text-3xs text-mute">{goal.kind}</p>
                          </div>
                          <span className="font-bold text-ink">
                            {goal.target !== null
                              ? `${goal.target}${goal.unit ? ` ${goal.unit}` : ""}`
                              : goal.note || "Set"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="space-y-2 border-t border-line pt-2">
                  <h3 className="font-display text-base font-bold text-ink uppercase">
                    Daily Habits ({profile.habits.length})
                  </h3>
                  {profile.habits.length === 0 ? (
                    <p className="text-mute">No habits defined yet.</p>
                  ) : (
                    <ul className="space-y-2">
                      {profile.habits.map((habit) => (
                        <li
                          key={habit.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-line bg-bg/60 p-3"
                        >
                          <div>
                            <p className="font-semibold text-ink">
                              {habit.name}
                            </p>
                            {habit.description && (
                              <p className="text-3xs text-mute">
                                {habit.description}
                              </p>
                            )}
                          </div>
                          <span className="font-bold text-arc">
                            {habit.targetDays}d/wk
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}

            {inspectorTab === "chat" && (
              <TestChat
                initialMessages={messages}
                onMemoriesUpdated={handleMemoriesUpdated}
              />
            )}
          </aside>
        )}
      </div>

      {/* Living Self-Training Vault (Compiled Dossier + ChatML SFT / DPO Downloads) */}
      <TrainingVaultCard
        initialArtifact={trainingArtifact ?? initialTrainingArtifact}
        initialB2Configured={initialB2Configured}
        onCompiled={refreshBrainIngestState}
      />

      {/* TurnFailure Inbox across Web, Telegram, and Voice */}
      <FailuresInbox />

      {/* Unified 4-Tab Ingestion Studio, Learned Rules & Public Firewall Table */}
      <KnowledgeUploader
        memories={brainEntries}
        rules={rules}
        onRefresh={refreshBrainIngestState}
        onSelectMemory={(entry) => {
          setSelectedKey(`mem:${entry.id}`);
          setInspectorTab("memory");
          setInspectorCategory(entry.category);
          setFocusedMemoryId(entry.id);
          setInspectorOpen(true);
        }}
      />

      <SystemResetModal
        open={resetModalOpen}
        onClose={() => setResetModalOpen(false)}
        onResetComplete={handleResetComplete}
      />
    </div>
  );
}
