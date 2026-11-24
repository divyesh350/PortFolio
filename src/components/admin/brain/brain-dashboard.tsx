/**
 * @file brain-dashboard.tsx
 * @description Main client container for /admin/brain, orchestrating the Persona Manager,
 *              Knowledge Memory Inspector, and Live Brain Test Chat panels.
 *
 * @responsibilities
 * - Host Radix-based Tabs for seamless navigation between Brain subsystems.
 * - Synchronize state across tabs (e.g. facts extracted during chat reflect immediately in Memory Inspector).
 * - Maintain layout styling adhering strictly to admin design tokens.
 *
 * @dependencies
 * - src/components/ui/tabs.tsx: Radix tabs primitive
 * - src/components/admin/brain/persona-manager.tsx: Persona revision & rollback
 * - src/components/admin/brain/memory-inspector.tsx: Semantic memory CRUD
 * - src/components/admin/brain/test-chat.tsx: Live chat test sandbox
 *
 * @usedBy
 * - src/app/admin/(dashboard)/brain/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ChatMessageRecord } from "@/server/jarvis/chat-service";
import type { KnowledgeMemoryItem } from "@/server/jarvis/memory-repository";
import type { PersonaConfigItem } from "@/server/jarvis/persona-repository";
import { MemoryInspector } from "./memory-inspector";
import { PersonaManager } from "./persona-manager";
import { TestChat } from "./test-chat";

interface BrainDashboardProps {
  initialActivePersona: PersonaConfigItem;
  initialPersonaHistory: PersonaConfigItem[];
  initialMemories: KnowledgeMemoryItem[];
  initialMessages: ChatMessageRecord[];
}

export function BrainDashboard({
  initialActivePersona,
  initialPersonaHistory,
  initialMemories,
  initialMessages,
}: BrainDashboardProps) {
  const [activePersona, setActivePersona] = useState<PersonaConfigItem>(
    initialActivePersona,
  );
  const [personaHistory, setPersonaHistory] = useState<PersonaConfigItem[]>(
    initialPersonaHistory,
  );
  const [memories, setMemories] = useState<KnowledgeMemoryItem[]>(
    initialMemories,
  );

  const handlePersonaUpdated = (
    updatedActive: PersonaConfigItem,
    updatedHistory: PersonaConfigItem[],
  ) => {
    setActivePersona(updatedActive);
    setPersonaHistory(updatedHistory);
  };

  const handleMemoriesUpdated = (updatedMemories: KnowledgeMemoryItem[]) => {
    setMemories(updatedMemories);
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-line pb-4">
        <h1 className="font-display text-3xl font-black uppercase tracking-tight text-ink">
          JARVIS Brain & LLM Router
        </h1>
        <p className="text-sm text-mute mt-1">
          Phase 1: Multi-provider free tier router, Upstash circuit breaker, pgvector memory, and prompt versioning.
        </p>
      </div>

      <Tabs defaultValue="persona" className="space-y-6">
        <TabsList className="bg-surface/80 border border-line">
          <TabsTrigger value="persona" className="text-xs uppercase font-mono font-semibold">
            Persona & System Prompt
          </TabsTrigger>
          <TabsTrigger value="memory" className="text-xs uppercase font-mono font-semibold">
            Knowledge Memory ({memories.length})
          </TabsTrigger>
          <TabsTrigger value="chat" className="text-xs uppercase font-mono font-semibold">
            Live Test Chat
          </TabsTrigger>
        </TabsList>

        <TabsContent value="persona">
          <PersonaManager
            activePersona={activePersona}
            personaHistory={personaHistory}
            onPersonaUpdated={handlePersonaUpdated}
          />
        </TabsContent>

        <TabsContent value="memory">
          <MemoryInspector
            initialMemories={memories}
            onMemoriesUpdated={handleMemoriesUpdated}
          />
        </TabsContent>

        <TabsContent value="chat">
          <TestChat
            initialMessages={initialMessages}
            onMemoriesUpdated={handleMemoriesUpdated}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
