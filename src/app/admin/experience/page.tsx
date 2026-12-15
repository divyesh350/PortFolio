/**
 * @file page.tsx
 * @description Experience Management Page - Portfolio CMS.
 */

"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";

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

export default function ExperiencePage() {
  const [experiences, setExperiences] = useState<Experience[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingExp, setEditingExp] = useState<Experience | null>(null);
  const [formData, setFormData] = useState({
    role: "",
    company: "",
    companyUrl: "",
    location: "",
    employmentType: "",
    period: "",
    isCurrent: "false",
    summary: "",
    highlights: "",
    techStack: "",
    isPublished: "true",
  });

  const fetchExperiences = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/cms/experience");
      if (res.ok) {
        const data = await res.json();
        setExperiences(data);
      }
    } catch (error) {
      console.error("Failed to fetch experiences:", error);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await fetchExperiences();
    })();
  }, [fetchExperiences]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload = {
      ...formData,
      highlights: formData.highlights
        .split("\n")
        .map((s: string) => s.trim())
        .filter(Boolean),
      techStack: formData.techStack
        .split(",")
        .map((s: string) => s.trim())
        .filter(Boolean),
      isCurrent: formData.isCurrent === "true",
      isPublished: formData.isPublished === "true",
    };

    const url = editingExp
      ? `/api/admin/cms/experience/${editingExp.id}`
      : "/api/admin/cms/experience";
    const method = editingExp ? "PATCH" : "POST";

    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        setShowForm(false);
        setEditingExp(null);
        resetForm();
        fetchExperiences();
      } else {
        const error = await res.json();
        alert(error.error || "Failed to save experience");
      }
    } catch {
      alert("An error occurred");
    }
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
      isCurrent: exp.isCurrent ? "true" : "false",
      summary: exp.summary || "",
      highlights: exp.highlights.join("\n"),
      techStack: exp.techStack.join(", "),
      isPublished: exp.isPublished ? "true" : "false",
    });
    setShowForm(true);
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this experience?")) return;
    try {
      const res = await fetch(`/api/admin/cms/experience/${id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        fetchExperiences();
      } else {
        alert("Failed to delete experience");
      }
    } catch {
      alert("An error occurred");
    }
  };

  const resetForm = () => {
    setFormData({
      role: "",
      company: "",
      companyUrl: "",
      location: "",
      employmentType: "",
      period: "",
      isCurrent: "false",
      summary: "",
      highlights: "",
      techStack: "",
      isPublished: "true",
    });
  };

  const handleCancel = () => {
    setShowForm(false);
    setEditingExp(null);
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
              <nav className="hidden items-center gap-6 md:flex">
                <Link
                  href="/admin/projects"
                  className="text-sm font-medium text-gray-300 hover:text-white"
                >
                  Projects
                </Link>
                <Link
                  href="/admin/experience"
                  className="text-sm font-medium text-green-400"
                >
                  Experience
                </Link>
                <Link
                  href="/admin/skills"
                  className="text-sm font-medium text-gray-300 hover:text-white"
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
            <h1 className="text-3xl font-bold text-white">Experience</h1>
            <p className="mt-1 text-gray-400">Manage work experience entries</p>
          </div>
          <button
            onClick={() => {
              setEditingExp(null);
              resetForm();
              setShowForm(true);
            }}
            className="rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-green-700"
          >
            + Add Experience
          </button>
        </div>

        {/* Experience Table */}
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
                        Role
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Company
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Period
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Location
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
                    {experiences.length === 0 ? (
                      <tr>
                        <td
                          colSpan={7}
                          className="px-6 py-12 text-center text-gray-400"
                        >
                          No experience entries yet. Click &ldquo;Add
                          Experience&rdquo; to create one.
                        </td>
                      </tr>
                    ) : (
                      experiences.map((exp) => (
                        <tr key={exp.id} className="hover:bg-gray-950">
                          <td className="px-6 py-4">
                            <div className="font-medium text-white">
                              {exp.role}
                            </div>
                            <div className="max-w-xs truncate text-sm text-gray-400">
                              {exp.summary || "No summary"}
                            </div>
                          </td>
                          <td className="px-6 py-4">
                            <div className="font-medium text-gray-300">
                              {exp.company}
                            </div>
                            {exp.companyUrl && (
                              <a
                                href={exp.companyUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-xs text-blue-400 hover:underline"
                              >
                                {exp.companyUrl}
                              </a>
                            )}
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-300">
                            {exp.period}
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-300">
                            {exp.location}
                          </td>
                          <td className="px-6 py-4">
                            <span
                              className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${
                                exp.isPublished
                                  ? "bg-green-900/30 text-green-400"
                                  : "bg-gray-700 text-gray-400"
                              }`}
                            >
                              {exp.isPublished ? "Published" : "Draft"}
                            </span>
                            {exp.isCurrent && (
                              <span className="ml-2 inline-flex rounded-full bg-blue-900/30 px-2 py-1 text-xs font-medium text-blue-400">
                                Current
                              </span>
                            )}
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-400">
                            {exp.sortOrder}
                          </td>
                          <td className="px-6 py-4 text-right">
                            <div className="flex items-center justify-end gap-2">
                              <button
                                onClick={() => handleEdit(exp)}
                                className="text-sm font-medium text-blue-400 hover:text-blue-300"
                              >
                                Edit
                              </button>
                              <button
                                onClick={() => handleDelete(exp.id)}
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
                  {editingExp ? "Edit Experience" : "Add Experience"}
                </h2>
                <button
                  onClick={handleCancel}
                  className="text-2xl text-gray-400 hover:text-white"
                >
                  &times;
                </button>
              </div>
              <form onSubmit={handleSubmit} className="space-y-4 p-6">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="mb-1 block text-sm font-medium text-gray-300">
                      Role *
                    </label>
                    <input
                      type="text"
                      required
                      value={formData.role}
                      onChange={(e) =>
                        setFormData({ ...formData, role: e.target.value })
                      }
                      className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-medium text-gray-300">
                      Company *
                    </label>
                    <input
                      type="text"
                      required
                      value={formData.company}
                      onChange={(e) =>
                        setFormData({ ...formData, company: e.target.value })
                      }
                      className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="mb-1 block text-sm font-medium text-gray-300">
                      Company URL
                    </label>
                    <input
                      type="url"
                      value={formData.companyUrl}
                      onChange={(e) =>
                        setFormData({ ...formData, companyUrl: e.target.value })
                      }
                      className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-medium text-gray-300">
                      Location *
                    </label>
                    <input
                      type="text"
                      required
                      value={formData.location}
                      onChange={(e) =>
                        setFormData({ ...formData, location: e.target.value })
                      }
                      className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="mb-1 block text-sm font-medium text-gray-300">
                      Employment Type
                    </label>
                    <input
                      type="text"
                      value={formData.employmentType}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          employmentType: e.target.value,
                        })
                      }
                      className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                      placeholder="Full-time, Contract, etc."
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-medium text-gray-300">
                      Period *
                    </label>
                    <input
                      type="text"
                      required
                      value={formData.period}
                      onChange={(e) =>
                        setFormData({ ...formData, period: e.target.value })
                      }
                      className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                      placeholder="Jan 2023 - Present"
                    />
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
                    className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-300">
                    Highlights (one per line) *
                  </label>
                  <textarea
                    required
                    rows={4}
                    value={formData.highlights}
                    onChange={(e) =>
                      setFormData({ ...formData, highlights: e.target.value })
                    }
                    className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                    placeholder="Led team of 5 engineers&#10;Reduced latency by 40%&#10;Shipped 3 major features"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-300">
                    Tech Stack (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={formData.techStack}
                    onChange={(e) =>
                      setFormData({ ...formData, techStack: e.target.value })
                    }
                    className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-green-500 focus:outline-none"
                    placeholder="React, TypeScript, Node.js, PostgreSQL"
                  />
                </div>
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-2 text-sm text-gray-300">
                    <input
                      type="checkbox"
                      checked={formData.isCurrent === "true"}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          isCurrent: e.target.checked ? "true" : "false",
                        })
                      }
                      className="rounded-sm border-gray-700 text-green-600 focus:ring-green-500"
                    />
                    Current Position
                  </label>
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
                      className="rounded-sm border-gray-700 text-green-600 focus:ring-green-500"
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
                    className="rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-green-700"
                  >
                    {editingExp ? "Update" : "Create"}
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
