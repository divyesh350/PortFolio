/**
 * @file memory-inspector.tsx
 * @description Admin UI for semantic knowledge memory management, pgvector inspection,
 *              category filtering, real-time search, and safe embedding writes.
 *
 * @responsibilities
 * - Display existing knowledge embeddings with category badges and vector metadata.
 * - Provide instant text search and category filtering.
 * - Add new memory records with server-side vector generation.
 * - Edit memory records with re-embedding safeguards against content/vector drift.
 * - Soft-delete memory items safely.
 *
 * @dependencies
 * - src/components/ui/button.tsx: Button UI
 * - src/components/ui/card.tsx: Container card
 * - src/components/ui/input.tsx: Search & category inputs
 * - src/components/ui/textarea.tsx: Content input
 * - src/components/ui/badge.tsx: Category badges
 * - src/server/actions/jarvis.actions.ts: Memory CRUD server actions
 *
 * @usedBy
 * - src/components/admin/brain/brain-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatIstDate } from "@/lib/ist-format";
import {
  addMemoryAction,
  deleteMemoryAction,
  fetchMemoriesAction,
  updateMemoryAction,
} from "@/server/actions/jarvis.actions";
import type { KnowledgeMemoryItem } from "@/server/jarvis/memory-repository";

interface MemoryInspectorProps {
  initialMemories: KnowledgeMemoryItem[];
  onMemoriesUpdated?: (memories: KnowledgeMemoryItem[]) => void;
  initialCategory?: string;
  initialSearch?: string;
  focusedMemoryId?: string | null;
}

const CATEGORIES = ["all", "career", "finance", "habit", "venture", "personal"];

export function MemoryInspector({
  initialMemories,
  onMemoriesUpdated,
  initialCategory = "all",
  initialSearch = "",
  focusedMemoryId = null,
}: MemoryInspectorProps) {
  const [memories, setMemories] =
    useState<KnowledgeMemoryItem[]>(initialMemories);
  const [searchQuery, setSearchQuery] = useState(initialSearch);
  const [selectedCategory, setSelectedCategory] = useState(initialCategory);

  const [isAdding, setIsAdding] = useState(false);
  const [newContent, setNewContent] = useState("");
  const [newCategory, setNewCategory] = useState("career");

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState("");
  const [editCategory, setEditCategory] = useState("");

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [isPending, startTransition] = useTransition();

  const reloadMemories = (cat = selectedCategory, search = searchQuery) => {
    startTransition(async () => {
      const res = await fetchMemoriesAction(
        cat === "all" ? undefined : cat,
        search.trim() ? search.trim() : undefined,
      );
      if (res.success && res.memories) {
        setMemories(res.memories);
        onMemoriesUpdated?.(res.memories);
      }
    });
  };

  const handleCategoryChange = (cat: string) => {
    setSelectedCategory(cat);
    reloadMemories(cat, searchQuery);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    reloadMemories(selectedCategory, searchQuery);
  };

  const handleAddSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newContent.trim()) {
      setErrorMessage("Content cannot be empty.");
      return;
    }

    setErrorMessage(null);
    setStatusMessage(null);

    startTransition(async () => {
      const res = await addMemoryAction({
        content: newContent.trim(),
        category: newCategory.trim().toLowerCase(),
      });

      if (!res.success || !res.memories) {
        setErrorMessage(
          res.error ||
            "Failed to embed and save memory. Please verify GEMINI_API_KEY.",
        );
        return;
      }

      setMemories(res.memories);
      onMemoriesUpdated?.(res.memories);
      setNewContent("");
      setIsAdding(false);
      setStatusMessage("Memory created with locked gemini-embedding-2 vector!");
    });
  };

  const handleStartEdit = (mem: KnowledgeMemoryItem) => {
    setEditingId(mem.id);
    setEditContent(mem.content);
    setEditCategory(mem.category);
  };

  const handleSaveEdit = (id: string) => {
    if (!editContent.trim()) {
      setErrorMessage("Content cannot be empty.");
      return;
    }

    setErrorMessage(null);
    setStatusMessage(null);

    startTransition(async () => {
      const res = await updateMemoryAction({
        id,
        content: editContent.trim(),
        category: editCategory.trim().toLowerCase(),
      });

      if (!res.success || !res.memories) {
        setErrorMessage(
          res.error ||
            "Failed to re-embed and update memory. Existing record was left unchanged.",
        );
        return;
      }

      setMemories(res.memories);
      onMemoriesUpdated?.(res.memories);
      setEditingId(null);
      setStatusMessage("Memory updated and vector refreshed successfully!");
    });
  };

  const handleDelete = (id: string) => {
    setErrorMessage(null);
    setStatusMessage(null);

    startTransition(async () => {
      const res = await deleteMemoryAction({ id });
      if (!res.success || !res.memories) {
        setErrorMessage(res.error || "Failed to soft-delete memory.");
        return;
      }

      setMemories(res.memories);
      onMemoriesUpdated?.(res.memories);
      setStatusMessage("Memory soft-deleted.");
    });
  };

  const getCategoryColor = (cat: string) => {
    switch (cat.toLowerCase()) {
      case "career":
        return "border-arc/60 bg-arc/10 text-arc";
      case "finance":
        return "border-line-strong bg-ink/10 text-ink";
      case "habit":
        return "border-arc/60 bg-arc/10 text-arc";
      case "venture":
        return "border-line-strong bg-ink/10 text-ink";
      case "personal":
        return "border-ink/40 bg-ink/10 text-ink";
      default:
        return "border-line text-mute";
    }
  };

  return (
    <div className="space-y-6">
      {/* Alert Messages */}
      {errorMessage && (
        <div className="rounded-lg border border-red/40 bg-red/10 px-4 py-3 text-sm text-red">
          {errorMessage}
        </div>
      )}
      {statusMessage && (
        <div className="rounded-lg border border-arc/40 bg-arc/10 px-4 py-3 text-sm text-arc">
          {statusMessage}
        </div>
      )}

      {/* Header & Filter Controls */}
      <Card className="space-y-4 border-line">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-2xl font-black text-ink uppercase">
              Knowledge Memory Inspector
            </h3>
            <p className="mt-1 text-xs text-mute">
              Semantic vectors locked to <strong>gemini-embedding-2</strong>{" "}
              (768 dims). Top 5 retrieved via cosine distance during chat.
            </p>
          </div>
          <Button
            type="button"
            onClick={() => setIsAdding(!isAdding)}
            className="bg-cd-btn-bg font-bold text-bg hover:bg-white"
          >
            {isAdding ? "Close Form" : "+ Add Knowledge Memory"}
          </Button>
        </div>

        {/* Add Memory Form */}
        {isAdding && (
          <form
            onSubmit={handleAddSubmit}
            className="space-y-3 rounded-lg border border-line-strong bg-ink/10 p-4"
          >
            <div className="flex items-center justify-between">
              <span className="font-display text-sm font-bold text-ink uppercase">
                Add New Durable Knowledge Fact
              </span>
              <span className="font-mono text-xs text-mute">
                Model: gemini-embedding-2 (768d)
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div className="space-y-1 sm:col-span-1">
                <label className="font-mono text-xs text-mute uppercase">
                  Category
                </label>
                <select
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                  className="min-h-10 w-full rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink focus-visible:ring-2 focus-visible:ring-ink focus-visible:outline-hidden"
                >
                  <option value="career">Career</option>
                  <option value="finance">Finance</option>
                  <option value="habit">Habit</option>
                  <option value="venture">Venture</option>
                  <option value="personal">Personal</option>
                </select>
              </div>

              <div className="space-y-1 sm:col-span-3">
                <label className="font-mono text-xs text-mute uppercase">
                  Content Statement
                </label>
                <Input
                  value={newContent}
                  onChange={(e) => setNewContent(e.target.value)}
                  placeholder="e.g. Divyesh maintains an active debt repayment allocation targeting zero-interest accounts first."
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setIsAdding(false)}
                disabled={isPending}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isPending || !newContent.trim()}
                className="bg-cd-btn-bg font-bold text-bg hover:bg-white"
              >
                {isPending ? "Generating Vector..." : "Embed & Save"}
              </Button>
            </div>
          </form>
        )}

        {/* Search & Category Filter Bar */}
        <div className="flex flex-col items-stretch justify-between gap-3 pt-2 sm:flex-row sm:items-center">
          {/* Category Tabs */}
          <div className="flex flex-wrap items-center gap-1.5">
            {CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => handleCategoryChange(cat)}
                className={`rounded-sm px-2.5 py-1 font-mono text-xs uppercase transition-colors ${
                  selectedCategory === cat
                    ? "border border-line-strong bg-surface font-bold text-ink"
                    : "text-mute hover:bg-surface/50 hover:text-ink"
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          {/* Search Input */}
          <form
            onSubmit={handleSearchSubmit}
            className="flex max-w-sm items-center gap-2"
          >
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search content..."
              className="text-xs"
            />
            <Button type="submit" size="sm" disabled={isPending}>
              Filter
            </Button>
          </form>
        </div>
      </Card>

      {/* Memory Rows List */}
      <div className="space-y-3">
        {memories.length === 0 ? (
          <Card className="border-line py-8 text-center text-sm text-mute">
            No active knowledge memory entries found. Add your first memory
            above or run test chat to trigger inline extraction.
          </Card>
        ) : (
          memories
            .filter((mem) => {
              if (
                selectedCategory !== "all" &&
                mem.category.toLowerCase() !== selectedCategory.toLowerCase()
              ) {
                return false;
              }
              if (
                searchQuery.trim() &&
                !mem.content
                  .toLowerCase()
                  .includes(searchQuery.trim().toLowerCase())
              ) {
                return false;
              }
              return true;
            })
            .map((mem) => (
              <Card
                key={mem.id}
                className={`space-y-3 border-line p-4 transition-colors hover:border-line/90 ${
                  focusedMemoryId === mem.id
                    ? "border-line-strong bg-ink/10"
                    : ""
                }`}
              >
                {editingId === mem.id ? (
                  /* Edit Mode */
                  <div className="space-y-3">
                    <div className="flex items-center gap-3">
                      <select
                        value={editCategory}
                        onChange={(e) => setEditCategory(e.target.value)}
                        className="rounded-sm border border-line bg-surface px-2 py-1 text-xs text-ink"
                      >
                        <option value="career">Career</option>
                        <option value="finance">Finance</option>
                        <option value="habit">Habit</option>
                        <option value="venture">Venture</option>
                        <option value="personal">Personal</option>
                      </select>
                      <span className="font-mono text-xs text-mute">
                        Re-embedding will occur automatically before write.
                      </span>
                    </div>
                    <Textarea
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      rows={2}
                    />
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setEditingId(null)}
                        disabled={isPending}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => handleSaveEdit(mem.id)}
                        disabled={isPending}
                        className="bg-arc font-bold text-bg hover:bg-arc/90"
                      >
                        {isPending ? "Re-embedding..." : "Save Changes"}
                      </Button>
                    </div>
                  </div>
                ) : (
                  /* View Mode */
                  <div className="flex flex-col items-start justify-between gap-3 sm:flex-row">
                    <div className="flex-1 space-y-1.5">
                      <div className="flex items-center gap-2">
                        <Badge className={getCategoryColor(mem.category)}>
                          {mem.category.toUpperCase()}
                        </Badge>
                        <span className="font-mono text-2xs text-mute">
                          {mem.embeddingModel} • {mem.dimensions}d
                        </span>
                        <span className="font-mono text-2xs text-mute">
                          {formatIstDate(mem.createdAt)}
                        </span>
                      </div>
                      <p className="text-sm/relaxed text-ink/90">
                        {mem.content}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5 self-end sm:self-center">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => handleStartEdit(mem)}
                        className="text-xs text-mute hover:text-ink"
                      >
                        Edit
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => handleDelete(mem.id)}
                        disabled={isPending}
                        className="text-xs text-mute hover:text-red"
                      >
                        Delete
                      </Button>
                    </div>
                  </div>
                )}
              </Card>
            ))
        )}
      </div>
    </div>
  );
}
