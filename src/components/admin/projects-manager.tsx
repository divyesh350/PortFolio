"use client";

import { useEffect, useState } from "react";

import { apiFetchJson } from "@/lib/http/api-client";
import { slugify } from "@/lib/slugify";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";

interface AdminProject {
  id: string;
  slug: string;
  title: string;
  summary: string;
  techStack: string[];
  liveUrl: string | null;
  repoUrl: string | null;
  isFeatured: boolean;
  isPublished: boolean;
  sortOrder: number;
}

const emptyForm = {
  title: "",
  slug: "",
  summary: "",
  techStack: "",
  liveUrl: "",
  repoUrl: "",
  isFeatured: true,
  isPublished: true,
};

export function ProjectsManager() {
  const [projects, setProjects] = useState<AdminProject[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      const rows = await apiFetchJson<AdminProject[]>("/api/admin/projects");
      setProjects(rows);
    } catch {
      setError("Failed to load projects");
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void apiFetchJson<AdminProject[]>("/api/admin/projects", {
      signal: controller.signal,
    })
      .then((rows) => {
        if (!controller.signal.aborted) {
          setProjects(rows);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError("Failed to load projects");
        }
      });
    return () => controller.abort();
  }, []);

  async function saveProject() {
    setError(null);
    const payload = {
      title: form.title,
      slug: form.slug || slugify(form.title),
      summary: form.summary,
      techStack: form.techStack
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
      liveUrl: form.liveUrl || null,
      repoUrl: form.repoUrl || null,
      isFeatured: form.isFeatured,
      isPublished: form.isPublished,
    };

    const url = editingId
      ? `/api/admin/projects/${editingId}`
      : "/api/admin/projects";
    const method = editingId ? "PATCH" : "POST";

    const response = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      setError("Save failed");
      return;
    }

    setForm(emptyForm);
    setEditingId(null);
    await load();
  }

  async function deleteProject(id: string) {
    if (!window.confirm("Delete this project?")) {
      return;
    }

    await fetch(`/api/admin/projects/${id}`, { method: "DELETE" });
    await load();
  }

  async function moveProject(id: string, direction: "up" | "down") {
    const index = projects.findIndex((project) => project.id === id);
    if (index < 0) {
      return;
    }

    const target = direction === "up" ? index - 1 : index + 1;
    if (target < 0 || target >= projects.length) {
      return;
    }

    const ordered = [...projects];
    const [item] = ordered.splice(index, 1);
    if (!item) return;
    ordered.splice(target, 0, item);

    await fetch("/api/admin/projects/reorder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orderedIds: ordered.map((project) => project.id),
      }),
    });
    await load();
  }

  return (
    <div className="space-y-8">
      <section className="rounded-lg border border-line bg-surface/60 p-4">
        <h2 className="mb-4 font-display text-lg font-bold uppercase">
          {editingId ? "Edit project" : "New project"}
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            placeholder="Title"
            value={form.title}
            onChange={(event) =>
              setForm((prev) => ({
                ...prev,
                title: event.target.value,
                slug: prev.slug || slugify(event.target.value),
              }))
            }
          />
          <Input
            placeholder="Slug"
            value={form.slug}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, slug: event.target.value }))
            }
          />
          <Textarea
            className="sm:col-span-2"
            placeholder="Summary"
            value={form.summary}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, summary: event.target.value }))
            }
          />
          <Input
            placeholder="Tech stack (comma-separated)"
            value={form.techStack}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, techStack: event.target.value }))
            }
          />
          <Input
            placeholder="Live URL (optional)"
            value={form.liveUrl}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, liveUrl: event.target.value }))
            }
          />
          <Input
            placeholder="Repo URL (optional)"
            value={form.repoUrl}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, repoUrl: event.target.value }))
            }
          />
          <div className="flex flex-wrap gap-4">
            <Switch
              checked={form.isPublished}
              onCheckedChange={(checked) =>
                setForm((prev) => ({ ...prev, isPublished: checked }))
              }
              label="Published"
            />
            <Switch
              checked={form.isFeatured}
              onCheckedChange={(checked) =>
                setForm((prev) => ({ ...prev, isFeatured: checked }))
              }
              label="Featured"
            />
          </div>
          {error ? <p className="text-sm text-red">{error}</p> : null}
          <div className="flex gap-2">
            <Button
              type="button"
              variant="primary"
              className="w-full sm:w-auto"
              onClick={() => void saveProject()}
            >
              {editingId ? "Update" : "Create"}
            </Button>
            {editingId ? (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setEditingId(null);
                  setForm(emptyForm);
                }}
              >
                Cancel
              </Button>
            ) : null}
          </div>
        </div>
      </section>

      <section className="space-y-3">
        {projects.length === 0 ? (
          <div className="rounded-lg border border-line bg-surface/30 p-8 text-center">
            <p className="text-sm text-mute">
              No projects found. Create your first project using the form above.
            </p>
          </div>
        ) : (
          projects.map((project) => (
            <article
              key={project.id}
              className="flex flex-col gap-3 rounded-lg border border-line bg-surface/40 p-4 md:flex-row md:items-start md:justify-between"
            >
              <div className="min-w-0 flex-1">
                <h3 className="font-display text-xl font-bold">
                  {project.title}
                </h3>
                <p className="mt-1 text-sm text-ink-body">{project.summary}</p>
                <div className="mt-2 flex flex-wrap gap-1">
                  {project.techStack.map((tech) => (
                    <Badge key={tech}>{tech}</Badge>
                  ))}
                </div>
                <div className="mt-2 flex gap-2 text-xs text-mute">
                  <span>{project.isPublished ? "Published" : "Draft"}</span>
                  <span>{project.isFeatured ? "Featured" : "Standard"}</span>
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  className="min-h-9"
                  onClick={() => void moveProject(project.id, "up")}
                >
                  Up
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="min-h-9"
                  onClick={() => void moveProject(project.id, "down")}
                >
                  Down
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setEditingId(project.id);
                    setForm({
                      title: project.title,
                      slug: project.slug,
                      summary: project.summary,
                      techStack: project.techStack.join(", "),
                      liveUrl: project.liveUrl ?? "",
                      repoUrl: project.repoUrl ?? "",
                      isFeatured: project.isFeatured,
                      isPublished: project.isPublished,
                    });
                  }}
                >
                  Edit
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  onClick={() => void deleteProject(project.id)}
                >
                  Delete
                </Button>
              </div>
            </article>
          ))
        )}
      </section>
    </div>
  );
}
