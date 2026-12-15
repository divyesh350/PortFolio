/**
 * @file page.tsx
 * @description JARVIS Skills Management.
 */

"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";

interface Skill {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: string;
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
      const res = await fetch("/api/jarvis/skills");
      if (res.ok) {
        const data = await res.json();
        setSkills(data);
      }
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
    const url = editingSkill
      ? `/api/jarvis/skills/${editingSkill.slug}`
      : "/api/jarvis/skills";
    const method = editingSkill ? "PATCH" : "POST";

    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      });

      if (res.ok) {
        setShowForm(false);
        setEditingSkill(null);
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

  const handleEdit = (skill: Skill) => {
    setEditingSkill(skill);
    setFormData({
      slug: skill.slug,
      name: skill.name,
      description: skill.description,
      category: skill.category,
      vaultPath: "",
      isPinnedToDeck: skill.isPinnedToDeck,
    });
    setShowForm(true);
  };

  const handleRun = async (slug: string) => {
    try {
      const res = await fetch(`/api/jarvis/skills/${slug}/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "auto",
          effort: "medium",
          inputParams: {},
        }),
      });
      if (res.ok) {
        const data = await res.json();
        alert(`Skill run queued: ${data.runId}`);
      } else {
        alert("Failed to run skill");
      }
    } catch {
      alert("An error occurred");
    }
  };

  const handleDelete = async (slug: string) => {
    if (!confirm("Delete this skill?")) return;
    try {
      const res = await fetch(`/api/jarvis/skills/${slug}`, {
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
      slug: "",
      name: "",
      description: "",
      category: "ops",
      vaultPath: "",
      isPinnedToDeck: true,
    });
  };

  const handleCancel = () => {
    setShowForm(false);
    setEditingSkill(null);
    resetForm();
  };

  return (
    <div className="flex min-h-screen flex-col bg-gray-950 text-gray-100">
      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-gray-800 bg-gray-900/80 backdrop-blur-sm">
        <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-16 items-center justify-between">
            <div className="flex items-center gap-4">
              <Link href="/chat" className="text-xl font-bold text-white">
                JARVIS
              </Link>
              <nav className="hidden items-center gap-6 text-sm md:flex">
                <Link href="/chat" className="text-gray-400 hover:text-white">
                  Chat
                </Link>
                <Link href="/skills" className="font-medium text-purple-400">
                  Skills
                </Link>
                <Link
                  href="/artifacts"
                  className="text-gray-400 hover:text-white"
                >
                  Artifacts
                </Link>
                <Link
                  href="/life-os"
                  className="text-gray-400 hover:text-white"
                >
                  Life OS
                </Link>
                <Link
                  href="/obsidian"
                  className="text-gray-400 hover:text-white"
                >
                  Obsidian
                </Link>
                <Link
                  href="/browser"
                  className="text-gray-400 hover:text-white"
                >
                  Browser
                </Link>
                <Link
                  href="/recruiter"
                  className="text-gray-400 hover:text-white"
                >
                  Recruiter
                </Link>
                <Link
                  href="/settings"
                  className="text-gray-400 hover:text-white"
                >
                  Settings
                </Link>
              </nav>
            </div>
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
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8">
        <div className="mb-8 flex items-center justify-between">
          <div>
            <h1 className="text-3xl font-bold text-white">Skills</h1>
            <p className="mt-1 text-gray-400">
              Manage JARVIS skills and automations
            </p>
          </div>
          <button
            onClick={() => {
              setEditingSkill(null);
              resetForm();
              setShowForm(true);
            }}
            className="rounded-lg bg-purple-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-purple-700"
          >
            + Add Skill
          </button>
        </div>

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
                        Name
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Slug
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Category
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Status
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Last Run
                      </th>
                      <th className="px-6 py-3 text-right text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800">
                    {skills.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="px-6 py-12 text-center text-gray-400"
                        >
                          No skills yet.
                        </td>
                      </tr>
                    ) : (
                      skills.map((skill) => (
                        <tr key={skill.id} className="hover:bg-gray-950">
                          <td className="px-6 py-4">
                            <div className="font-medium text-white">
                              {skill.name}
                            </div>
                            <div className="max-w-xs truncate text-sm text-gray-400">
                              {skill.description}
                            </div>
                          </td>
                          <td className="px-6 py-4 font-mono text-sm text-gray-300">
                            {skill.slug}
                          </td>
                          <td className="px-6 py-4">
                            <span className="inline-flex rounded-sm bg-gray-800 px-2 py-1 text-xs text-gray-300">
                              {skill.category}
                            </span>
                          </td>
                          <td className="px-6 py-4">
                            <div className="flex items-center gap-2">
                              <span
                                className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${
                                  skill.lifecycleStage === "proven"
                                    ? "bg-green-900/30 text-green-400"
                                    : skill.lifecycleStage === "automated"
                                      ? "bg-blue-900/30 text-blue-400"
                                      : "bg-yellow-900/30 text-yellow-400"
                                }`}
                              >
                                {skill.lifecycleStage}
                              </span>
                              {skill.isPinnedToDeck && (
                                <span className="text-xs text-yellow-400">
                                  ★
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-400">
                            {skill.lastRunAt
                              ? new Date(skill.lastRunAt).toLocaleDateString()
                              : "Never"}
                            {skill.lastRunStatus && (
                              <span className="ml-2 text-xs text-gray-500">
                                ({skill.lastRunStatus})
                              </span>
                            )}
                          </td>
                          <td className="px-6 py-4 text-right">
                            <div className="flex items-center justify-end gap-2">
                              <button
                                onClick={() => handleRun(skill.slug)}
                                className="text-sm font-medium text-green-400 hover:text-green-300"
                              >
                                Run
                              </button>
                              <button
                                onClick={() => handleEdit(skill)}
                                className="text-sm font-medium text-blue-400 hover:text-blue-300"
                              >
                                Edit
                              </button>
                              <button
                                onClick={() => handleDelete(skill.slug)}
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

        {/* Add/Edit Form Modal */}
        {showForm && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-gray-800 bg-gray-900">
              <div className="flex items-center justify-between border-b border-gray-800 p-6">
                <h2 className="text-xl font-bold text-white">
                  {editingSkill ? "Edit Skill" : "Add Skill"}
                </h2>
                <button
                  onClick={handleCancel}
                  className="text-2xl text-gray-400 hover:text-white"
                >
                  &times;
                </button>
              </div>
              <form onSubmit={handleSubmit} className="space-y-4 p-6">
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-300">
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
                    className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-purple-500 focus:outline-none"
                    placeholder="my-skill"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-300">
                    Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={formData.name}
                    onChange={(e) =>
                      setFormData({ ...formData, name: e.target.value })
                    }
                    className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-purple-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-300">
                    Description *
                  </label>
                  <textarea
                    required
                    rows={3}
                    value={formData.description}
                    onChange={(e) =>
                      setFormData({ ...formData, description: e.target.value })
                    }
                    className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-purple-500 focus:outline-none"
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="mb-1 block text-sm font-medium text-gray-300">
                      Category
                    </label>
                    <select
                      value={formData.category}
                      onChange={(e) =>
                        setFormData({ ...formData, category: e.target.value })
                      }
                      className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-purple-500 focus:outline-none"
                    >
                      <option value="ops">Operations</option>
                      <option value="dev">Development</option>
                      <option value="research">Research</option>
                      <option value="writing">Writing</option>
                      <option value="analysis">Analysis</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-medium text-gray-300">
                      Vault Path
                    </label>
                    <input
                      type="text"
                      value={formData.vaultPath}
                      onChange={(e) =>
                        setFormData({ ...formData, vaultPath: e.target.value })
                      }
                      className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-purple-500 focus:outline-none"
                      placeholder="/path/to/skill.md"
                    />
                  </div>
                </div>
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-2 text-sm text-gray-300">
                    <input
                      type="checkbox"
                      checked={formData.isPinnedToDeck}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          isPinnedToDeck: e.target.checked,
                        })
                      }
                      className="rounded-sm border-gray-700 text-purple-600 focus:ring-purple-500"
                    />
                    Pinned to Deck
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
                    {editingSkill ? "Update" : "Create"}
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
