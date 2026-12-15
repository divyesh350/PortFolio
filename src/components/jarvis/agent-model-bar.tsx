/**
 * @file agent-model-bar.tsx
 * @description Monochrome Agent + Provider/Model dropdown selector shared across
 *              Chat (`/chat`) and Today HUD (`/today`). Dynamically populates
 *              models from user-configured API keys in Settings.
 *
 * @author Divyesh
 * @created 2026-12-15
 */

"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Cpu, Network } from "lucide-react";
import type {
  AgentSpecDto,
  ProviderModelGroupDto,
} from "@/components/jarvis/types";

interface AgentModelBarProps {
  agentId: string;
  onAgentChange: (agentId: string) => void;
  modelValue: string; // "" for Auto, or "provider::modelId"
  onModelChange: (value: string) => void;
  compact?: boolean;
}

export function splitModelSelection(val: string): {
  providerOverride: string | null;
  modelOverride: string | null;
} {
  if (!val || !val.includes("::")) {
    return { providerOverride: null, modelOverride: null };
  }
  const [provider, ...rest] = val.split("::");
  return {
    providerOverride: provider || null,
    modelOverride: rest.join("::") || null,
  };
}

export function AgentModelBar({
  agentId,
  onAgentChange,
  modelValue,
  onModelChange,
  compact = false,
}: AgentModelBarProps) {
  const [agents, setAgents] = useState<AgentSpecDto[]>([
    {
      id: "auto",
      name: "Auto (Orchestrator)",
      role: "Master Orchestrator",
      regionId: "planner",
      orbitId: "models",
      description: "",
    },
  ]);
  const [providers, setProviders] = useState<ProviderModelGroupDto[]>([]);

  useEffect(() => {
    let active = true;
    fetch("/api/jarvis/agents-and-models", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          d: {
            agents?: AgentSpecDto[];
            providers?: ProviderModelGroupDto[];
          } | null,
        ) => {
          if (!active || !d) return;
          if (Array.isArray(d.agents) && d.agents.length > 0)
            setAgents(d.agents);
          if (Array.isArray(d.providers)) setProviders(d.providers);
        },
      )
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const configuredProviders = providers.filter((p) => p.configured);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="inline-flex items-center gap-1.5 rounded-lg border border-cd-line bg-cd-surface/90 px-2 py-1 backdrop-blur-md">
        <Network className="size-3 text-cd-muted" aria-hidden="true" />
        <span className="sr-only">Select AI Agent</span>
        <select
          value={agentId}
          onChange={(e) => onAgentChange(e.target.value)}
          className="max-w-[165px] bg-transparent font-mono text-3xs text-cd-text uppercase outline-none"
        >
          {agents.map((a) => (
            <option key={a.id} value={a.id} className="bg-cd-bg text-cd-text">
              {a.name}
            </option>
          ))}
        </select>
      </label>

      <label className="inline-flex items-center gap-1.5 rounded-lg border border-cd-line bg-cd-surface/90 px-2 py-1 backdrop-blur-md">
        <Cpu className="size-3 text-cd-muted" aria-hidden="true" />
        <span className="sr-only">Select AI Provider & Model</span>
        <select
          value={modelValue}
          onChange={(e) => onModelChange(e.target.value)}
          className="max-w-[205px] bg-transparent font-mono text-3xs text-cd-text uppercase outline-none"
        >
          <option value="" className="bg-cd-bg text-cd-text">
            Auto · Free-First Best
          </option>
          {configuredProviders.map((prov) => (
            <optgroup
              key={prov.id}
              label={prov.label}
              className="bg-cd-bg text-cd-muted"
            >
              {prov.models.map((m) => (
                <option
                  key={`${m.provider}::${m.modelId}`}
                  value={`${m.provider}::${m.modelId}`}
                  className="bg-cd-bg text-cd-text"
                >
                  {m.label} ({m.tier})
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>

      {!compact && configuredProviders.length === 0 ? (
        <Link
          href="/settings"
          className="font-mono text-3xs text-cd-muted underline underline-offset-2 hover:text-cd-text"
        >
          Add API keys in Settings
        </Link>
      ) : null}
    </div>
  );
}
