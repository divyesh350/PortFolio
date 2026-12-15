/**
 * @file page.tsx
 * @description Resume Management Page — Portfolio Command Deck CMS.
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, FileText, RefreshCw, Trash2, Upload } from "lucide-react";

import { PageHeader } from "@/components/admin/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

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

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function ResumePage() {
  const [resumes, setResumes] = useState<ResumeVersion[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [selectedResume, setSelectedResume] = useState<ResumeVersion | null>(
    null,
  );
  const [showUpload, setShowUpload] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [setActiveOnUpload, setSetActiveOnUpload] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [diff, setDiff] = useState<DiffData | null>(null);

  const fetchResumes = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/resume");
      if (res.ok) {
        const data = await res.json();
        setResumes(data.versions ?? []);
        if (data.selectedResume) {
          setSelectedResume(data.selectedResume);
          setDiff(data.diff ?? null);
        } else {
          setSelectedResume(null);
          setDiff(null);
        }
        setErrorBanner(null);
      } else {
        setErrorBanner("Failed to fetch resume versions.");
      }
    } catch {
      setErrorBanner("Unable to reach API while fetching resumes.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await fetchResumes();
    })();
  }, [fetchResumes]);

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setErrorBanner("Please choose a PDF file to upload.");
      return;
    }

    if (
      !selectedFile.name.toLowerCase().endsWith(".pdf") &&
      selectedFile.type !== "application/pdf"
    ) {
      setErrorBanner("Only PDF files are supported.");
      return;
    }

    if (selectedFile.size > 8 * 1024 * 1024) {
      setErrorBanner("Resume PDF must be 8 MB or smaller.");
      return;
    }

    setErrorBanner(null);
    setStatusMessage(null);
    setUploading(true);

    const formData = new FormData();
    formData.append("file", selectedFile);
    formData.append("setActive", setActiveOnUpload ? "true" : "false");

    try {
      const res = await fetch("/api/admin/resume/upload", {
        method: "POST",
        body: formData,
      });

      if (res.ok) {
        setShowUpload(false);
        setSelectedFile(null);
        setStatusMessage("Resume uploaded and parsed successfully.");
        await fetchResumes();
      } else {
        const err = await res.json().catch(() => null);
        setErrorBanner(err?.error || err?.detail || "Upload failed.");
      }
    } catch {
      setErrorBanner("Network error during resume upload.");
    } finally {
      setUploading(false);
    }
  };

  const handleActivate = async (resume: ResumeVersion) => {
    setErrorBanner(null);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/admin/resume/${resume.id}/activate`, {
        method: "POST",
      });
      if (res.ok) {
        setStatusMessage(`v${resume.version} is now the active resume.`);
        await fetchResumes();
      } else {
        setErrorBanner("Failed to activate resume.");
      }
    } catch {
      setErrorBanner("Network error while activating resume.");
    }
  };

  const handleSync = async (resume: ResumeVersion) => {
    if (
      !confirm(
        "Sync this resume to your portfolio? This updates projects, experience, and skills.",
      )
    ) {
      return;
    }
    setErrorBanner(null);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/admin/resume/${resume.id}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        setStatusMessage(`Synced portfolio from resume v${resume.version}.`);
        await fetchResumes();
      } else {
        const err = await res.json().catch(() => null);
        setErrorBanner(err?.error || err?.detail || "Portfolio sync failed.");
      }
    } catch {
      setErrorBanner("Network error while syncing resume.");
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this resume version?")) return;
    setErrorBanner(null);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/admin/resume/${id}`, { method: "DELETE" });
      if (res.ok) {
        setStatusMessage("Resume version deleted.");
        await fetchResumes();
      } else {
        setErrorBanner("Failed to delete resume version.");
      }
    } catch {
      setErrorBanner("Network error while deleting resume.");
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Portfolio CMS"
        title="Resume"
        description="Manage PDF resume versions, active download state, and AI auto-sync diffs."
        actions={
          <Button variant="primary" onClick={() => setShowUpload(true)}>
            <Upload className="size-4" aria-hidden="true" />
            <span>Upload Resume</span>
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

      {statusMessage ? (
        <div
          role="status"
          className="rounded-lg border border-cd-ok/40 bg-cd-ok/10 px-4 py-2.5 text-xs text-cd-ok"
        >
          {statusMessage}
        </div>
      ) : null}

      {isLoading ? (
        <div className="rounded-xl border border-cd-line bg-cd-surface p-8 text-center font-mono text-xs text-cd-muted">
          Loading resume versions…
        </div>
      ) : resumes.length === 0 ? (
        <EmptyState
          icon={<FileText className="size-4" />}
          title="No resume uploaded yet"
          description="Upload a PDF resume to enable the public Download Resume CTA and auto-sync."
          action={
            <Button variant="primary" onClick={() => setShowUpload(true)}>
              <Upload className="size-4" aria-hidden="true" />
              <span>Upload Resume</span>
            </Button>
          }
        />
      ) : (
        <div className="space-y-6">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Version</TableHead>
                <TableHead>File</TableHead>
                <TableHead>Size</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {resumes.map((resume) => (
                <TableRow
                  key={resume.id}
                  className={
                    resume.id === selectedResume?.id
                      ? "bg-cd-surface-2/60"
                      : undefined
                  }
                >
                  <TableCell className="font-mono text-xs text-cd-text">
                    v{resume.version}
                  </TableCell>
                  <TableCell className="text-compact text-cd-text">
                    {resume.fileName}
                  </TableCell>
                  <TableCell className="font-mono text-xs text-cd-muted">
                    {formatFileSize(resume.fileSize)}
                  </TableCell>
                  <TableCell>
                    <Badge dot tone={resume.isActive ? "ok" : "muted"}>
                      {resume.isActive ? "Active" : "Inactive"}
                    </Badge>
                  </TableCell>
                  <TableCell className="font-mono text-xs text-cd-muted">
                    {new Date(resume.createdAt).toLocaleDateString()}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      {!resume.isActive ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleActivate(resume)}
                        >
                          <Check className="size-3.5" aria-hidden="true" />
                          <span>Activate</span>
                        </Button>
                      ) : null}
                      <Button
                        variant="signal"
                        size="sm"
                        onClick={() => handleSync(resume)}
                      >
                        <RefreshCw className="size-3.5" aria-hidden="true" />
                        <span>Sync</span>
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => handleDelete(resume.id)}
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

          {diff ? (
            <section className="space-y-4 rounded-xl border border-cd-line bg-cd-surface p-5">
              <div className="flex items-center justify-between">
                <h2 className="font-mono text-2xs font-bold tracking-eyebrow text-cd-muted uppercase">
                  Portfolio Sync Preview
                </h2>
                {selectedResume ? (
                  <Badge tone="muted">v{selectedResume.version}</Badge>
                ) : null}
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div className="rounded-lg border border-cd-line bg-cd-bg/60 p-4">
                  <p className="mb-2 font-mono text-2xs tracking-label text-cd-muted uppercase">
                    Projects ({diff.projects?.length || 0})
                  </p>
                  <ul className="space-y-1 text-xs text-cd-text">
                    {diff.projects?.slice(0, 5).map((p, i) => (
                      <li key={i}>+ {p.title}</li>
                    ))}
                    {(diff.projects?.length ?? 0) > 5 ? (
                      <li className="text-cd-faint">
                        +{(diff.projects?.length ?? 0) - 5} more
                      </li>
                    ) : null}
                  </ul>
                </div>

                <div className="rounded-lg border border-cd-line bg-cd-bg/60 p-4">
                  <p className="mb-2 font-mono text-2xs tracking-label text-cd-muted uppercase">
                    Experience ({diff.experiences?.length || 0})
                  </p>
                  <ul className="space-y-1 text-xs text-cd-text">
                    {diff.experiences?.slice(0, 5).map((e, i) => (
                      <li key={i}>
                        + {e.role} at {e.company}
                      </li>
                    ))}
                    {(diff.experiences?.length ?? 0) > 5 ? (
                      <li className="text-cd-faint">
                        +{(diff.experiences?.length ?? 0) - 5} more
                      </li>
                    ) : null}
                  </ul>
                </div>

                <div className="rounded-lg border border-cd-line bg-cd-bg/60 p-4">
                  <p className="mb-2 font-mono text-2xs tracking-label text-cd-muted uppercase">
                    Skills ({diff.skills?.length || 0})
                  </p>
                  <ul className="space-y-1 text-xs text-cd-text">
                    {diff.skills?.slice(0, 5).map((s, i) => (
                      <li key={i}>+ {s.title}</li>
                    ))}
                    {(diff.skills?.length ?? 0) > 5 ? (
                      <li className="text-cd-faint">
                        +{(diff.skills?.length ?? 0) - 5} more
                      </li>
                    ) : null}
                  </ul>
                </div>
              </div>
            </section>
          ) : null}
        </div>
      )}

      <Dialog
        open={showUpload}
        onOpenChange={(open) => {
          setShowUpload(open);
          if (!open) setSelectedFile(null);
        }}
      >
        <DialogContent title="Upload Resume">
          <form onSubmit={handleUploadSubmit} className="space-y-4">
            <Field label="Select PDF File" hint="max 8 MB">
              <input
                type="file"
                accept=".pdf,application/pdf"
                disabled={uploading}
                onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                className="block w-full cursor-pointer rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-compact text-cd-text file:mr-3 file:cursor-pointer file:rounded-md file:border file:border-cd-line-strong file:bg-cd-surface-2 file:px-3 file:py-1 file:text-xs file:font-medium file:text-cd-text"
              />
            </Field>

            <label className="flex cursor-pointer items-center gap-2 text-compact text-cd-text">
              <input
                type="checkbox"
                checked={setActiveOnUpload}
                onChange={(e) => setSetActiveOnUpload(e.target.checked)}
                className="size-4 accent-cd-btn-bg"
              />
              Set as active resume immediately
            </label>

            <div className="flex justify-end gap-2.5 border-t border-cd-line pt-4">
              <Button
                type="button"
                variant="outline"
                disabled={uploading}
                onClick={() => setShowUpload(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={uploading || !selectedFile}
              >
                {uploading ? "Uploading…" : "Upload PDF"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
