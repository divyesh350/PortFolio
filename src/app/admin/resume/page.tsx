/**
 * @file page.tsx
 * @description Resume Management Page - Portfolio CMS.
 */

"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";

interface ResumeVersion {
  id: string;
  version: number;
  fileName: string;
  mimeType: string;
  fileSize: number;
  summaryText: string;
  parsedJson: Record<string, unknown>;
  isActive: boolean;
  createdAt: string;
}

interface DiffData {
  projects?: Array<{ title: string }>;
  experiences?: Array<{ role: string; company: string }>;
  skills?: Array<{ title: string }>;
}

export default function ResumePage() {
  const [resumes, setResumes] = useState<ResumeVersion[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedResume, setSelectedResume] = useState<ResumeVersion | null>(
    null,
  );
  const [showUpload, setShowUpload] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [diff, setDiff] = useState<DiffData | null>(null);

  const fetchResumes = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/resume");
      if (res.ok) {
        const data = await res.json();
        setResumes(data.versions);
        if (data.selectedResume && !selectedResume) {
          setSelectedResume(data.selectedResume);
          setDiff(data.diff);
        }
      }
    } catch (error) {
      console.error("Failed to fetch resumes:", error);
    } finally {
      setIsLoading(false);
    }
  }, [selectedResume]);

  useEffect(() => {
    (async () => {
      await fetchResumes();
    })();
  }, [fetchResumes]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.name.endsWith(".pdf") && file.type !== "application/pdf") {
      alert("Only PDF files are supported");
      return;
    }

    if (file.size > 8 * 1024 * 1024) {
      alert("File must be 8 MB or smaller");
      return;
    }

    setUploading(true);
    const formData = new FormData();
    formData.append("file", file);
    formData.append("setActive", "true");

    try {
      const res = await fetch("/api/admin/resume/upload", {
        method: "POST",
        body: formData,
      });

      if (res.ok) {
        setShowUpload(false);
        fetchResumes();
      } else {
        const error = await res.json();
        alert(error.error || "Upload failed");
      }
    } catch {
      alert("An error occurred");
    } finally {
      setUploading(false);
    }
  };

  const handleActivate = async (resume: ResumeVersion) => {
    try {
      const res = await fetch(`/api/admin/resume/${resume.id}/activate`, {
        method: "POST",
      });
      if (res.ok) {
        fetchResumes();
      } else {
        alert("Failed to activate");
      }
    } catch {
      alert("An error occurred");
    }
  };

  const handleSync = async (resume: ResumeVersion) => {
    if (
      !confirm(
        "Sync this resume to portfolio? This will create/update projects, experience, and skills.",
      )
    )
      return;
    try {
      const res = await fetch(`/api/admin/resume/${resume.id}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        alert("Synced successfully!");
        fetchResumes();
      } else {
        const error = await res.json();
        alert(error.error || "Sync failed");
      }
    } catch {
      alert("An error occurred");
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this resume version?")) return;
    try {
      const res = await fetch(`/api/admin/resume/${id}`, { method: "DELETE" });
      if (res.ok) {
        fetchResumes();
      } else {
        alert("Failed to delete");
      }
    } catch {
      alert("An error occurred");
    }
  };

  const formatFileSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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
                  className="text-sm font-medium text-orange-400"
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
            <h1 className="text-3xl font-bold text-white">Resume</h1>
            <p className="mt-1 text-gray-400">
              Manage resume PDF versions and portfolio sync
            </p>
          </div>
          <button
            onClick={() => setShowUpload(true)}
            className="rounded-lg bg-orange-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-orange-700"
          >
            Upload Resume
          </button>
        </div>

        {/* Resume List */}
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
                        Version
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        File
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                        Size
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
                    {resumes.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="px-6 py-12 text-center text-gray-400"
                        >
                          No resume uploaded yet. Click &ldquo;Upload
                          Resume&rdquo; to add one.
                        </td>
                      </tr>
                    ) : (
                      resumes.map((resume) => (
                        <tr
                          key={resume.id}
                          className={`hover:bg-gray-950 ${resume.id === selectedResume?.id ? "bg-gray-950" : ""}`}
                        >
                          <td className="px-6 py-4 font-mono text-white">
                            v{resume.version}
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-300">
                            {resume.fileName}
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-400">
                            {formatFileSize(resume.fileSize)}
                          </td>
                          <td className="px-6 py-4">
                            <span
                              className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${
                                resume.isActive
                                  ? "bg-green-900/30 text-green-400"
                                  : "bg-gray-700 text-gray-400"
                              }`}
                            >
                              {resume.isActive ? "Active" : "Inactive"}
                            </span>
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-400">
                            {new Date(resume.createdAt).toLocaleDateString()}
                          </td>
                          <td className="px-6 py-4 text-right">
                            <div className="flex items-center justify-end gap-2">
                              {!resume.isActive && (
                                <button
                                  onClick={() => handleActivate(resume)}
                                  className="text-sm font-medium text-green-400 hover:text-green-300"
                                >
                                  Activate
                                </button>
                              )}
                              <button
                                onClick={() => handleSync(resume)}
                                className="text-sm font-medium text-blue-400 hover:text-blue-300"
                              >
                                Sync to Portfolio
                              </button>
                              <button
                                onClick={() => handleDelete(resume.id)}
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

              {/* Diff Preview */}
              {diff && (
                <div className="border-t border-gray-800 p-6">
                  <h3 className="mb-4 text-lg font-semibold text-white">
                    Portfolio Sync Preview
                  </h3>
                  <div className="grid grid-cols-1 gap-4 text-sm md:grid-cols-3">
                    <div className="rounded-lg border border-green-800 bg-green-900/20 p-4">
                      <p className="mb-2 font-medium text-green-400">
                        Projects ({diff.projects?.length || 0})
                      </p>
                      <ul className="space-y-1 text-gray-300">
                        {diff.projects
                          ?.slice(0, 5)
                          .map((p: { title: string }, i: number) => (
                            <li key={i}>+ {p.title}</li>
                          ))}
                        {(diff.projects?.length ?? 0) > 5 && (
                          <li className="text-gray-500">
                            +{(diff.projects?.length ?? 0) - 5} more
                          </li>
                        )}
                      </ul>
                    </div>
                    <div className="rounded-lg border border-blue-800 bg-blue-900/20 p-4">
                      <p className="mb-2 font-medium text-blue-400">
                        Experience ({diff.experiences?.length || 0})
                      </p>
                      <ul className="space-y-1 text-gray-300">
                        {diff.experiences
                          ?.slice(0, 5)
                          .map(
                            (
                              e: { role: string; company: string },
                              i: number,
                            ) => (
                              <li key={i}>
                                + {e.role} at {e.company}
                              </li>
                            ),
                          )}
                        {(diff.experiences?.length ?? 0) > 5 && (
                          <li className="text-gray-500">
                            +{(diff.experiences?.length ?? 0) - 5} more
                          </li>
                        )}
                      </ul>
                    </div>
                    <div className="rounded-lg border border-purple-800 bg-purple-900/20 p-4">
                      <p className="mb-2 font-medium text-purple-400">
                        Skills ({diff.skills?.length || 0})
                      </p>
                      <ul className="space-y-1 text-gray-300">
                        {diff.skills
                          ?.slice(0, 5)
                          .map((s: { title: string }, i: number) => (
                            <li key={i}>+ {s.title}</li>
                          ))}
                        {(diff.skills?.length ?? 0) > 5 && (
                          <li className="text-gray-500">
                            +{(diff.skills?.length ?? 0) - 5} more
                          </li>
                        )}
                      </ul>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Upload Modal */}
        {showUpload && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="w-full max-w-md rounded-xl border border-gray-800 bg-gray-900">
              <div className="flex items-center justify-between border-b border-gray-800 p-6">
                <h2 className="text-xl font-bold text-white">Upload Resume</h2>
                <button
                  onClick={() => setShowUpload(false)}
                  className="text-2xl text-gray-400 hover:text-white"
                >
                  &times;
                </button>
              </div>
              <div className="space-y-4 p-6">
                <div>
                  <label className="mb-2 block text-sm font-medium text-gray-300">
                    Select PDF File (max 8MB)
                  </label>
                  <input
                    type="file"
                    accept=".pdf,application/pdf"
                    onChange={handleFileUpload}
                    disabled={uploading}
                    className="w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-white focus:ring-2 focus:ring-orange-500 focus:outline-none"
                  />
                </div>
                <label className="flex items-center gap-2 text-sm text-gray-300">
                  <input
                    type="checkbox"
                    defaultChecked
                    className="rounded-sm border-gray-700 text-orange-600 focus:ring-orange-500"
                  />
                  Set as active resume
                </label>
                <div className="flex justify-end gap-3 border-t border-gray-800 pt-4">
                  <button
                    onClick={() => setShowUpload(false)}
                    disabled={uploading}
                    className="rounded-lg bg-gray-800 px-4 py-2 text-sm font-medium text-gray-300 transition-colors hover:bg-gray-700"
                  >
                    Cancel
                  </button>
                  <button
                    disabled={uploading}
                    className="rounded-lg bg-orange-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-orange-700 disabled:opacity-50"
                  >
                    {uploading ? "Uploading..." : "Upload"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
