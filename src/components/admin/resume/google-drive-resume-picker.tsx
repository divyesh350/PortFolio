/**
 * @file google-drive-resume-picker.tsx
 * @description Monochrome Google Drive PDF / Google Doc picker for attaching a resume
 *              into Onboarding Step 1 or the Resume Manager without leaving the page.
 *
 * @responsibilities
 * - Fetch PDF and Google Doc candidates from `GET /api/admin/google/drive/resumes`.
 * - Support optional filename search filtering and click-to-import via
 *   `POST /api/admin/resume/from-drive`.
 * - Surface structured backend errors (`error ?? detail`) cleanly.
 *
 * @usedBy
 * - src/components/admin/OnboardingWizard.tsx
 * - src/components/admin/resume/resume-manager.tsx
 *
 * @author Divyesh
 * @created 2026-12-08
 */

"use client";

import { useCallback, useState } from "react";
import { FileText, HardDrive, Loader2, Search, X } from "lucide-react";

export interface DriveResumeFile {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
  modifiedTime?: string | null;
}

export interface ImportedDriveResumePayload {
  resume?: {
    id: string;
    version: number;
    fileName: string;
    summaryText: string;
    isActive: boolean;
    parsedJson?: unknown;
  };
  error?: string;
  detail?: string;
}

interface GoogleDriveResumePickerProps {
  setActive?: boolean;
  disabled?: boolean;
  onImported: (payload: ImportedDriveResumePayload) => Promise<void> | void;
  onError?: (message: string) => void;
}

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return "Google Doc";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function GoogleDriveResumePicker({
  setActive = false,
  disabled = false,
  onImported,
  onError,
}: GoogleDriveResumePickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [loadingList, setLoadingList] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [files, setFiles] = useState<DriveResumeFile[]>([]);
  const [localError, setLocalError] = useState<string | null>(null);

  const loadFiles = useCallback(async (searchText: string) => {
    setLoadingList(true);
    setLocalError(null);
    try {
      const params = searchText.trim()
        ? `?q=${encodeURIComponent(searchText.trim())}`
        : "";
      const res = await fetch(`/api/admin/google/drive/resumes${params}`);
      const body = (await res.json().catch(() => ({}))) as {
        files?: DriveResumeFile[];
        error?: string;
        detail?: string;
      };
      if (!res.ok) {
        setLocalError(
          body.error ??
            body.detail ??
            "Connect Google Workspace in Settings to browse Google Drive.",
        );
        setFiles([]);
        return;
      }
      setFiles(Array.isArray(body.files) ? body.files : []);
    } catch {
      setLocalError("Network error loading Google Drive files.");
      setFiles([]);
    } finally {
      setLoadingList(false);
    }
  }, []);

  async function handleToggle() {
    if (disabled || importingId) return;
    if (!open) {
      setOpen(true);
      await loadFiles(query);
    } else {
      setOpen(false);
    }
  }

  async function handleImport(file: DriveResumeFile) {
    if (importingId) return;
    setImportingId(file.id);
    setLocalError(null);
    try {
      const res = await fetch("/api/admin/resume/from-drive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileId: file.id, setActive }),
      });
      const body = (await res
        .json()
        .catch(() => ({}))) as ImportedDriveResumePayload;
      if (!res.ok || !body.resume) {
        const message =
          body.error ??
          body.detail ??
          "Failed to import resume from Google Drive.";
        setLocalError(message);
        onError?.(message);
        return;
      }
      setOpen(false);
      await onImported(body);
    } catch {
      const message = "Network error importing resume from Google Drive.";
      setLocalError(message);
      onError?.(message);
    } finally {
      setImportingId(null);
    }
  }

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void handleToggle()}
          disabled={disabled || Boolean(importingId)}
          className="inline-flex items-center gap-2 rounded-sm border border-cd-line-strong bg-cd-surface px-3.5 py-2 font-mono text-2xs tracking-wider text-cd-text uppercase transition-colors hover:border-cd-text disabled:cursor-not-allowed disabled:opacity-50"
        >
          <HardDrive className="size-3.5" aria-hidden="true" />
          {open ? "Close Google Drive" : "Attach from Google Drive"}
        </button>
        {importingId ? (
          <span className="inline-flex items-center gap-1.5 font-mono text-2xs text-cd-muted">
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            Importing &amp; parsing via Gemini 4 Hydrogen...
          </span>
        ) : null}
      </div>

      {open ? (
        <div className="space-y-3 rounded-sm border border-cd-line-strong bg-cd-bg p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
              Google Drive PDFs &amp; Docs
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close Google Drive picker"
              className="text-cd-muted hover:text-cd-text"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-cd-faint"
                aria-hidden="true"
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void loadFiles(query);
                  }
                }}
                placeholder="Search Drive by filename..."
                className="w-full rounded-sm border border-cd-line bg-cd-surface py-1.5 pr-3 pl-8 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-text focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => void loadFiles(query)}
              disabled={loadingList}
              className="rounded-sm border border-cd-line-strong bg-cd-surface px-3 py-1.5 font-mono text-2xs tracking-wider text-cd-text uppercase hover:border-cd-text disabled:opacity-50"
            >
              {loadingList ? "..." : "Search"}
            </button>
          </div>

          {localError ? (
            <p
              role="alert"
              className="border border-cd-bad/40 bg-cd-bad/10 px-3 py-2 font-mono text-2xs text-cd-bad"
            >
              {localError}
            </p>
          ) : null}

          {loadingList ? (
            <p className="py-4 text-center font-mono text-2xs text-cd-muted">
              Loading Google Drive files...
            </p>
          ) : files.length === 0 && !localError ? (
            <p className="py-4 text-center font-mono text-2xs text-cd-faint">
              No PDF or Google Doc resumes found matching your query.
            </p>
          ) : (
            <ul className="max-h-56 divide-y divide-cd-line overflow-y-auto border border-cd-line bg-cd-surface">
              {files.map((file) => {
                const isImporting = importingId === file.id;
                return (
                  <li key={file.id}>
                    <button
                      type="button"
                      onClick={() => void handleImport(file)}
                      disabled={Boolean(importingId)}
                      className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-cd-surface-2 disabled:opacity-50"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <FileText
                          className="size-3.5 shrink-0 text-cd-muted"
                          aria-hidden="true"
                        />
                        <span className="truncate text-xs text-cd-text">
                          {file.name}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-3xs text-cd-faint">
                        {isImporting ? "Importing..." : formatBytes(file.size)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
