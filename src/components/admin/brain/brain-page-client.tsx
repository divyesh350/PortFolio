/**
 * @file brain-page-client.tsx
 * @description Full-viewport Brain stage — canvas memory map + 430px workspace rail.
 */

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import {
  NeuralSphere,
  SPHERE_CATEGORY_KEYS,
  type SphereCategoryKey,
} from "./neural-sphere";
import { BrainWorkspace } from "./brain-workspace";
import { SystemResetModal } from "@/components/admin/system-reset-modal";
import type { BrainPersonaRuleEntry } from "./knowledge-uploader";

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
  initialRules?: BrainPersonaRuleEntry[];
}

export function BrainPageClient({
  initialActivePersona,
  initialPersonaHistory,
  initialMemories,
  initialMessages,
  initialProfile = EMPTY_PROFILE,
  initialTrainingArtifact,
  initialB2Configured,
  initialRules = [],
}: BrainPageClientProps) {
  const [_activePersona, setActivePersona] =
    useState<PersonaConfigItem>(initialActivePersona);
  const [_personaHistory, setPersonaHistory] = useState<PersonaConfigItem[]>(
    initialPersonaHistory,
  );
  const [memories, setMemories] =
    useState<KnowledgeMemoryItem[]>(initialMemories);
  const [_messages, setMessages] =
    useState<ChatMessageRecord[]>(initialMessages);
  const [profile, setProfile] = useState<UserProfileSnapshot>(initialProfile);
  const [rules] = useState<BrainPersonaRuleEntry[]>(initialRules);
  const [trainingArtifact, setTrainingArtifact] = useState(
    initialTrainingArtifact,
  );
  const [b2Configured, setB2Configured] = useState(initialB2Configured);
  const [pendingProposals, setPendingProposals] = useState<
    JarvisProposalRecord[]
  >([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [retrieveView, setRetrieveView] = useState<"owner" | "recruiter">(
    "owner",
  );
  const [hiddenCategories, setHiddenCategories] = useState<
    Set<SphereCategoryKey>
  >(new Set());
  const [reducedMotion, setReducedMotion] = useState(
    typeof window !== "undefined"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );

  useEffect(() => {
    const mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const handler = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mediaQuery.addEventListener("change", handler);
    return () => mediaQuery.removeEventListener("change", handler);
  }, []);

  useEffect(() => {
    getPendingProposalsAction().then((res) => {
      if (res.success && res.proposals) setPendingProposals(res.proposals);
    });
  }, []);

  useEffect(() => {
    const onView = (e: Event) => {
      const detail = (e as CustomEvent<{ view: "owner" | "recruiter" }>).detail;
      if (detail?.view) setRetrieveView(detail.view);
    };
    window.addEventListener("brain:retrieve-view", onView);
    return () => window.removeEventListener("brain:retrieve-view", onView);
  }, []);

  const activeMemories = useMemo(
    () => memories.filter((m) => m.isActive),
    [memories],
  );

  const publicCount = useMemo(
    () => activeMemories.filter((m) => m.isPublic).length,
    [activeMemories],
  );

  const refreshBrainData = useCallback(async () => {
    const res = await getBrainInitialDataAction();
    if (res.success && res.data) {
      setActivePersona(res.data.activePersona);
      setPersonaHistory(res.data.personaHistory);
      setMemories(res.data.memories);
      setMessages(res.data.messages);
      setProfile(res.data.profile ?? EMPTY_PROFILE);
      setTrainingArtifact(res.data.trainingArtifact);
      setB2Configured(res.data.b2Configured);
    }
  }, []);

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

  const toggleCategory = (cat: SphereCategoryKey) => {
    setHiddenCategories((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  };

  const handleParticleClick = useCallback((memory: KnowledgeMemoryItem) => {
    window.dispatchEvent(
      new CustomEvent("brain:particle-select", {
        detail: { memoryId: memory.id },
      }),
    );
    window.dispatchEvent(new CustomEvent("brain:focus-retrieve"));
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col bg-cd-bg text-cd-text max-[900px]:flex-col lg:flex-row">
      <section className="relative min-h-[48vh] min-w-0 flex-1 lg:min-h-0">
        <NeuralSphere
          memories={memories}
          profile={profile}
          rules={rules}
          searchQuery={searchQuery}
          view={retrieveView}
          hiddenCategories={hiddenCategories}
          onParticleClick={handleParticleClick}
          reducedMotion={reducedMotion}
        />

        <div className="pointer-events-none absolute inset-x-4 top-4 z-10 flex flex-wrap items-start gap-2.5">
          <div className="pointer-events-auto min-w-0">
            <h1 className="font-display text-2xl font-bold tracking-widest text-cd-text uppercase">
              Brain
            </h1>
            <p className="font-mono text-2xs tracking-widest text-cd-muted uppercase">
              Memory map · hybrid RAG
            </p>
          </div>
          <span className="pointer-events-auto rounded-full border border-cd-line bg-cd-surface/80 px-2.5 py-1 font-mono text-2xs tracking-wide text-cd-text uppercase">
            {activeMemories.length} chunks · {publicCount} public ·{" "}
            {activeMemories.length - publicCount} private
          </span>
          {pendingProposals.length > 0 && (
            <a
              href="/admin/chat"
              className="pointer-events-auto rounded-full border border-cd-line bg-cd-surface-2 px-2.5 py-1 font-mono text-2xs text-cd-text hover:bg-white/10"
            >
              {pendingProposals.length} proposal
              {pendingProposals.length === 1 ? "" : "s"} →
            </a>
          )}
          <div className="pointer-events-auto ml-auto w-full max-w-[220px] sm:w-[220px]">
            <label htmlFor="brain-graph-search" className="sr-only">
              Filter by topic or keyword
            </label>
            <Input
              id="brain-graph-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter by topic or keyword"
              className="h-9 rounded-lg border-cd-line bg-cd-surface/80 font-mono text-xs"
            />
          </div>
          <Button
            type="button"
            size="sm"
            data-testid="brain-open-system-reset"
            onClick={() => setResetModalOpen(true)}
            className="pointer-events-auto ml-auto h-9 border border-danger/40 bg-danger/10 font-mono text-2xs text-danger hover:bg-danger/20 lg:ml-0"
          >
            <Trash2 className="mr-1 size-3.5" />
            Reset
          </Button>
        </div>

        <p className="pointer-events-none absolute bottom-14 left-5 z-10 font-mono text-2xs tracking-wide text-cd-muted uppercase max-[900px]:hidden">
          Drag to rotate · click a chunk · run a query →
        </p>

        <div className="pointer-events-none absolute inset-x-4 bottom-4 z-10 flex flex-wrap gap-1.5">
          {SPHERE_CATEGORY_KEYS.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => toggleCategory(cat)}
              className={cn(
                "pointer-events-auto rounded-full border border-cd-line bg-cd-surface/80 px-2.5 py-1 font-mono text-2xs tracking-wide text-cd-text uppercase",
                hiddenCategories.has(cat) && "opacity-35",
              )}
            >
              {cat}
            </button>
          ))}
        </div>
      </section>

      <BrainWorkspace
        memories={memories}
        profile={profile}
        rules={rules}
        trainingArtifact={trainingArtifact}
        b2Configured={b2Configured}
        onRefresh={refreshBrainData}
      />

      <SystemResetModal
        open={resetModalOpen}
        onClose={() => setResetModalOpen(false)}
        onResetComplete={handleResetComplete}
      />
    </div>
  );
}
