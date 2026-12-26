"use client";

import { useCallback, useState } from "react";
import type { JarvisBannerNotice } from "@/components/jarvis/jarvis-hud-nav";
import type { MemoryFactDto } from "./chat-model";

export function useChatFacts(
  setNotice: (notice: JarvisBannerNotice | null) => void,
) {
  const [facts, setFacts] = useState<MemoryFactDto[]>([]);
  const [factsLoading, setFactsLoading] = useState(false);

  const refreshFacts = useCallback(async () => {
    setFactsLoading(true);
    try {
      const res = await fetch("/api/brain/facts?limit=50", {
        cache: "no-store",
      });
      if (res.ok) {
        const data = (await res.json()) as { facts?: MemoryFactDto[] };
        if (Array.isArray(data.facts)) setFacts(data.facts);
      }
    } catch {
      // Keep existing facts on transient error.
    } finally {
      setFactsLoading(false);
    }
  }, []);

  const approveFact = async (factId: string) => {
    const res = await fetch(
      `/api/brain/memories/${encodeURIComponent(factId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "confirmed", isActive: true }),
      },
    );
    if (res.ok) void refreshFacts();
  };

  const updateFactContent = async (factId: string, content: string) => {
    const clean = content.trim();
    if (!clean) return;
    const res = await fetch(
      `/api/brain/memories/${encodeURIComponent(factId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: clean, status: "confirmed" }),
      },
    );
    if (res.ok) void refreshFacts();
  };

  const forgetFact = async (factId: string) => {
    const res = await fetch("/api/brain/forget", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ memoryId: factId }),
    });
    if (res.ok) {
      setNotice({
        tone: "ok",
        text: "Fact forgotten from active memory, summaries, and retrieval caches.",
      });
      void refreshFacts();
    }
  };

  const retryFactEmbedding = async (factId: string) => {
    const res = await fetch(
      `/api/brain/memories/${encodeURIComponent(factId)}/retry`,
      { method: "POST" },
    );
    if (res.ok) void refreshFacts();
  };

  return {
    facts,
    factsLoading,
    refreshFacts,
    approveFact,
    updateFactContent,
    forgetFact,
    retryFactEmbedding,
  };
}
