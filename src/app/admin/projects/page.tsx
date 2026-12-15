/**
 * @file page.tsx
 * @description Projects Management Page - Portfolio CMS.
 */

"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";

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

export default function ProjectsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [formData, setFormData] = useState({
    title: "",
    slug: "",
    summary: "",
    techStack: "",
    liveUrl: "",
    repoUrl: "",
    isPublished: true,
    isFeatured: true,
  });

  const fetchProjects = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/projects");
      if (res.ok) {
        const data = await res.json();
        setProjects(data);
      }
    } catch (error) {
      console.error("Failed to fetch projects:", error);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await fetchProjects();
    })();
  }, [fetchProjects]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload = {
      ...formData,
      techStack: formData.techStack
        .split(",")
        .map((s: string) => s.trim())
        .filter(Boolean),
      confirmDuplicate: false,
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
        setEditingProject(null);
        resetForm();
        fetchProjects();
      } else {
        const error = await res.json();
        alert(error.error || "Failed to save project");
      }
    } catch {
      alert("An error occurred");
    }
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

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this project?")) return;
    try {
      const res = await fetch(`/api/admin/projects/${id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        fetchProjects();
      } else {
        alert("Failed to delete project");
      }
    } catch {
      alert("An error occurred");
    }
  };

  const resetForm = () => {
    setFormData({
      title: "",
      slug: "",
      summary: "",
      techStack: "",
      liveUrl: "",
      repoUrl: "",
      isPublished: true,
      isFeatured: true,
    });
  };

  const handleCancel = () => {
    setShowForm(false);
    setEditingProject(null);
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
                  className="text-sm font-medium text-blue-400"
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
            <h1 className="text-3xl font-bold text-white">Projects</h1>
            <p className="mt-1 text-gray-400">Manage portfolio projects</p>
          </div>
          <button
            onClick={() => {
              setEditingProject(null);
              resetForm();
              setShowForm(true);
            }}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700"
          >
            + Add Project
          </button>
        </div>

        {/* Projects Table */}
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
                        Slug
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Tech Stack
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
                    {projects.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="px-6 py-12 text-center text-gray-400"
                        >
                          No projects yet. Click &ldquo;Add Project&rdquo; to
                          create one.
                        </td>
                      </tr>
                    ) : (
                      projects.map((project) => (
                        <tr key={project.id} className="hover:bg-gray-950">
                          <td className="px-6 py-4">
                            <div className="font-medium text-white">
                              {project.title}
                            </div>
                            <div className="max-w-xs truncate text-sm text-gray-400">
                              {project.summary}
                            </div>
                          </td>
                          <td className="px-6 py-4 font-mono text-sm text-gray-300">
                            {project.slug}
                          </td>
                          <td className="px-6 py-4">
                            <div className="flex flex-wrap gap-1">
                              {project.techStack.slice(0, 3).map((tech) => (
                                <span
                                  key={tech}
                                  className="rounded-sm bg-gray-800 px-2 py-0.5 text-xs text-gray-300"
                                >
                                  {tech}
                                </span>
                              ))}
                              {project.techStack.length > 3 && (
                                <span className="px-2 py-0.5 text-xs text-gray-500">
                                  +{project.techStack.length - 3}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-6 py-4">
                            <span
                              className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${
                                project.isPublished
                                  ? "bg-green-900/30 text-green-400"
                                  : "bg-gray-700 text-gray-400"
                              }`}
                            >
                              {project.isPublished ? "Published" : "Draft"}
                            </span>
                            {project.isFeatured && (
                              <span className="ml-2 inline-flex rounded-full bg-yellow-900/30 px-2 py-1 text-xs font-medium text-yellow-400">
                                Featured
                              </span>
                            )}
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-400">
                            {project.sortOrder}
                          </td>
                          <td className="px-6 py-4 text-right">
                            <div className="flex items-center justify-end gap-2">
                              <button
                                onClick={() => handleEdit(project)}
                                className="text-sm font-medium text-blue-400 hover:text-blue-300"
                              >
                                Edit
                              </button>
                              <button
                                onClick={() => handleDelete(project.id)}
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
                  {editingProject ? "Edit Project" : "Add Project"}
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
                    className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>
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
                    className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-300">
                    Summary *
                  </label>
                  <textarea
                    required
                    rows={3}
                    value={formData.summary}
                    onChange={(e) =>
                      setFormData({ ...formData, summary: e.target.value })
                    }
                    className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-300">
                    Tech Stack (comma-separated) *
                  </label>
                  <input
                    type="text"
                    required
                    value={formData.techStack}
                    onChange={(e) =>
                      setFormData({ ...formData, techStack: e.target.value })
                    }
                    className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    placeholder="React, TypeScript, Next.js, Tailwind"
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="mb-1 block text-sm font-medium text-gray-300">
                      Live URL
                    </label>
                    <input
                      type="url"
                      value={formData.liveUrl}
                      onChange={(e) =>
                        setFormData({ ...formData, liveUrl: e.target.value })
                      }
                      className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-sm font-medium text-gray-300">
                      Repo URL
                    </label>
                    <input
                      type="url"
                      value={formData.repoUrl}
                      onChange={(e) =>
                        setFormData({ ...formData, repoUrl: e.target.value })
                      }
                      className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    />
                  </div>
                </div>
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-2 text-sm text-gray-300">
                    <input
                      type="checkbox"
                      checked={formData.isPublished}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          isPublished: e.target.checked,
                        })
                      }
                      className="rounded-sm border-gray-700 text-blue-600 focus:ring-blue-500"
                    />
                    Published
                  </label>
                  <label className="flex items-center gap-2 text-sm text-gray-300">
                    <input
                      type="checkbox"
                      checked={formData.isFeatured}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          isFeatured: e.target.checked,
                        })
                      }
                      className="rounded-sm border-gray-700 text-blue-600 focus:ring-blue-500"
                    />
                    Featured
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
                    className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700"
                  >
                    {editingProject ? "Update" : "Create"}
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
