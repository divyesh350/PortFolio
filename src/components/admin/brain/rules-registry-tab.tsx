/**
 * @file rules-registry-tab.tsx
 * @description Rules & Registry tabs — Learned Persona Rules management and Knowledge Firewall table.
 *              Refactored from KnowledgeUploader rules half + table half.
 *
 * @responsibilities
 * - Rules tab: Active/superseded rules list with scope badges, Revoke/Re-enable, Delete, Add rule
 * - Registry tab: Searchable knowledge table with category filter, firewall toggle (Public/Private), Inspect/Delete
 *
 * @dependencies
 * - react: useState, useMemo, useCallback
 * - lucide-react: Search, Filter, Shield, Globe, Trash2, Plus, ChevronDown, ChevronUp
 * - src/components/ui/button, input, select, badge, card, textarea
 * - src/context/assistant-name-context: useAssistantName
 *
 * @usedBy
 * - src/components/admin/brain/brain-workspace.tsx
 *
 * @author Divyesh
 * @created 2026-12-14
 */

"use client";

import { useMemo, useState } from "react";
import {
  Search,
  Shield,
  Globe,
  Trash2,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { useAssistantName } from "@/context/assistant-name-context";

export interface BrainKnowledgeEntry {
  id: string;
  title: string | null;
  content: string;
  category: string;
  sourceType: string;
  sourceRef: string | null;
  b2ObjectKey?: string | null;
  ingestStatus?: string;
  isPublic: boolean;
  isActive: boolean;
  supersededById: string | null;
  createdAt: string;
}

export interface BrainPersonaRuleEntry {
  id: string;
  ruleText: string;
  scope: string;
  sourceMessageId: string | null;
  isActive: boolean;
  supersededById: string | null;
  createdAt: string;
}

interface RulesRegistryTabProps {
  memories: BrainKnowledgeEntry[];
  rules: BrainPersonaRuleEntry[];
  onRefresh: () => Promise<void>;
  onSelectMemory?: (entry: BrainKnowledgeEntry) => void;
  /** When set, parent workspace tab drives the visible panel (no inner tab bar). */
  panel?: "rules" | "registry";
}

const CATEGORIES = [
  "career",
  "venture",
  "finance",
  "habit",
  "personal",
  "other",
] as const;

export function RulesRegistryTab({
  memories,
  rules,
  onRefresh,
  onSelectMemory,
  panel,
}: RulesRegistryTabProps) {
  const { assistantName } = useAssistantName();
  const [activeTab, setActiveTab] = useState<"rules" | "registry">(
    panel ?? "rules",
  );
  const visibleTab = panel ?? activeTab;
  const [showRulesSection, setShowRulesSection] = useState(true);
  const [newRuleText, setNewRuleText] = useState("");
  const [addingRule, setAddingRule] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  // Registry filters
  const [searchQuery, setSearchQuery] = useState("");
  const [visibilityFilter, setVisibilityFilter] = useState<
    "all" | "public" | "private"
  >("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");

  const filteredMemories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return memories.filter((m) => {
      if (!m.isActive) return false;
      if (visibilityFilter === "public" && !m.isPublic) return false;
      if (visibilityFilter === "private" && m.isPublic) return false;
      if (categoryFilter !== "all" && m.category !== categoryFilter)
        return false;
      if (!q) return true;
      return (
        m.content.toLowerCase().includes(q) ||
        (m.title ?? "").toLowerCase().includes(q) ||
        (m.sourceRef ?? "").toLowerCase().includes(q) ||
        m.category.toLowerCase().includes(q)
      );
    });
  }, [memories, searchQuery, visibilityFilter, categoryFilter]);

  const activeRules = rules.filter((r) => r.isActive);
  const supersededRules = rules.filter((r) => !r.isActive);

  const handleToggleRule = async (rule: BrainPersonaRuleEntry) => {
    setBusyId(rule.id);
    setFeedback(null);
    try {
      const res = await fetch("/api/admin/brain/ingest", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target: "rule",
          id: rule.id,
          isActive: !rule.isActive,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Rule toggle failed.");
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Rule toggle failed.",
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteRule = async (id: string) => {
    setBusyId(id);
    setFeedback(null);
    try {
      const res = await fetch("/api/admin/brain/ingest", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: "rule", id }),
      });
      if (!res.ok) throw new Error("Delete failed.");
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Delete failed.",
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleAddRule = async () => {
    if (!newRuleText.trim() || addingRule) return;
    setAddingRule(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/admin/brain/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "rule", ruleText: newRuleText.trim() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to add rule.");
      setNewRuleText("");
      await onRefresh();
      setFeedback({ type: "ok", text: "Rule added successfully." });
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to add rule.",
      });
    } finally {
      setAddingRule(false);
    }
  };

  const handleToggleVisibility = async (entry: BrainKnowledgeEntry) => {
    setBusyId(entry.id);
    setFeedback(null);
    try {
      const res = await fetch("/api/admin/brain/ingest", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target: "memory",
          id: entry.id,
          isPublic: !entry.isPublic,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Update failed.");
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Visibility update failed.",
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteMemory = async (id: string) => {
    setBusyId(id);
    setFeedback(null);
    try {
      const res = await fetch("/api/admin/brain/ingest", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: "memory", id }),
      });
      if (!res.ok) throw new Error("Delete failed.");
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Delete failed.",
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex h-full flex-col space-y-4 overflow-y-auto p-3.5">
      {/* Tab Switcher */}
      {!panel && (
        <div className="flex gap-1 rounded-lg border border-line bg-bg p-1">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "rules"}
            onClick={() => setActiveTab("rules")}
            className={cn(
              "flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-2 font-mono text-xs transition",
              activeTab === "rules"
                ? "bg-cd-btn-bg font-bold text-cd-btn-ink"
                : "text-mute hover:text-ink",
            )}
          >
            <Shield className="size-3.5" />
            Rules
            <span className="border-line-strong rounded-sm border bg-cd-surface-2 px-1.5 py-0.5 text-3xs">
              {activeRules.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "registry"}
            onClick={() => setActiveTab("registry")}
            className={cn(
              "flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-2 font-mono text-xs transition",
              activeTab === "registry"
                ? "bg-cd-btn-bg font-bold text-cd-btn-ink"
                : "text-mute hover:text-ink",
            )}
          >
            <Globe className="size-3.5" />
            Registry
            <span className="border-line-strong rounded-sm border bg-cd-surface-2 px-1.5 py-0.5 text-3xs">
              {filteredMemories.length}
            </span>
          </button>
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className={cn(
            "rounded-lg border px-3.5 py-2.5 text-xs",
            feedback.type === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : "border-red/40 bg-red/10 text-red",
          )}
        >
          {feedback.text}
        </div>
      )}

      {/* RULES TAB */}
      {visibleTab === "rules" && (
        <Card className="flex-1 space-y-3 overflow-y-auto border-line bg-cd-surface/60 p-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-display text-base font-bold tracking-wide text-ink uppercase">
                Learned Operating Rules ({activeRules.length} Active)
              </h3>
              <p className="text-xs text-mute">
                Auto-captured from your chats via Layer 1 rule detector and
                hot-cached in{" "}
                <code className="font-mono">jarvis:hot:rules:v1</code>.
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowRulesSection((v) => !v)}
              className="font-mono text-2xs"
            >
              {showRulesSection ? (
                <ChevronUp className="size-3.5" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
            </Button>
          </div>

          {showRulesSection && (
            <div className="space-y-3">
              {/* Add Rule Form */}
              <div className="rounded-lg border border-dashed border-line bg-bg/50 p-3">
                <div className="flex gap-2">
                  <Textarea
                    value={newRuleText}
                    onChange={(e) => setNewRuleText(e.target.value)}
                    placeholder={`Tell ${assistantName} a rule… e.g., "Always keep Telegram summaries under 4 bullets"`}
                    rows={2}
                    className="flex-1 rounded-lg border border-line bg-bg text-xs"
                    disabled={addingRule}
                  />
                  <Button
                    type="button"
                    onClick={handleAddRule}
                    disabled={addingRule || !newRuleText.trim()}
                    className="h-full shrink-0 font-mono text-xs"
                  >
                    {addingRule ? "Adding…" : "Add Rule"}
                  </Button>
                </div>
              </div>

              {activeRules.length === 0 && supersededRules.length === 0 ? (
                <p className="py-4 text-center text-xs text-mute">
                  No learned behavioral rules recorded yet. Tell {assistantName}{" "}
                  e.g. &ldquo;Always keep Telegram summaries under 4
                  bullets&rdquo;.
                </p>
              ) : (
                <>
                  {activeRules.length > 0 && (
                    <div className="space-y-2">
                      <p className="font-mono text-2xs text-mute uppercase">
                        Active
                      </p>
                      {activeRules.map((r) => (
                        <div
                          key={r.id}
                          className="flex flex-col gap-2 rounded-lg border border-line bg-bg/70 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge className="border-line-strong border bg-cd-surface-2 font-mono text-3xs">
                                {r.scope}
                              </Badge>
                              <Badge
                                tone="default"
                                className="font-mono text-3xs"
                              >
                                Active
                              </Badge>
                            </div>
                            <p className="text-xs text-ink">{r.ruleText}</p>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={busyId === r.id}
                              onClick={() => void handleToggleRule(r)}
                              className="h-6 px-2 text-3xs"
                            >
                              Revoke
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={busyId === r.id}
                              onClick={() => void handleDeleteRule(r.id)}
                              className="h-6 px-2 text-3xs text-red hover:bg-red/10"
                            >
                              <Trash2 className="mr-1 size-3" />
                              Delete
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {supersededRules.length > 0 && (
                    <div className="space-y-2 border-t border-line pt-2">
                      <p className="font-mono text-2xs text-mute uppercase">
                        Superseded / Paused
                      </p>
                      {supersededRules.map((r) => (
                        <div
                          key={r.id}
                          className="flex flex-col gap-2 rounded-lg border border-line bg-bg/50 px-3.5 py-2.5 opacity-70 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge className="border-line-strong border bg-cd-surface-2 font-mono text-3xs">
                                {r.scope}
                              </Badge>
                              <Badge
                                tone="muted"
                                className="font-mono text-3xs"
                              >
                                Superseded
                              </Badge>
                            </div>
                            <p className="text-xs text-mute">{r.ruleText}</p>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={busyId === r.id}
                              onClick={() => void handleToggleRule(r)}
                              className="h-6 px-2 text-3xs"
                            >
                              Re-Enable
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={busyId === r.id}
                              onClick={() => void handleDeleteRule(r.id)}
                              className="h-6 px-2 text-3xs text-red hover:bg-red/10"
                            >
                              <Trash2 className="mr-1 size-3" />
                              Delete
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </Card>
      )}

      {/* REGISTRY TAB */}
      {visibleTab === "registry" && (
        <Card className="flex-1 space-y-3 overflow-y-auto border-line bg-cd-surface/60 p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h3 className="font-display text-base font-bold tracking-wide text-ink uppercase">
              Knowledge Firewall & Chunk Registry ({filteredMemories.length})
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-mute" />
                <Input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search chunks, titles, refs…"
                  className="w-64 rounded-lg border border-line bg-bg pl-8 font-mono text-xs"
                />
              </div>
              <select
                value={visibilityFilter}
                onChange={(e) =>
                  setVisibilityFilter(
                    e.target.value as "all" | "public" | "private",
                  )
                }
                className="h-9 w-[160px] rounded-lg border border-line bg-bg px-3 py-2 font-mono text-xs text-ink outline-hidden focus:border-ink"
              >
                <option value="all">All Visibility</option>
                <option value="public">Public (Recruiter AI)</option>
                <option value="private">Private Only</option>
              </select>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="h-9 w-[140px] rounded-lg border border-line bg-bg px-3 py-2 font-mono text-xs text-ink outline-hidden focus:border-ink"
              >
                <option value="all">All Categories</option>
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="border-b border-line bg-bg/90 font-mono text-3xs tracking-wider text-mute uppercase">
                <tr>
                  <th scope="col" className="px-3 py-2">
                    Source & Title
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Category
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Excerpt
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Firewall
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredMemories.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-center text-mute">
                      No matching active knowledge chunks.
                    </td>
                  </tr>
                ) : (
                  filteredMemories.slice(0, 80).map((m) => (
                    <tr key={m.id} className="hover:bg-bg/40">
                      <td className="px-3 py-2 align-top">
                        <Badge
                          tone="muted"
                          className="mr-1.5 font-mono text-3xs"
                        >
                          {m.sourceType}
                        </Badge>
                        <span className="font-medium text-ink">
                          {m.title || "Memory Chunk"}
                        </span>
                        {m.ingestStatus && m.ingestStatus !== "ready" && (
                          <Badge
                            className="ml-1.5 font-mono text-4xs"
                            tone={
                              m.ingestStatus === "error" ? "bad" : "default"
                            }
                          >
                            {m.ingestStatus}
                          </Badge>
                        )}
                        {m.sourceRef && (
                          <p className="mt-0.5 max-w-xs truncate font-mono text-3xs text-mute">
                            {m.sourceRef}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2 align-top font-mono text-2xs text-mute uppercase">
                        {m.category}
                      </td>
                      <td className="max-w-md px-3 py-2 align-top text-ink-soft">
                        <p className="line-clamp-2">{m.content}</p>
                      </td>
                      <td className="px-3 py-2 align-top">
                        <Button
                          type="button"
                          variant={m.isPublic ? "default" : "outline"}
                          size="sm"
                          disabled={busyId === m.id}
                          onClick={() => void handleToggleVisibility(m)}
                          className="h-7 px-2.5 font-mono text-3xs"
                        >
                          {m.isPublic ? "Public AI" : "Private Only"}
                        </Button>
                      </td>
                      <td className="px-3 py-2 align-top">
                        <div className="flex items-center gap-1.5">
                          {onSelectMemory && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => onSelectMemory(m)}
                              className="h-6 px-2 text-3xs"
                            >
                              Inspect
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={busyId === m.id}
                            onClick={() => void handleDeleteMemory(m.id)}
                            className="h-6 px-2 text-3xs text-red hover:bg-red/10"
                          >
                            <Trash2 className="size-3" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
