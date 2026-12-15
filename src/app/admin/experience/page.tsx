/**
 * @file page.tsx
 * @description Experience Management Page — Portfolio Command Deck CMS.
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import { Briefcase, Pencil, Plus, Trash2 } from "lucide-react";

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

interface Experience {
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
  createdAt: string;
}

const EMPTY_FORM = {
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

export default function ExperiencePage() {
  const [experiences, setExperiences] = useState<Experience[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [editingExp, setEditingExp] = useState<Experience | null>(null);
  const [formData, setFormData] = useState(EMPTY_FORM);

  const fetchExperiences = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/experience");
      if (res.ok) {
        setExperiences(await res.json());
        setErrorBanner(null);
      } else {
        setErrorBanner("Failed to load experience entries.");
      }
    } catch {
      setErrorBanner("Unable to reach API while loading experience.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await fetchExperiences();
    })();
  }, [fetchExperiences]);

  const resetForm = () => {
    setFormData(EMPTY_FORM);
    setEditingExp(null);
  };

  const handleOpenCreate = () => {
    resetForm();
    setShowForm(true);
  };

  const handleEdit = (exp: Experience) => {
    setEditingExp(exp);
    setFormData({
      role: exp.role,
      company: exp.company,
      companyUrl: exp.companyUrl || "",
      location: exp.location,
      employmentType: exp.employmentType || "",
      period: exp.period,
      isCurrent: exp.isCurrent,
      summary: exp.summary || "",
      highlights: exp.highlights.join("\n"),
      techStack: exp.techStack.join(", "),
      isPublished: exp.isPublished,
    });
    setShowForm(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorBanner(null);
    setIsSaving(true);

    const payload = {
      role: formData.role.trim(),
      company: formData.company.trim(),
      companyUrl: formData.companyUrl.trim() || null,
      location: formData.location.trim(),
      employmentType: formData.employmentType.trim() || null,
      period: formData.period.trim(),
      isCurrent: formData.isCurrent,
      summary: formData.summary.trim() || null,
      highlights: formData.highlights
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean),
      techStack: formData.techStack
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      isPublished: formData.isPublished,
    };

    const url = editingExp
      ? `/api/admin/experience/${editingExp.id}`
      : "/api/admin/experience";
    const method = editingExp ? "PATCH" : "POST";

    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        setShowForm(false);
        resetForm();
        await fetchExperiences();
      } else {
        const err = await res.json().catch(() => null);
        setErrorBanner(
          err?.error || err?.detail || "Failed to save experience entry.",
        );
      }
    } catch {
      setErrorBanner("Network error while saving experience.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this experience entry?")) return;
    setErrorBanner(null);
    try {
      const res = await fetch(`/api/admin/experience/${id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        await fetchExperiences();
      } else {
        setErrorBanner("Failed to delete experience entry.");
      }
    } catch {
      setErrorBanner("Network error while deleting experience.");
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Portfolio CMS"
        title="Experience"
        description="Manage career timeline entries, highlights, and current role indicators."
        actions={
          <Button variant="primary" onClick={handleOpenCreate}>
            <Plus className="size-4" aria-hidden="true" />
            <span>Add Experience</span>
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
          Loading experience…
        </div>
      ) : experiences.length === 0 ? (
        <EmptyState
          icon={<Briefcase className="size-4" />}
          title="No experience entries yet"
          description="Add your work history to populate the vertical scroll timeline."
          action={
            <Button variant="primary" onClick={handleOpenCreate}>
              <Plus className="size-4" aria-hidden="true" />
              <span>Add Experience</span>
            </Button>
          }
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Role</TableHead>
              <TableHead>Company</TableHead>
              <TableHead>Period</TableHead>
              <TableHead>Location</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Order</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {experiences.map((exp) => (
              <TableRow key={exp.id}>
                <TableCell>
                  <div className="font-medium text-cd-text">{exp.role}</div>
                  <div className="max-w-xs truncate text-xs text-cd-muted">
                    {exp.summary || "No summary"}
                  </div>
                </TableCell>
                <TableCell>
                  <div className="font-medium text-cd-text">{exp.company}</div>
                  {exp.companyUrl ? (
                    <a
                      href={exp.companyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-cd-muted hover:text-cd-text hover:underline"
                    >
                      {exp.companyUrl}
                    </a>
                  ) : null}
                </TableCell>
                <TableCell className="text-xs text-cd-muted">
                  {exp.period}
                </TableCell>
                <TableCell className="text-xs text-cd-muted">
                  {exp.location}
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1.5">
                    <Badge dot tone={exp.isPublished ? "ok" : "muted"}>
                      {exp.isPublished ? "Published" : "Draft"}
                    </Badge>
                    {exp.isCurrent ? (
                      <Badge tone="signal">Current</Badge>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell className="font-mono text-xs text-cd-muted">
                  {exp.sortOrder}
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex items-center justify-end gap-1.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleEdit(exp)}
                    >
                      <Pencil className="size-3.5" aria-hidden="true" />
                      <span>Edit</span>
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => handleDelete(exp.id)}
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
        <DialogContent
          title={editingExp ? "Edit Experience" : "Add Experience"}
          className="max-h-[90vh] overflow-y-auto"
        >
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Role *">
                <Input
                  type="text"
                  required
                  value={formData.role}
                  onChange={(e) =>
                    setFormData({ ...formData, role: e.target.value })
                  }
                />
              </Field>
              <Field label="Company *">
                <Input
                  type="text"
                  required
                  value={formData.company}
                  onChange={(e) =>
                    setFormData({ ...formData, company: e.target.value })
                  }
                />
              </Field>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Company URL">
                <Input
                  type="url"
                  value={formData.companyUrl}
                  onChange={(e) =>
                    setFormData({ ...formData, companyUrl: e.target.value })
                  }
                />
              </Field>
              <Field label="Location *">
                <Input
                  type="text"
                  required
                  value={formData.location}
                  onChange={(e) =>
                    setFormData({ ...formData, location: e.target.value })
                  }
                />
              </Field>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Employment Type">
                <Input
                  type="text"
                  value={formData.employmentType}
                  onChange={(e) =>
                    setFormData({ ...formData, employmentType: e.target.value })
                  }
                  placeholder="Full-time, Contract"
                />
              </Field>
              <Field label="Period *">
                <Input
                  type="text"
                  required
                  value={formData.period}
                  onChange={(e) =>
                    setFormData({ ...formData, period: e.target.value })
                  }
                  placeholder="Jan 2023 - Present"
                />
              </Field>
            </div>

            <Field label="Summary">
              <Textarea
                rows={2}
                value={formData.summary}
                onChange={(e) =>
                  setFormData({ ...formData, summary: e.target.value })
                }
              />
            </Field>

            <Field label="Highlights *" hint="one per line">
              <Textarea
                required
                rows={4}
                value={formData.highlights}
                onChange={(e) =>
                  setFormData({ ...formData, highlights: e.target.value })
                }
                placeholder="Led architecture migration&#10;Reduced p95 latency by 40%"
              />
            </Field>

            <Field label="Tech Stack" hint="comma-separated">
              <Input
                type="text"
                value={formData.techStack}
                onChange={(e) =>
                  setFormData({ ...formData, techStack: e.target.value })
                }
                placeholder="TypeScript, Next.js, FastAPI, PostgreSQL"
              />
            </Field>

            <div className="flex flex-wrap items-center gap-6 pt-1">
              <label className="flex cursor-pointer items-center gap-2 text-compact text-cd-text">
                <input
                  type="checkbox"
                  checked={formData.isCurrent}
                  onChange={(e) =>
                    setFormData({ ...formData, isCurrent: e.target.checked })
                  }
                  className="size-4 accent-cd-btn-bg"
                />
                Current Position
              </label>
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
                  : editingExp
                    ? "Save Changes"
                    : "Create Experience"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
