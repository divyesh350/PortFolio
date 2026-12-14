/**
 * @file brain-workspace.tsx
 * @description Right-side 430px rail — Retrieve, Ingest, Vault, Failures, Rules, Registry.
 */

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/cn";
import { RetrievalStudio } from "./retrieval-studio";
import { IngestStudio } from "./ingest-studio";
import { TrainingVaultTab } from "./training-vault-tab";
import { FailuresInboxTab } from "./failures-inbox-tab";
import { RulesRegistryTab, BrainKnowledgeEntry } from "./rules-registry-tab";
import type { KnowledgeMemoryItem } from "@/server/jarvis/memory-repository";
import type { BrainPersonaRuleEntry } from "./knowledge-uploader";
import type { SerializedTrainingArtifact } from "./training-vault-card";

type TabId =
  "retrieve" | "ingest" | "vault" | "failures" | "rules" | "registry";

const TABS: { id: TabId; label: string }[] = [
  { id: "retrieve", label: "Retrieve" },
  { id: "ingest", label: "Ingest" },
  { id: "vault", label: "Vault" },
  { id: "failures", label: "Failures" },
  { id: "rules", label: "Rules" },
  { id: "registry", label: "Registry" },
];

interface BrainWorkspaceProps {
  memories: KnowledgeMemoryItem[];
  profile: {
    goals: Array<{ id: string; title: string }>;
    habits: Array<{ id: string; name: string }>;
  };
  rules: BrainPersonaRuleEntry[];
  trainingArtifact: SerializedTrainingArtifact | null;
  b2Configured: boolean;
  onRefresh: () => Promise<void>;
}

export function BrainWorkspace({
  memories,
  profile: _profile,
  rules,
  trainingArtifact,
  b2Configured,
  onRefresh,
}: BrainWorkspaceProps) {
  const [activeTab, setActiveTab] = useState<TabId>("retrieve");

  const brainEntries: BrainKnowledgeEntry[] = useMemo(
    () =>
      memories.map((m) => ({
        id: m.id,
        title: null,
        content: m.content,
        category: m.category,
        sourceType: "chat",
        sourceRef: null,
        isPublic: Boolean(m.isPublic),
        isActive: m.isActive,
        supersededById: null,
        createdAt: m.createdAt.toISOString(),
      })),
    [memories],
  );

  useEffect(() => {
    const focus = () => setActiveTab("retrieve");
    const onSelect = (e: Event) => {
      focus();
      const detail = (e as CustomEvent<{ memoryId: string }>).detail;
      if (detail?.memoryId) {
        window.dispatchEvent(
          new CustomEvent("brain:memory-select", {
            detail: { memoryId: detail.memoryId },
          }),
        );
      }
    };
    window.addEventListener("brain:focus-retrieve", focus);
    window.addEventListener("brain:particle-select", onSelect);
    return () => {
      window.removeEventListener("brain:focus-retrieve", focus);
      window.removeEventListener("brain:particle-select", onSelect);
    };
  }, []);

  const handleRefresh = useCallback(async () => {
    await onRefresh();
  }, [onRefresh]);

  const handleSelectMemory = useCallback((entry: BrainKnowledgeEntry) => {
    setActiveTab("retrieve");
    window.dispatchEvent(
      new CustomEvent("brain:memory-select", {
        detail: { memoryId: entry.id },
      }),
    );
  }, []);

  return (
    <aside
      aria-label="Brain workspace"
      className="flex min-h-[52vh] w-full shrink-0 flex-col border-cd-line bg-cd-surface/80 backdrop-blur-md max-[900px]:border-t lg:h-full lg:min-h-0 lg:w-[430px] lg:border-t-0 lg:border-l"
      role="complementary"
    >
      <div
        role="tablist"
        aria-label="Brain workspace tabs"
        className="flex gap-1 overflow-x-auto border-b border-cd-line p-2.5"
      >
        {TABS.map((tab, idx) => (
          <button
            key={tab.id}
            role="tab"
            id={`brain-tab-${tab.id}`}
            type="button"
            aria-selected={activeTab === tab.id}
            tabIndex={activeTab === tab.id ? 0 : -1}
            onClick={() => setActiveTab(tab.id)}
            onKeyDown={(e) => {
              let nextIdx: number | null = null;
              if (e.key === "ArrowRight") nextIdx = (idx + 1) % TABS.length;
              else if (e.key === "ArrowLeft")
                nextIdx = (idx - 1 + TABS.length) % TABS.length;
              else if (e.key === "Home") nextIdx = 0;
              else if (e.key === "End") nextIdx = TABS.length - 1;
              if (nextIdx === null) return;
              e.preventDefault();
              setActiveTab(TABS[nextIdx]!.id);
              document
                .getElementById(`brain-tab-${TABS[nextIdx]!.id}`)
                ?.focus();
            }}
            className={cn(
              "shrink-0 rounded-full border border-cd-line px-3 py-1.5 font-mono text-xs whitespace-nowrap transition",
              activeTab === tab.id
                ? "border-cd-text bg-cd-text text-cd-bg"
                : "bg-transparent text-cd-muted hover:border-cd-text hover:text-cd-text",
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        role="tabpanel"
      >
        {activeTab === "retrieve" && (
          <RetrievalStudio
            key="retrieve"
            onParticleSelect={(memoryId) => {
              window.dispatchEvent(
                new CustomEvent("brain:particle-select", {
                  detail: { memoryId },
                }),
              );
            }}
          />
        )}

        {activeTab === "ingest" && (
          <IngestStudio key="ingest" onRefresh={handleRefresh} />
        )}

        {activeTab === "vault" && (
          <TrainingVaultTab
            key="vault"
            initialArtifact={trainingArtifact}
            initialB2Configured={b2Configured}
            onCompiled={handleRefresh}
          />
        )}

        {activeTab === "failures" && <FailuresInboxTab key="failures" />}

        {activeTab === "rules" && (
          <RulesRegistryTab
            key="rules"
            memories={brainEntries}
            rules={rules}
            onRefresh={handleRefresh}
            onSelectMemory={handleSelectMemory}
            panel="rules"
          />
        )}

        {activeTab === "registry" && (
          <RulesRegistryTab
            key="registry"
            memories={brainEntries}
            rules={rules}
            onRefresh={handleRefresh}
            onSelectMemory={handleSelectMemory}
            panel="registry"
          />
        )}
      </div>
    </aside>
  );
}
