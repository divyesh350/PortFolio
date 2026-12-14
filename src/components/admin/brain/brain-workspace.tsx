/**
 * @file brain-workspace.tsx
 * @description Right-side tabbed workspace for the Brain page.
 *              Contains 6 tabs: Retrieve, Ingest, Vault, Failures, Rules, Registry.
 *              Orchestrates state between tabs and neural sphere.
 *
 * @responsibilities
 * - Tab navigation with keyboard support
 * - Pass memory/rule data to tabs
 * - Handle particle selection from neural sphere
 * - Coordinate refresh across tabs
 *
 * @dependencies
 * - react: useState, useMemo, useCallback
 * - lucide-react: Search, Upload, Sparkles, AlertTriangle, Shield, Globe
 * - src/components/admin/brain/retrieval-studio.tsx
 * - src/components/admin/brain/ingest-studio.tsx
 * - src/components/admin/brain/training-vault-tab.tsx
 * - src/components/admin/brain/failures-inbox-tab.tsx
 * - src/components/admin/brain/rules-registry-tab.tsx
 * - src/components/ui/button
 *
 * @usedBy
 * - src/components/admin/brain/brain-page-client.tsx
 *
 * @author Divyesh
 * @created 2026-12-14
 */

"use client";

import { useCallback, useMemo, useState } from "react";
import {
  Search,
  Upload,
  Sparkles,
  AlertTriangle,
  Shield,
  Globe,
} from "lucide-react";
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

const TABS: { id: TabId; label: string; icon: React.ReactNode }[] = [
  { id: "retrieve", label: "Retrieve", icon: <Search className="size-3.5" /> },
  { id: "ingest", label: "Ingest", icon: <Upload className="size-3.5" /> },
  { id: "vault", label: "Vault", icon: <Sparkles className="size-3.5" /> },
  {
    id: "failures",
    label: "Failures",
    icon: <AlertTriangle className="size-3.5" />,
  },
  { id: "rules", label: "Rules", icon: <Shield className="size-3.5" /> },
  { id: "registry", label: "Registry", icon: <Globe className="size-3.5" /> },
];

interface BrainWorkspaceProps {
  memories: KnowledgeMemoryItem[];
  _profile: {
    goals: Array<{
      id: string;
      title: string;
      kind: string;
      target: number | null;
      unit: string | null;
      note: string | null;
    }>;
    habits: Array<{
      id: string;
      name: string;
      description: string | null;
      targetDays: number;
    }>;
    scheduleWindows: Array<{ id: string; name: string; startTime: string }>;
  };
  rules: BrainPersonaRuleEntry[];
  trainingArtifact: SerializedTrainingArtifact | null;
  b2Configured: boolean;
  onRefresh: () => Promise<void>;
}

export function BrainWorkspace({
  memories,
  _profile,
  rules,
  trainingArtifact,
  b2Configured,
  onRefresh,
}: BrainWorkspaceProps) {
  const [activeTab, setActiveTab] = useState<TabId>("retrieve");

  // Convert KnowledgeMemoryItem[] to BrainKnowledgeEntry[] for registry
  const brainEntries: BrainKnowledgeEntry[] = useMemo(
    () =>
      memories.map((m) => ({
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
    [memories],
  );

  const handleParticleSelect = useCallback((memoryId: string) => {
    // Switch to retrieve tab and scroll to result
    setActiveTab("retrieve");
    // The retrieval-studio will handle highlighting via selectedResultId
    // We could emit a custom event or use a shared state
    window.dispatchEvent(
      new CustomEvent("brain:particle-select", { detail: { memoryId } }),
    );
  }, []);

  const handleRefresh = useCallback(async () => {
    await onRefresh();
  }, [onRefresh]);

  const handleSelectMemory = useCallback((entry: BrainKnowledgeEntry) => {
    // Could open retrieve tab with this memory pre-selected
    setActiveTab("retrieve");
    window.dispatchEvent(
      new CustomEvent("brain:memory-select", { detail: { entry } }),
    );
  }, []);

  return (
    <aside
      aria-label="Brain workspace"
      className="flex min-w-0 flex-1 flex-col space-y-4 rounded-xl border border-line bg-surface/90 p-4"
      role="complementary"
    >
      {/* Tab Bar */}
      <div
        role="tablist"
        aria-label="Brain workspace tabs"
        className="mb-2 flex flex-wrap gap-1 rounded-lg border border-line bg-bg p-1"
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
              const nextId = TABS[nextIdx]!.id;
              setActiveTab(nextId);
              document.getElementById(`brain-tab-${nextId}`)?.focus();
            }}
            className={cn(
              "flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-2 font-mono text-xs transition",
              activeTab === tab.id
                ? "bg-cd-btn-bg font-bold text-cd-btn-ink"
                : "text-mute hover:text-ink",
            )}
          >
            {tab.icon}
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab Panels */}
      <div className="flex-1 overflow-y-auto pr-2" role="tabpanel">
        {activeTab === "retrieve" && (
          <RetrievalStudio
            key="retrieve"
            onParticleSelect={handleParticleSelect}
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
          />
        )}

        {activeTab === "registry" && (
          <RulesRegistryTab
            key="registry"
            memories={brainEntries}
            rules={rules}
            onRefresh={handleRefresh}
            onSelectMemory={handleSelectMemory}
          />
        )}
      </div>
    </aside>
  );
}
