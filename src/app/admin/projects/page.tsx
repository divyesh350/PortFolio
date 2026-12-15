/**
 * @file page.tsx
 * @description Projects Management Page — Portfolio Command Deck CMS.
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import { FolderKanban, Pencil, Plus, Trash2 } from "lucide-react";

import { PageHeader } from "@/components/admin/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

interface Project {
  id: string;
  title: string;
  slug: string;
  summary: string;
  techStack: string[];
  liveUrl: string | null;
  repoUrl: string | null;
  isPublished: boolean;
  isFeatured: boolean;
  sortOrder: number;
  createdAt: string;
}

const EMPTY_FORM = {
  title: "",
  slug: "",
  summary: "",
  techStack: "",
  liveUrl: "",
  repoUrl: "",
  isPublished: true,
  isFeatured: true,
};

export default function ProjectsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [formData, setFormData] = useState(EMPTY_FORM);

  const fetchProjects = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/projects");
      if (res.ok) {
        setProjects(await res.json());
        setErrorBanner(null);
      } else {
        setErrorBanner("Failed to load projects.");
      }
    } catch {
      setErrorBanner("Unable to reach API while loading projects.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await fetchProjects();
    })();
  }, [fetchProjects]);

  const resetForm = () => {
    setFormData(EMPTY_FORM);
    setEditingProject(null);
  };

  const handleOpenCreate = () => {
    resetForm();
    setShowForm(true);
  };

  const handleEdit = (project: Project) => {
    setEditingProject(project);
    setFormData({
      title: project.title,
      slug: project.slug,
      summary: project.summary,
      techStack: project.techStack.join(", "),
      liveUrl: project.liveUrl || "",
      repoUrl: project.repoUrl || "",
      isPublished: project.isPublished,
      isFeatured: project.isFeatured,
    });
    setShowForm(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorBanner(null);
    setIsSaving(true);

    const payload = {
      title: formData.title.trim(),
      slug: formData.slug.trim(),
      summary: formData.summary.trim(),
      techStack: formData.techStack
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      liveUrl: formData.liveUrl.trim() || null,
      repoUrl: formData.repoUrl.trim() || null,
      isPublished: formData.isPublished,
      isFeatured: formData.isFeatured,
      ...(editingProject ? {} : { confirmDuplicate: false }),
    };

    const url = editingProject
      ? `/api/admin/projects/${editingProject.id}`
      : "/api/admin/projects";
    const method = editingProject ? "PATCH" : "POST";

    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        setShowForm(false);
        resetForm();
        await fetchProjects();
      } else {
        const err = await res.json().catch(() => null);
        setErrorBanner(err?.error || err?.detail || "Failed to save project.");
      }
    } catch {
      setErrorBanner("Network error while saving project.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this project?")) return;
    setErrorBanner(null);
    try {
      const res = await fetch(`/api/admin/projects/${id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        await fetchProjects();
      } else {
        setErrorBanner("Failed to delete project.");
      }
    } catch {
      setErrorBanner("Network error while deleting project.");
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Portfolio CMS"
        title="Projects"
        description="Manage featured portfolio work, summaries, tech stacks, and publication state."
        actions={
          <Button variant="primary" onClick={handleOpenCreate}>
            <Plus className="size-4" aria-hidden="true" />
            <span>Add Project</span>
          </Button>
        }
      />

      {errorBanner ? (
        <div
          role="alert"
          className="rounded-lg border border-cd-bad/40 bg-cd-bad/10 px-4 py-2.5 text-xs text-cd-bad"
        >
          {errorBanner}
        </div>
      ) : null}

      {isLoading ? (
        <div className="rounded-xl border border-cd-line bg-cd-surface p-8 text-center font-mono text-xs text-cd-muted">
          Loading projects…
        </div>
      ) : projects.length === 0 ? (
        <EmptyState
          icon={<FolderKanban className="size-4" />}
          title="No projects yet"
          description="Add your first portfolio project to display it in the Selected Work track."
          action={
            <Button variant="primary" onClick={handleOpenCreate}>
              <Plus className="size-4" aria-hidden="true" />
              <span>Add Project</span>
            </Button>
          }
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Title</TableHead>
              <TableHead>Slug</TableHead>
              <TableHead>Tech Stack</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Order</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {projects.map((project) => (
              <TableRow key={project.id}>
                <TableCell>
                  <div className="font-medium text-cd-text">
                    {project.title}
                  </div>
                  <div className="max-w-xs truncate text-xs text-cd-muted">
                    {project.summary}
                  </div>
                </TableCell>
                <TableCell className="font-mono text-xs text-cd-muted">
                  {project.slug}
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1">
                    {project.techStack.slice(0, 3).map((tech) => (
                      <Badge key={tech} tone="muted">
                        {tech}
                      </Badge>
                    ))}
                    {project.techStack.length > 3 ? (
                      <Badge tone="muted">
                        +{project.techStack.length - 3}
                      </Badge>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1.5">
                    <Badge dot tone={project.isPublished ? "ok" : "muted"}>
                      {project.isPublished ? "Published" : "Draft"}
                    </Badge>
                    {project.isFeatured ? (
                      <Badge tone="signal">Featured</Badge>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell className="font-mono text-xs text-cd-muted">
                  {project.sortOrder}
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex items-center justify-end gap-1.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleEdit(project)}
                    >
                      <Pencil className="size-3.5" aria-hidden="true" />
                      <span>Edit</span>
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => handleDelete(project.id)}
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                      <span>Delete</span>
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <Dialog
        open={showForm}
        onOpenChange={(open) => {
          setShowForm(open);
          if (!open) resetForm();
        }}
      >
        <DialogContent title={editingProject ? "Edit Project" : "Add Project"}>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Title *">
                <Input
                  type="text"
                  required
                  value={formData.title}
                  onChange={(e) =>
                    setFormData({ ...formData, title: e.target.value })
                  }
                />
              </Field>
              <Field label="Slug *">
                <Input
                  type="text"
                  required
                  value={formData.slug}
                  onChange={(e) =>
                    setFormData({ ...formData, slug: e.target.value })
                  }
                  placeholder="project-slug"
                />
              </Field>
            </div>

            <Field label="Summary *">
              <Textarea
                required
                rows={3}
                value={formData.summary}
                onChange={(e) =>
                  setFormData({ ...formData, summary: e.target.value })
                }
              />
            </Field>

            <Field label="Tech Stack" hint="comma-separated">
              <Input
                type="text"
                required
                value={formData.techStack}
                onChange={(e) =>
                  setFormData({ ...formData, techStack: e.target.value })
                }
                placeholder="React, TypeScript, Next.js, Tailwind"
              />
            </Field>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Live URL">
                <Input
                  type="url"
                  value={formData.liveUrl}
                  onChange={(e) =>
                    setFormData({ ...formData, liveUrl: e.target.value })
                  }
                />
              </Field>
              <Field label="Repo URL">
                <Input
                  type="url"
                  value={formData.repoUrl}
                  onChange={(e) =>
                    setFormData({ ...formData, repoUrl: e.target.value })
                  }
                />
              </Field>
            </div>

            <div className="flex flex-wrap items-center gap-6 pt-1">
              <label className="flex cursor-pointer items-center gap-2 text-compact text-cd-text">
                <input
                  type="checkbox"
                  checked={formData.isPublished}
                  onChange={(e) =>
                    setFormData({ ...formData, isPublished: e.target.checked })
                  }
                  className="size-4 accent-cd-btn-bg"
                />
                Published
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-compact text-cd-text">
                <input
                  type="checkbox"
                  checked={formData.isFeatured}
                  onChange={(e) =>
                    setFormData({ ...formData, isFeatured: e.target.checked })
                  }
                  className="size-4 accent-cd-btn-bg"
                />
                Featured
              </label>
            </div>

            <div className="flex justify-end gap-2.5 border-t border-cd-line pt-4">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setShowForm(false);
                  resetForm();
                }}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={isSaving}>
                {isSaving
                  ? "Saving…"
                  : editingProject
                    ? "Save Changes"
                    : "Create Project"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
