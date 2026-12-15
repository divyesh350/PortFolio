/**
 * @file page.tsx
 * @description JARVIS Artifacts Management.
 */

"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";

interface Artifact {
  id: string;
  title: string;
  kind: string;
  sourceType: string;
  summary: string | null;
  isPinnedApp: boolean;
  isArchived: boolean;
  createdAt: string;
}

export default function ArtifactsPage() {
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editingArtifact, setEditingArtifact] = useState<Artifact | null>(null);
  const [formData, setFormData] = useState({
    title: "",
    kind: "note",
    sourceType: "manual",
    summary: "",
    contentText: "",
    isPinnedApp: false,
  });

  const fetchArtifacts = useCallback(async () => {
    try {
      const res = await fetch(`/api/jarvis/artifacts?archived=${showArchived}`);
      if (res.ok) {
        const data = await res.json();
        setArtifacts(data);
      }
    } catch (error) {
      console.error("Failed to fetch artifacts:", error);
    } finally {
      setIsLoading(false);
    }
  }, [showArchived]);

  useEffect(() => {
    (async () => {
      await fetchArtifacts();
    })();
  }, [fetchArtifacts]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = editingArtifact
      ? `/api/jarvis/artifacts/${editingArtifact.id}`
      : "/api/jarvis/artifacts";
    const method = editingArtifact ? "PATCH" : "POST";

    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      });

      if (res.ok) {
        setShowForm(false);
        setEditingArtifact(null);
        resetForm();
        fetchArtifacts();
      } else {
        const error = await res.json();
        alert(error.error || "Failed to save");
      }
    } catch {
      alert("An error occurred");
    }
  };

  const handleEdit = (artifact: Artifact) => {
    setEditingArtifact(artifact);
    setFormData({
      title: artifact.title,
      kind: artifact.kind,
      sourceType: artifact.sourceType,
      summary: artifact.summary || "",
      contentText: "",
      isPinnedApp: artifact.isPinnedApp,
    });
    setShowForm(true);
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this artifact?")) return;
    try {
      const res = await fetch(`/api/jarvis/artifacts/${id}`, {
        method: "DELETE",
      });
      if (res.ok) fetchArtifacts();
      else alert("Failed to delete");
    } catch {
      alert("An error occurred");
    }
  };

  const handleToggleArchive = async (artifact: Artifact) => {
    try {
      const res = await fetch(`/api/jarvis/artifacts/${artifact.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isArchived: !artifact.isArchived }),
      });
      if (res.ok) fetchArtifacts();
    } catch {
      alert("An error occurred");
    }
  };

  const resetForm = () => {
    setFormData({
      title: "",
      kind: "note",
      sourceType: "manual",
      summary: "",
      contentText: "",
      isPinnedApp: false,
    });
  };

  const handleCancel = () => {
    setShowForm(false);
    setEditingArtifact(null);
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
                <Link href="/skills" className="text-gray-400 hover:text-white">
                  Skills
                </Link>
                <Link href="/artifacts" className="font-medium text-orange-400">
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
            <h1 className="text-3xl font-bold text-white">Artifacts</h1>
            <p className="mt-1 text-gray-400">
              Generated outputs, notes, and documents
            </p>
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-sm text-gray-300">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
                className="rounded-sm border-gray-700 text-orange-600 focus:ring-orange-500"
              />
              Show Archived
            </label>
            <button
              onClick={() => {
                setEditingArtifact(null);
                resetForm();
                setShowForm(true);
              }}
              className="rounded-lg bg-orange-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-orange-700"
            >
              + Add Artifact
            </button>
          </div>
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
                        Title
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Kind
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Source
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Status
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Created
                      </th>
                      <th className="px-6 py-3 text-right text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800">
                    {artifacts.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="px-6 py-12 text-center text-gray-400"
                        >
                          No artifacts yet.
                        </td>
                      </tr>
                    ) : (
                      artifacts.map((artifact) => (
                        <tr key={artifact.id} className="hover:bg-gray-950">
                          <td className="px-6 py-4">
                            <div className="font-medium text-white">
                              {artifact.title}
                            </div>
                            {artifact.summary && (
                              <div className="max-w-xs truncate text-sm text-gray-400">
                                {artifact.summary}
                              </div>
                            )}
                          </td>
                          <td className="px-6 py-4">
                            <span className="inline-flex rounded-sm bg-gray-800 px-2 py-1 text-xs text-gray-300">
                              {artifact.kind}
                            </span>
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-300">
                            {artifact.sourceType}
                          </td>
                          <td className="px-6 py-4">
                            <div className="flex items-center gap-2">
                              <span
                                className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${artifact.isArchived ? "bg-gray-700 text-gray-400" : "bg-green-900/30 text-green-400"}`}
                              >
                                {artifact.isArchived ? "Archived" : "Active"}
                              </span>
                              {artifact.isPinnedApp && (
                                <span className="text-xs text-yellow-400">
                                  ★
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-400">
                            {new Date(artifact.createdAt).toLocaleDateString()}
                          </td>
                          <td className="px-6 py-4 text-right">
                            <div className="flex items-center justify-end gap-2">
                              {!artifact.isArchived && (
                                <button
                                  onClick={() => handleToggleArchive(artifact)}
                                  className="text-sm font-medium text-gray-400 hover:text-gray-300"
                                >
                                  Archive
                                </button>
                              )}
                              {artifact.isArchived && (
                                <button
                                  onClick={() => handleToggleArchive(artifact)}
                                  className="text-sm font-medium text-green-400 hover:text-green-300"
                                >
                                  Restore
                                </button>
                              )}
                              <button
                                onClick={() => handleEdit(artifact)}
                                className="text-sm font-medium text-blue-400 hover:text-blue-300"
                              >
                                Edit
                              </button>
                              <button
                                onClick={() => handleDelete(artifact.id)}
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
                  {editingArtifact ? "Edit Artifact" : "Add Artifact"}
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
                    Title *
                  </label>
                  <input
                    type="text"
                    required
                    value={formData.title}
                    onChange={(e) =>
                      setFormData({ ...formData, title: e.target.value })
                    }
                    className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-orange-500 focus:outline-none"
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="mb-1 block text-sm font-medium text-gray-300">
                      Kind
                    </label>
                    <select
                      value={formData.kind}
                      onChange={(e) =>
                        setFormData({ ...formData, kind: e.target.value })
                      }
                      className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-orange-500 focus:outline-none"
                    >
                      <option value="note">Note</option>
                      <option value="code">Code</option>
                      <option value="document">Document</option>
                      <option value="analysis">Analysis</option>
                      <option value="report">Report</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-medium text-gray-300">
                      Source Type
                    </label>
                    <select
                      value={formData.sourceType}
                      onChange={(e) =>
                        setFormData({ ...formData, sourceType: e.target.value })
                      }
                      className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-orange-500 focus:outline-none"
                    >
                      <option value="manual">Manual</option>
                      <option value="skill">Skill Output</option>
                      <option value="chat">Chat Message</option>
                      <option value="import">Imported</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-300">
                    Summary
                  </label>
                  <textarea
                    rows={3}
                    value={formData.summary}
                    onChange={(e) =>
                      setFormData({ ...formData, summary: e.target.value })
                    }
                    className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-orange-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-300">
                    Content (Markdown)
                  </label>
                  <textarea
                    rows={8}
                    value={formData.contentText}
                    onChange={(e) =>
                      setFormData({ ...formData, contentText: e.target.value })
                    }
                    className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 font-mono text-sm text-white focus:ring-2 focus:ring-orange-500 focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-2 text-sm text-gray-300">
                    <input
                      type="checkbox"
                      checked={formData.isPinnedApp}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          isPinnedApp: e.target.checked,
                        })
                      }
                      className="rounded-sm border-gray-700 text-orange-600 focus:ring-orange-500"
                    />
                    Pinned as App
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
                    className="rounded-lg bg-orange-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-orange-700"
                  >
                    {editingArtifact ? "Update" : "Create"}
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
