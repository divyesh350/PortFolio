/**
 * @file page.tsx
 * @description JARVIS Skills Management — monochrome Command Deck workspace
 *              for creating, pinning, and executing skills with live telemetry.
 */

"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import { Pencil, Play, Plus, Square, Star, Trash2, Zap } from "lucide-react";
import {
  JarvisPageShell,
  JarvisStatusBanner,
  type JarvisBannerNotice,
} from "@/components/jarvis/jarvis-hud-nav";
import { PageHeader } from "@/components/admin/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { StatStrip, type StatStripItem } from "@/components/ui/stat-strip";
import { formatIstDateTime } from "@/lib/ist-format";

interface Skill {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: string;
  vaultPath?: string;
  isPinnedToDeck: boolean;
  lifecycleStage: string;
  lastRunAt: string | null;
  lastRunStatus: string | null;
}

export default function SkillsPage() {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingSkill, setEditingSkill] = useState<Skill | null>(null);
  const [runningSlug, setRunningSlug] = useState<string | null>(null);
  const runAbortRef = useRef<AbortController | null>(null);
  const [notice, setNotice] = useState<JarvisBannerNotice | null>(null);
  const [formData, setFormData] = useState({
    slug: "",
    name: "",
    description: "",
    category: "ops",
    vaultPath: "",
    isPinnedToDeck: true,
  });

  const fetchSkills = useCallback(async () => {
    try {
      const res = await fetch("/api/jarvis/skills", { cache: "no-store" });
      if (res.ok) {
        setSkills((await res.json()) as Skill[]);
      }
    } catch {
      setNotice({ tone: "bad", text: "Failed to fetch skills." });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/jarvis/skills", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<Skill[]>) : null))
      .then((data) => {
        if (active && data) setSkills(data);
      })
      .catch(() => {
        if (active) setNotice({ tone: "bad", text: "Failed to fetch skills." });
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const resetForm = () => {
    setFormData({
      slug: "",
      name: "",
      description: "",
      category: "ops",
      vaultPath: "",
      isPinnedToDeck: true,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = editingSkill
      ? `/api/jarvis/skills/${editingSkill.slug}`
      : "/api/jarvis/skills";
    const method = editingSkill ? "PATCH" : "POST";

    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(formData),
    });

    if (res.ok) {
      setShowForm(false);
      setEditingSkill(null);
      resetForm();
      setNotice({
        tone: "ok",
        text: editingSkill ? "Skill updated." : "Skill created.",
      });
      await fetchSkills();
    } else {
      const err = (await res.json().catch(() => ({}))) as { detail?: string };
      setNotice({
        tone: "bad",
        text: err.detail || "Failed to save skill.",
      });
    }
  };

  const handleEdit = (skill: Skill) => {
    setEditingSkill(skill);
    setFormData({
      slug: skill.slug,
      name: skill.name,
      description: skill.description,
      category: skill.category,
      vaultPath: skill.vaultPath || "",
      isPinnedToDeck: skill.isPinnedToDeck,
    });
    setShowForm(true);
  };

  const handleStopRun = () => {
    runAbortRef.current?.abort();
    runAbortRef.current = null;
    setRunningSlug(null);
    setNotice({ tone: "ok", text: "Skill execution stopped." });
    void fetch("/api/jarvis/runs/cancel-active", { method: "POST" }).catch(
      () => {},
    );
  };

  const handleRun = async (slug: string) => {
    setRunningSlug(slug);
    runAbortRef.current?.abort();
    const ctrl = new AbortController();
    runAbortRef.current = ctrl;
    try {
      const res = await fetch(`/api/jarvis/skills/${slug}/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "auto", effort: "medium" }),
        signal: ctrl.signal,
      });
      if (res.ok) {
        const data = (await res.json()) as {
          status: string;
          cancelled?: boolean;
          summary?: string;
        };
        if (data.cancelled || ctrl.signal.aborted) return;
        setNotice({
          tone: "ok",
          text: `Skill '${slug}' ${data.status}. Artifact saved & broadcasted to Today.`,
        });
        await fetchSkills();
      } else {
        setNotice({ tone: "bad", text: `Failed to run skill '${slug}'.` });
      }
    } catch (err) {
      if (
        ctrl.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      setNotice({ tone: "bad", text: `Failed to run skill '${slug}'.` });
    } finally {
      if (runAbortRef.current === ctrl) {
        runAbortRef.current = null;
      }
      setRunningSlug(null);
    }
  };

  const handleDelete = async (slug: string) => {
    const res = await fetch(`/api/jarvis/skills/${slug}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: `Deleted skill '${slug}'.` });
      await fetchSkills();
    } else {
      setNotice({ tone: "bad", text: "Failed to delete skill." });
    }
  };

  const pinnedCount = skills.filter((s) => s.isPinnedToDeck).length;
  const provenCount = skills.filter(
    (s) => s.lifecycleStage === "proven" || s.lastRunStatus === "completed",
  ).length;

  const stats: StatStripItem[] = [
    { id: "total", label: "Skills", value: skills.length, sublabel: "Total" },
    {
      id: "pinned",
      label: "Pinned to Deck",
      value: pinnedCount,
      sublabel: "Shown on Today",
      href: "/today",
    },
    {
      id: "proven",
      label: "Executed",
      value: provenCount,
      sublabel: "Completed / proven",
      tone: provenCount > 0 ? "ok" : "default",
    },
    {
      id: "artifacts",
      label: "Outputs",
      value: "View",
      sublabel: "Open Artifacts",
      href: "/artifacts",
    },
  ];

  return (
    <JarvisPageShell>
      <PageHeader
        eyebrow="JARVIS · Automation"
        title="Skills Deck"
        description="Define reusable JARVIS skills backed by Obsidian instructions and trigger live runs."
        actions={
          <Button
            variant="primary"
            onClick={() => {
              setEditingSkill(null);
              resetForm();
              setShowForm(true);
            }}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            <span>Add Skill</span>
          </Button>
        }
      />

      <JarvisStatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      <StatStrip items={stats} className="mb-6" />

      <div className="overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
        {isLoading ? (
          <div className="p-8 text-center font-mono text-xs text-cd-muted">
            Loading skills…
          </div>
        ) : skills.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<Zap className="size-4" aria-hidden="true" />}
              title="No skills configured yet"
              description="Add a skill to pin it to Today's Neural Core deck and run it on demand."
              action={
                <Button
                  variant="primary"
                  onClick={() => {
                    setEditingSkill(null);
                    resetForm();
                    setShowForm(true);
                  }}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>Create first skill</span>
                </Button>
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="border-b border-cd-line bg-cd-bg/60 font-mono text-3xs tracking-label text-cd-muted uppercase">
                <tr>
                  <th className="px-5 py-3">Skill</th>
                  <th className="px-5 py-3">Category</th>
                  <th className="px-5 py-3">Stage</th>
                  <th className="px-5 py-3">Last Run</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-cd-line text-sm">
                {skills.map((skill) => (
                  <tr
                    key={skill.id}
                    className="transition-colors hover:bg-cd-surface-2/60"
                  >
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-cd-text">
                          {skill.name}
                        </span>
                        {skill.isPinnedToDeck ? (
                          <Star
                            className="size-3 text-cd-text"
                            aria-label="Pinned to Today deck"
                          />
                        ) : null}
                      </div>
                      <div className="font-mono text-3xs text-cd-muted">
                        /{skill.slug} · {skill.description}
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      <Badge>{skill.category}</Badge>
                    </td>
                    <td className="px-5 py-3.5">
                      <Badge
                        dot
                        tone={
                          skill.lifecycleStage === "proven"
                            ? "ok"
                            : skill.lifecycleStage === "automated"
                              ? "signal"
                              : "default"
                        }
                      >
                        {skill.lifecycleStage}
                      </Badge>
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-cd-muted">
                      {skill.lastRunAt
                        ? formatIstDateTime(skill.lastRunAt) || "Recent"
                        : "Never"}
                      {skill.lastRunStatus ? ` (${skill.lastRunStatus})` : ""}
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {runningSlug === skill.slug ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={handleStopRun}
                          >
                            <Square
                              className="size-3 fill-current"
                              aria-hidden="true"
                            />
                            <span>Stop</span>
                          </Button>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void handleRun(skill.slug)}
                          >
                            <Play className="size-3" aria-hidden="true" />
                            <span>Run</span>
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleEdit(skill)}
                          aria-label={`Edit ${skill.name}`}
                        >
                          <Pencil className="size-3.5" aria-hidden="true" />
                        </Button>
                        <ConfirmDialog
                          title="Delete skill"
                          description={`Delete skill "${skill.name}"?`}
                          onConfirm={() => void handleDelete(skill.slug)}
                          trigger={
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`Delete ${skill.name}`}
                            >
                              <Trash2 className="size-3.5 text-cd-muted hover:text-cd-bad" />
                            </Button>
                          }
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="mt-4 flex justify-end">
        <Link
          href="/today"
          className="font-mono text-3xs text-cd-muted uppercase no-underline hover:text-cd-text"
        >
          Watch live runs on Today Neural Core →
        </Link>
      </div>

      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent title={editingSkill ? "Edit Skill" : "Add Skill"}>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                  Slug *
                </label>
                <input
                  type="text"
                  required
                  value={formData.slug}
                  onChange={(e) =>
                    setFormData({ ...formData, slug: e.target.value })
                  }
                  disabled={!!editingSkill}
                  placeholder="daily-brief"
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text disabled:opacity-60"
                />
              </div>
              <div>
                <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                  Name *
                </label>
                <input
                  type="text"
                  required
                  value={formData.name}
                  onChange={(e) =>
                    setFormData({ ...formData, name: e.target.value })
                  }
                  placeholder="Daily Brief"
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-xs text-cd-text outline-none focus:border-cd-text"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Description *
              </label>
              <textarea
                required
                rows={3}
                value={formData.description}
                onChange={(e) =>
                  setFormData({ ...formData, description: e.target.value })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-xs text-cd-text outline-none focus:border-cd-text"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                  Category
                </label>
                <select
                  value={formData.category}
                  onChange={(e) =>
                    setFormData({ ...formData, category: e.target.value })
                  }
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                >
                  <option value="ops">Operations</option>
                  <option value="dev">Development</option>
                  <option value="research">Research</option>
                  <option value="writing">Writing</option>
                  <option value="analysis">Analysis</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                  Obsidian Skill Path
                </label>
                <input
                  type="text"
                  value={formData.vaultPath}
                  onChange={(e) =>
                    setFormData({ ...formData, vaultPath: e.target.value })
                  }
                  placeholder="90-Skills/daily-brief.md"
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
                />
              </div>
            </div>
            <label className="flex items-center gap-2 font-mono text-xs text-cd-muted">
              <input
                type="checkbox"
                checked={formData.isPinnedToDeck}
                onChange={(e) =>
                  setFormData({ ...formData, isPinnedToDeck: e.target.checked })
                }
                className="accent-white"
              />
              <span>Pin to Today Neural Core deck</span>
            </label>
            <div className="flex justify-end gap-2 border-t border-cd-line pt-4">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setShowForm(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary">
                {editingSkill ? "Save Changes" : "Create Skill"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </JarvisPageShell>
  );
}
