/**
 * @file page.tsx
 * @description Skills Management Page - Portfolio CMS.
 */

"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";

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

export default function SkillsPage() {
  const [skillGroups, setSkillGroups] = useState<SkillGroup[]>([]);
  const [marqueeRows, setMarqueeRows] = useState<MarqueeRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<"groups" | "marquee">("groups");
  const [showForm, setShowForm] = useState(false);
  const [editingItem, setEditingItem] = useState<
    SkillGroup | MarqueeRow | null
  >(null);
  const [formData, setFormData] = useState({
    title: "",
    items: "",
    direction: "left" as "left" | "right",
    shiftPercent: 16,
    marqueeItems: "",
    isPublished: "true",
  });

  const fetchSkills = useCallback(async () => {
    try {
      const [groupsRes, marqueeRes] = await Promise.all([
        fetch("/api/admin/cms/skills/groups"),
        fetch("/api/admin/cms/skills/marquee"),
      ]);
      if (groupsRes.ok) setSkillGroups(await groupsRes.json());
      if (marqueeRes.ok) setMarqueeRows(await marqueeRes.json());
    } catch (error) {
      console.error("Failed to fetch skills:", error);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await fetchSkills();
    })();
  }, [fetchSkills]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    let payload: Record<string, unknown>;
    let url: string;
    let method: string;

    if (activeTab === "groups") {
      payload = {
        ...formData,
        items: formData.items
          .split("\n")
          .map((s: string) => s.trim())
          .filter(Boolean),
        isPublished: formData.isPublished === "true",
      };
      url = editingItem
        ? `/api/admin/cms/skills/groups/${editingItem.id}`
        : "/api/admin/cms/skills/groups";
      method = editingItem ? "PATCH" : "POST";
    } else {
      try {
        payload = {
          ...formData,
          shiftPercent: Number(formData.shiftPercent),
          items: JSON.parse(formData.marqueeItems),
          isPublished: formData.isPublished === "true",
        };
      } catch {
        alert("Marquee items must be valid JSON array");
        return;
      }
      url = editingItem
        ? `/api/admin/cms/skills/marquee/${editingItem.id}`
        : "/api/admin/cms/skills/marquee";
      method = editingItem ? "PATCH" : "POST";
    }

    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        setShowForm(false);
        setEditingItem(null);
        resetForm();
        fetchSkills();
      } else {
        const error = await res.json();
        alert(error.error || "Failed to save");
      }
    } catch {
      alert("An error occurred");
    }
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
      isPublished: group.isPublished ? "true" : "false",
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
      isPublished: row.isPublished ? "true" : "false",
    });
    setShowForm(true);
  };

  const handleDeleteGroup = async (id: string) => {
    if (!confirm("Delete this skill group?")) return;
    try {
      const res = await fetch(`/api/admin/cms/skills/groups/${id}`, {
        method: "DELETE",
      });
      if (res.ok) fetchSkills();
      else alert("Failed to delete");
    } catch {
      alert("An error occurred");
    }
  };

  const handleDeleteMarquee = async (id: string) => {
    if (!confirm("Delete this marquee row?")) return;
    try {
      const res = await fetch(`/api/admin/cms/skills/marquee/${id}`, {
        method: "DELETE",
      });
      if (res.ok) fetchSkills();
      else alert("Failed to delete");
    } catch {
      alert("An error occurred");
    }
  };

  const resetForm = () => {
    setFormData({
      title: "",
      items: "",
      direction: "left",
      shiftPercent: 16,
      marqueeItems: "",
      isPublished: "true",
    });
  };

  const handleCancel = () => {
    setShowForm(false);
    setEditingItem(null);
    resetForm();
  };

  const handleTabChange = (tab: "groups" | "marquee") => {
    setActiveTab(tab);
    setShowForm(false);
    setEditingItem(null);
    resetForm();
  };

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100">
      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-gray-800 bg-gray-900/80 backdrop-blur-sm">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-16 items-center justify-between">
            <div className="flex items-center gap-8">
              <Link href="/admin" className="text-xl font-bold text-white">
                Portfolio Admin
              </Link>
              <nav className="hidden items-center gap-6 text-sm md:flex">
                <Link
                  href="/admin/projects"
                  className="text-sm font-medium text-gray-300 hover:text-white"
                >
                  Projects
                </Link>
                <Link
                  href="/admin/experience"
                  className="text-sm font-medium text-gray-300 hover:text-white"
                >
                  Experience
                </Link>
                <Link
                  href="/admin/skills"
                  className="text-sm font-medium text-purple-400"
                >
                  Skills
                </Link>
                <Link
                  href="/admin/resume"
                  className="text-sm font-medium text-gray-300 hover:text-white"
                >
                  Resume
                </Link>
              </nav>
            </div>
            <div className="flex items-center gap-4">
              <Link
                href="/"
                target="_blank"
                className="text-sm text-gray-400 hover:text-white"
              >
                View Portfolio
              </Link>
              <form action="/api/auth/logout" method="POST">
                <button
                  type="submit"
                  className="text-sm text-gray-400 hover:text-white"
                >
                  Sign out
                </button>
              </form>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-8 flex items-center justify-between">
          <div>
            <h1 className="text-3xl font-bold text-white">Skills</h1>
            <p className="mt-1 text-gray-400">
              Manage skill groups and marquee rows
            </p>
          </div>
          <button
            onClick={() => {
              setEditingItem(null);
              resetForm();
              setShowForm(true);
            }}
            className="rounded-lg bg-purple-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-purple-700"
          >
            + Add {activeTab === "groups" ? "Skill Group" : "Marquee Row"}
          </button>
        </div>

        {/* Tabs */}
        <Tabs value={activeTab} onValueChange={handleTabChange}>
          <TabsList className="mb-6 grid w-full max-w-xs grid-cols-2">
            <TabsTrigger value="groups">Skill Groups</TabsTrigger>
            <TabsTrigger value="marquee">Marquee Rows</TabsTrigger>
          </TabsList>

          {/* Skill Groups Tab */}
          <TabsContent value="groups">
            <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900">
              {isLoading ? (
                <div className="p-8 text-center text-gray-400">Loading...</div>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead className="border-b border-gray-800 bg-gray-950">
                        <tr>
                          <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                            Title
                          </th>
                          <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                            Items
                          </th>
                          <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                            Status
                          </th>
                          <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                            Order
                          </th>
                          <th className="px-6 py-3 text-right text-xs font-medium tracking-wider text-gray-400 uppercase">
                            Actions
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-800">
                        {skillGroups.length === 0 ? (
                          <tr>
                            <td
                              colSpan={5}
                              className="px-6 py-12 text-center text-gray-400"
                            >
                              No skill groups yet.
                            </td>
                          </tr>
                        ) : (
                          skillGroups.map((group) => (
                            <tr key={group.id} className="hover:bg-gray-950">
                              <td className="px-6 py-4 font-medium text-white">
                                {group.title}
                              </td>
                              <td className="px-6 py-4">
                                <div className="flex flex-wrap gap-1">
                                  {group.items.slice(0, 5).map((item) => (
                                    <span
                                      key={item}
                                      className="rounded-sm bg-gray-800 px-2 py-0.5 text-xs text-gray-300"
                                    >
                                      {item}
                                    </span>
                                  ))}
                                  {group.items.length > 5 && (
                                    <span className="px-2 py-0.5 text-xs text-gray-500">
                                      +{group.items.length - 5}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-6 py-4">
                                <span
                                  className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${
                                    group.isPublished
                                      ? "bg-green-900/30 text-green-400"
                                      : "bg-gray-700 text-gray-400"
                                  }`}
                                >
                                  {group.isPublished ? "Published" : "Draft"}
                                </span>
                              </td>
                              <td className="px-6 py-4 text-sm text-gray-400">
                                {group.sortOrder}
                              </td>
                              <td className="px-6 py-4 text-right">
                                <div className="flex items-center justify-end gap-2">
                                  <button
                                    onClick={() => handleEditGroup(group)}
                                    className="text-sm font-medium text-blue-400 hover:text-blue-300"
                                  >
                                    Edit
                                  </button>
                                  <button
                                    onClick={() => handleDeleteGroup(group.id)}
                                    className="text-sm font-medium text-red-400 hover:text-red-300"
                                  >
                                    Delete
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </TabsContent>

          {/* Marquee Rows Tab */}
          <TabsContent value="marquee">
            <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900">
              {isLoading ? (
                <div className="p-8 text-center text-gray-400">Loading...</div>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead className="border-b border-gray-800 bg-gray-950">
                        <tr>
                          <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                            Direction
                          </th>
                          <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                            Shift %
                          </th>
                          <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                            Items
                          </th>
                          <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                            Status
                          </th>
                          <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                            Order
                          </th>
                          <th className="px-6 py-3 text-right text-xs font-medium tracking-wider text-gray-400 uppercase">
                            Actions
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-800">
                        {marqueeRows.length === 0 ? (
                          <tr>
                            <td
                              colSpan={6}
                              className="px-6 py-12 text-center text-gray-400"
                            >
                              No marquee rows yet.
                            </td>
                          </tr>
                        ) : (
                          marqueeRows.map((row) => (
                            <tr key={row.id} className="hover:bg-gray-950">
                              <td className="px-6 py-4">
                                <span
                                  className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${
                                    row.direction === "left"
                                      ? "bg-blue-900/30 text-blue-400"
                                      : "bg-purple-900/30 text-purple-400"
                                  }`}
                                >
                                  {row.direction}
                                </span>
                              </td>
                              <td className="px-6 py-4 text-sm text-gray-300">
                                {row.shiftPercent}%
                              </td>
                              <td className="px-6 py-4">
                                <div className="flex flex-wrap gap-1">
                                  {row.items.slice(0, 4).map((item, i) => (
                                    <span
                                      key={i}
                                      className={`rounded-sm px-2 py-0.5 text-xs ${item.outlined ? "border border-gray-600 bg-transparent" : "bg-gray-800"}`}
                                    >
                                      {item.label}
                                    </span>
                                  ))}
                                  {row.items.length > 4 && (
                                    <span className="px-2 py-0.5 text-xs text-gray-500">
                                      +{row.items.length - 4}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-6 py-4">
                                <span
                                  className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${
                                    row.isPublished
                                      ? "bg-green-900/30 text-green-400"
                                      : "bg-gray-700 text-gray-400"
                                  }`}
                                >
                                  {row.isPublished ? "Published" : "Draft"}
                                </span>
                              </td>
                              <td className="px-6 py-4 text-sm text-gray-400">
                                {row.sortOrder}
                              </td>
                              <td className="px-6 py-4 text-right">
                                <div className="flex items-center justify-end gap-2">
                                  <button
                                    onClick={() => handleEditMarquee(row)}
                                    className="text-sm font-medium text-blue-400 hover:text-blue-300"
                                  >
                                    Edit
                                  </button>
                                  <button
                                    onClick={() => handleDeleteMarquee(row.id)}
                                    className="text-sm font-medium text-red-400 hover:text-red-300"
                                  >
                                    Delete
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </TabsContent>
        </Tabs>

        {/* Add/Edit Form Modal */}
        {showForm && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-gray-800 bg-gray-900">
              <div className="flex items-center justify-between border-b border-gray-800 p-6">
                <h2 className="text-xl font-bold text-white">
                  {editingItem ? "Edit" : "Add"}{" "}
                  {activeTab === "groups" ? "Skill Group" : "Marquee Row"}
                </h2>
                <button
                  onClick={handleCancel}
                  className="text-2xl text-gray-400 hover:text-white"
                >
                  &times;
                </button>
              </div>
              <form onSubmit={handleSubmit} className="space-y-4 p-6">
                {activeTab === "groups" && (
                  <>
                    <div>
                      <label className="mb-1 block text-sm font-medium text-gray-300">
                        Title *
                      </label>
                      <input
                        type="text"
                        required
                        value={formData.title}
                        onChange={(e) =>
                          setFormData({ ...formData, title: e.target.value })
                        }
                        className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-purple-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-sm font-medium text-gray-300">
                        Items (one per line) *
                      </label>
                      <textarea
                        required
                        rows={5}
                        value={formData.items}
                        onChange={(e) =>
                          setFormData({ ...formData, items: e.target.value })
                        }
                        className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-purple-500 focus:outline-none"
                        placeholder="React&#10;TypeScript&#10;Next.js&#10;Tailwind CSS"
                      />
                    </div>
                  </>
                )}
                {activeTab === "marquee" && (
                  <>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="mb-1 block text-sm font-medium text-gray-300">
                          Direction *
                        </label>
                        <select
                          value={formData.direction}
                          onChange={(e) =>
                            setFormData({
                              ...formData,
                              direction: e.target.value as "left" | "right",
                            })
                          }
                          className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-purple-500 focus:outline-none"
                        >
                          <option value="left">Left</option>
                          <option value="right">Right</option>
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-sm font-medium text-gray-300">
                          Shift Percent *
                        </label>
                        <input
                          type="number"
                          min="1"
                          max="100"
                          required
                          value={formData.shiftPercent}
                          onChange={(e) =>
                            setFormData({
                              ...formData,
                              shiftPercent: Number(e.target.value),
                            })
                          }
                          className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-purple-500 focus:outline-none"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="mb-1 block text-sm font-medium text-gray-300">
                        Items (JSON Array) *
                      </label>
                      <textarea
                        required
                        rows={6}
                        value={formData.marqueeItems}
                        onChange={(e) =>
                          setFormData({
                            ...formData,
                            marqueeItems: e.target.value,
                          })
                        }
                        className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 font-mono text-sm text-white focus:ring-2 focus:ring-purple-500 focus:outline-none"
                        placeholder='[{"label": "React", "outlined": false}, {"label": "TypeScript", "outlined": true}]'
                      />
                    </div>
                  </>
                )}
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-2 text-sm text-gray-300">
                    <input
                      type="checkbox"
                      checked={formData.isPublished === "true"}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          isPublished: e.target.checked ? "true" : "false",
                        })
                      }
                      className="rounded-sm border-gray-700 text-purple-600 focus:ring-purple-500"
                    />
                    Published
                  </label>
                </div>
                <div className="flex justify-end gap-3 border-t border-gray-800 pt-4">
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="rounded-lg bg-gray-800 px-4 py-2 text-sm font-medium text-gray-300 transition-colors hover:bg-gray-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-purple-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-purple-700"
                  >
                    {editingItem ? "Update" : "Create"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
