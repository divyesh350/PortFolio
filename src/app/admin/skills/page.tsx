/**
 * @file page.tsx
 * @description Skills & Marquee Management Page — Portfolio Command Deck CMS.
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import { Cpu, Pencil, Plus, Trash2 } from "lucide-react";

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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";

interface SkillGroup {
  id: string;
  title: string;
  items: string[];
  isPublished: boolean;
  sortOrder: number;
  createdAt: string;
}

interface MarqueeRow {
  id: string;
  direction: "left" | "right";
  shiftPercent: number;
  items: { label: string; outlined: boolean }[];
  isPublished: boolean;
  sortOrder: number;
  createdAt: string;
}

const EMPTY_FORM = {
  title: "",
  items: "",
  direction: "left" as "left" | "right",
  shiftPercent: 16,
  marqueeItems: "",
  isPublished: true,
};

export default function SkillsPage() {
  const [skillGroups, setSkillGroups] = useState<SkillGroup[]>([]);
  const [marqueeRows, setMarqueeRows] = useState<MarqueeRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"groups" | "marquee">("groups");
  const [showForm, setShowForm] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [editingItem, setEditingItem] = useState<
    SkillGroup | MarqueeRow | null
  >(null);
  const [formData, setFormData] = useState(EMPTY_FORM);

  const fetchSkills = useCallback(async () => {
    try {
      const [groupsRes, marqueeRes] = await Promise.all([
        fetch("/api/admin/skills/groups"),
        fetch("/api/admin/skills/marquee"),
      ]);
      if (groupsRes.ok) setSkillGroups(await groupsRes.json());
      if (marqueeRes.ok) setMarqueeRows(await marqueeRes.json());
      if (!groupsRes.ok || !marqueeRes.ok) {
        setErrorBanner("Failed to load skills data.");
      } else {
        setErrorBanner(null);
      }
    } catch {
      setErrorBanner("Unable to reach API while loading skills.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await fetchSkills();
    })();
  }, [fetchSkills]);

  const resetForm = () => {
    setFormData(EMPTY_FORM);
    setEditingItem(null);
  };

  const handleOpenCreate = () => {
    resetForm();
    setShowForm(true);
  };

  const handleEditGroup = (group: SkillGroup) => {
    setActiveTab("groups");
    setEditingItem(group);
    setFormData({
      title: group.title,
      items: group.items.join("\n"),
      direction: "left",
      shiftPercent: 16,
      marqueeItems: "",
      isPublished: group.isPublished,
    });
    setShowForm(true);
  };

  const handleEditMarquee = (row: MarqueeRow) => {
    setActiveTab("marquee");
    setEditingItem(row);
    setFormData({
      title: "",
      items: "",
      direction: row.direction,
      shiftPercent: row.shiftPercent,
      marqueeItems: JSON.stringify(row.items, null, 2),
      isPublished: row.isPublished,
    });
    setShowForm(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorBanner(null);

    let payload: Record<string, unknown>;
    let url: string;
    const method = editingItem ? "PATCH" : "POST";

    if (activeTab === "groups") {
      payload = {
        title: formData.title.trim(),
        items: formData.items
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
        isPublished: formData.isPublished,
      };
      url = editingItem
        ? `/api/admin/skills/groups/${editingItem.id}`
        : "/api/admin/skills/groups";
    } else {
      try {
        payload = {
          direction: formData.direction,
          shiftPercent: Number(formData.shiftPercent),
          items: JSON.parse(formData.marqueeItems),
          isPublished: formData.isPublished,
        };
      } catch {
        setErrorBanner("Marquee items must be a valid JSON array.");
        return;
      }
      url = editingItem
        ? `/api/admin/skills/marquee/${editingItem.id}`
        : "/api/admin/skills/marquee";
    }

    setIsSaving(true);
    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        setShowForm(false);
        resetForm();
        await fetchSkills();
      } else {
        const err = await res.json().catch(() => null);
        setErrorBanner(err?.error || err?.detail || "Failed to save entry.");
      }
    } catch {
      setErrorBanner("Network error while saving entry.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteGroup = async (id: string) => {
    if (!confirm("Delete this skill group?")) return;
    setErrorBanner(null);
    try {
      const res = await fetch(`/api/admin/skills/groups/${id}`, {
        method: "DELETE",
      });
      if (res.ok) await fetchSkills();
      else setErrorBanner("Failed to delete skill group.");
    } catch {
      setErrorBanner("Network error while deleting skill group.");
    }
  };

  const handleDeleteMarquee = async (id: string) => {
    if (!confirm("Delete this marquee row?")) return;
    setErrorBanner(null);
    try {
      const res = await fetch(`/api/admin/skills/marquee/${id}`, {
        method: "DELETE",
      });
      if (res.ok) await fetchSkills();
      else setErrorBanner("Failed to delete marquee row.");
    } catch {
      setErrorBanner("Network error while deleting marquee row.");
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Portfolio CMS"
        title="Skills & Marquee"
        description="Configure technical skill groups and kinetic marquee rows for the stack section."
        actions={
          <Button variant="primary" onClick={handleOpenCreate}>
            <Plus className="size-4" aria-hidden="true" />
            <span>
              Add {activeTab === "groups" ? "Skill Group" : "Marquee Row"}
            </span>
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

      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          setActiveTab(value as "groups" | "marquee");
          setShowForm(false);
          resetForm();
        }}
      >
        <TabsList>
          <TabsTrigger value="groups">Skill Groups</TabsTrigger>
          <TabsTrigger value="marquee">Marquee Rows</TabsTrigger>
        </TabsList>

        <TabsContent value="groups">
          {isLoading ? (
            <div className="rounded-xl border border-cd-line bg-cd-surface p-8 text-center font-mono text-xs text-cd-muted">
              Loading skill groups…
            </div>
          ) : skillGroups.length === 0 ? (
            <EmptyState
              icon={<Cpu className="size-4" />}
              title="No skill groups yet"
              description="Create skill groups to categorize your core stack."
              action={
                <Button variant="primary" onClick={handleOpenCreate}>
                  <Plus className="size-4" aria-hidden="true" />
                  <span>Add Skill Group</span>
                </Button>
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Title</TableHead>
                  <TableHead>Items</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Order</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {skillGroups.map((group) => (
                  <TableRow key={group.id}>
                    <TableCell className="font-medium text-cd-text">
                      {group.title}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {group.items.slice(0, 5).map((item) => (
                          <Badge key={item} tone="muted">
                            {item}
                          </Badge>
                        ))}
                        {group.items.length > 5 ? (
                          <Badge tone="muted">+{group.items.length - 5}</Badge>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge dot tone={group.isPublished ? "ok" : "muted"}>
                        {group.isPublished ? "Published" : "Draft"}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs text-cd-muted">
                      {group.sortOrder}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleEditGroup(group)}
                        >
                          <Pencil className="size-3.5" aria-hidden="true" />
                          <span>Edit</span>
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => handleDeleteGroup(group.id)}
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
        </TabsContent>

        <TabsContent value="marquee">
          {isLoading ? (
            <div className="rounded-xl border border-cd-line bg-cd-surface p-8 text-center font-mono text-xs text-cd-muted">
              Loading marquee rows…
            </div>
          ) : marqueeRows.length === 0 ? (
            <EmptyState
              icon={<Cpu className="size-4" />}
              title="No marquee rows yet"
              description="Add horizontal marquee rows to showcase technologies."
              action={
                <Button variant="primary" onClick={handleOpenCreate}>
                  <Plus className="size-4" aria-hidden="true" />
                  <span>Add Marquee Row</span>
                </Button>
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Direction</TableHead>
                  <TableHead>Shift %</TableHead>
                  <TableHead>Items</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Order</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {marqueeRows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>
                      <Badge tone="signal">{row.direction}</Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs text-cd-muted">
                      {row.shiftPercent}%
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {row.items.slice(0, 4).map((item, i) => (
                          <Badge
                            key={`${item.label}-${i}`}
                            tone={item.outlined ? "muted" : "default"}
                          >
                            {item.label}
                          </Badge>
                        ))}
                        {row.items.length > 4 ? (
                          <Badge tone="muted">+{row.items.length - 4}</Badge>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge dot tone={row.isPublished ? "ok" : "muted"}>
                        {row.isPublished ? "Published" : "Draft"}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs text-cd-muted">
                      {row.sortOrder}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleEditMarquee(row)}
                        >
                          <Pencil className="size-3.5" aria-hidden="true" />
                          <span>Edit</span>
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => handleDeleteMarquee(row.id)}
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
        </TabsContent>
      </Tabs>

      <Dialog
        open={showForm}
        onOpenChange={(open) => {
          setShowForm(open);
          if (!open) resetForm();
        }}
      >
        <DialogContent
          title={`${editingItem ? "Edit" : "Add"} ${activeTab === "groups" ? "Skill Group" : "Marquee Row"}`}
        >
          <form onSubmit={handleSubmit} className="space-y-4">
            {activeTab === "groups" ? (
              <>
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
                <Field label="Items *" hint="one per line">
                  <Textarea
                    required
                    rows={5}
                    value={formData.items}
                    onChange={(e) =>
                      setFormData({ ...formData, items: e.target.value })
                    }
                    placeholder="React&#10;TypeScript&#10;Next.js&#10;Tailwind CSS"
                  />
                </Field>
              </>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field label="Direction *">
                    <select
                      value={formData.direction}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          direction: e.target.value as "left" | "right",
                        })
                      }
                      className="jarvis-select min-h-9.5 w-full rounded-lg border border-cd-line bg-cd-surface px-3 py-2 text-compact text-cd-text focus:border-cd-line-strong focus:outline-hidden"
                    >
                      <option value="left">Left</option>
                      <option value="right">Right</option>
                    </select>
                  </Field>
                  <Field label="Shift Percent *">
                    <Input
                      type="number"
                      min={1}
                      max={100}
                      required
                      value={formData.shiftPercent}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          shiftPercent: Number(e.target.value),
                        })
                      }
                    />
                  </Field>
                </div>
                <Field label="Items (JSON Array) *">
                  <Textarea
                    required
                    rows={6}
                    value={formData.marqueeItems}
                    onChange={(e) =>
                      setFormData({ ...formData, marqueeItems: e.target.value })
                    }
                    className="font-mono text-xs"
                    placeholder='[{"label": "React", "outlined": false}, {"label": "TypeScript", "outlined": true}]'
                  />
                </Field>
              </>
            )}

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
                {isSaving ? "Saving…" : editingItem ? "Save Changes" : "Create"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
