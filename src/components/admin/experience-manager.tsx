"use client";

import { useEffect, useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { apiFetchJson } from "@/lib/http/api-client";

interface AdminExperience {
  id: string;
  role: string;
  company: string;
  companyUrl: string | null;
  location: string;
  employmentType: string | null;
  period: string;
  isCurrent: boolean;
  summary: string | null;
  highlights: string[];
  techStack: string[];
  isPublished: boolean;
  sortOrder: number;
}

const emptyForm = {
  role: "",
  company: "",
  companyUrl: "",
  location: "",
  employmentType: "",
  period: "",
  isCurrent: false,
  summary: "",
  highlights: "",
  techStack: "",
  isPublished: true,
};

export function ExperienceManager() {
  const [experiences, setExperiences] = useState<AdminExperience[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLDivElement | null>(null);

  async function load() {
    try {
      const rows = await apiFetchJson<AdminExperience[]>(
        "/api/admin/experience",
      );
      setExperiences(rows);
    } catch {
      setError("Failed to load experience");
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void apiFetchJson<AdminExperience[]>("/api/admin/experience", {
      signal: controller.signal,
    })
      .then((rows) => {
        if (!controller.signal.aborted) {
          setExperiences(rows);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError("Failed to load experience");
        }
      });
    return () => controller.abort();
  }, []);

  async function saveExperience() {
    setError(null);
    const payload = {
      role: form.role,
      company: form.company,
      companyUrl: form.companyUrl || null,
      location: form.location,
      employmentType: form.employmentType || null,
      period: form.period,
      isCurrent: form.isCurrent,
      summary: form.summary || null,
      highlights: form.highlights
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
      techStack: form.techStack
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
      isPublished: form.isPublished,
    };

    const url = editingId
      ? `/api/admin/experience/${editingId}`
      : "/api/admin/experience";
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

  async function deleteExperience(id: string) {
    if (!window.confirm("Delete this experience entry?")) {
      return;
    }

    await fetch(`/api/admin/experience/${id}`, { method: "DELETE" });
    await load();
  }

  async function moveExperience(id: string, direction: "up" | "down") {
    const index = experiences.findIndex((entry) => entry.id === id);
    if (index < 0) {
      return;
    }

    const target = direction === "up" ? index - 1 : index + 1;
    if (target < 0 || target >= experiences.length) {
      return;
    }

    const ordered = [...experiences];
    const [item] = ordered.splice(index, 1);
    if (!item) return;
    ordered.splice(target, 0, item);

    await fetch("/api/admin/experience/reorder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderedIds: ordered.map((entry) => entry.id) }),
    });
    await load();
  }

  function startEdit(entry: AdminExperience) {
    setEditingId(entry.id);
    setForm({
      role: entry.role,
      company: entry.company,
      companyUrl: entry.companyUrl ?? "",
      location: entry.location,
      employmentType: entry.employmentType ?? "",
      period: entry.period,
      isCurrent: entry.isCurrent,
      summary: entry.summary ?? "",
      highlights: entry.highlights.join("\n"),
      techStack: entry.techStack.join(", "),
      isPublished: entry.isPublished,
    });
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div className="space-y-8">
      <div
        ref={formRef}
        className="rounded-lg border border-line bg-surface/60 p-4 sm:p-6"
      >
        <h2 className="mb-4 font-display text-lg font-bold uppercase">
          {editingId ? "Edit experience" : "New experience"}
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            placeholder="Role"
            value={form.role}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, role: event.target.value }))
            }
          />
          <Input
            placeholder="Company"
            value={form.company}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, company: event.target.value }))
            }
          />
          <Input
            placeholder="Company URL (optional)"
            value={form.companyUrl}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, companyUrl: event.target.value }))
            }
          />
          <Input
            placeholder="Location"
            value={form.location}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, location: event.target.value }))
            }
          />
          <Input
            placeholder="Employment type (optional)"
            value={form.employmentType}
            onChange={(event) =>
              setForm((prev) => ({
                ...prev,
                employmentType: event.target.value,
              }))
            }
          />
          <Input
            placeholder="Period (e.g. June 2025 – Present)"
            value={form.period}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, period: event.target.value }))
            }
          />
          <Textarea
            className="sm:col-span-2"
            placeholder="Summary (optional)"
            value={form.summary}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, summary: event.target.value }))
            }
          />
          <Textarea
            className="sm:col-span-2"
            placeholder="Highlights (one per line)"
            value={form.highlights}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, highlights: event.target.value }))
            }
          />
          <Input
            className="sm:col-span-2"
            placeholder="Tech stack (comma-separated)"
            value={form.techStack}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, techStack: event.target.value }))
            }
          />
          <div className="flex flex-wrap gap-4 sm:col-span-2">
            <Switch
              checked={form.isCurrent}
              onCheckedChange={(checked) =>
                setForm((prev) => ({ ...prev, isCurrent: checked }))
              }
              label="Current role"
            />
            <Switch
              checked={form.isPublished}
              onCheckedChange={(checked) =>
                setForm((prev) => ({ ...prev, isPublished: checked }))
              }
              label="Published"
            />
          </div>
          {error ? (
            <p className="text-sm text-red sm:col-span-2" role="alert">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button
              type="button"
              variant="primary"
              className="w-full sm:w-auto"
              onClick={() => void saveExperience()}
            >
              {editingId ? "Update" : "Create"}
            </Button>
            {editingId ? (
              <Button
                type="button"
                variant="ghost"
                className="w-full sm:w-auto"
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
      </div>

      <section className="space-y-3">
        {experiences.length === 0 ? (
          <div className="rounded-lg border border-line bg-surface/30 p-8 text-center">
            <p className="text-sm text-mute">
              No experience records found. Add your first position above.
            </p>
          </div>
        ) : (
          experiences.map((entry) => (
            <article
              key={entry.id}
              className="flex flex-col gap-3 rounded-lg border border-line bg-surface/40 p-4 md:flex-row md:items-start md:justify-between"
            >
              <div className="min-w-0 flex-1">
                <h3 className="font-display text-xl font-bold">{entry.role}</h3>
                <p className="mt-1 text-sm text-ink">{entry.company}</p>
                <p className="mt-1 text-xs text-mute">
                  {entry.period} · {entry.location}
                </p>
                {entry.highlights.length > 0 ? (
                  <ul className="mt-2 list-disc pl-4 text-sm text-ink-body">
                    {entry.highlights.slice(0, 2).map((highlight) => (
                      <li key={highlight}>{highlight}</li>
                    ))}
                  </ul>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-1">
                  {entry.techStack.map((tech) => (
                    <Badge key={tech}>{tech}</Badge>
                  ))}
                </div>
                <div className="mt-2 flex flex-wrap gap-2 text-xs text-mute">
                  <span>{entry.isPublished ? "Published" : "Draft"}</span>
                  <span>{entry.isCurrent ? "Current" : "Past"}</span>
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  className="min-h-9"
                  onClick={() => void moveExperience(entry.id, "up")}
                >
                  Up
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="min-h-9"
                  onClick={() => void moveExperience(entry.id, "down")}
                >
                  Down
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="min-h-9"
                  onClick={() => startEdit(entry)}
                >
                  Edit
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  className="min-h-9"
                  onClick={() => void deleteExperience(entry.id)}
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
