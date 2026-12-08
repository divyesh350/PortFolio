/**
 * @file resume-manager.tsx
 * @description Admin client interface for PDF resume upload, Gemini 4 Hydrogen multimodal parsing,
 *              non-destructive portfolio CMS diff preview, transactional sync, and 1-click PDF rollback.
 *
 * @responsibilities
 * - Upload PDFs (<= 8 MB) via POST /api/admin/resume/upload with explicit loading & error feedback.
 * - Preview structured diffs across Projects, Experience, and SkillGroups with per-item checkboxes.
 * - Execute transactional sync via POST /api/admin/resume/[id]/sync without wiping custom links.
 * - Switch active downloadable PDF across stored versions via POST /api/admin/resume/[id]/activate.
 *
 * @dependencies
 * - react: useState, useTransition
 * - src/components/admin/page-header.tsx: PageHeader
 * - src/server/jarvis/resume/resume-service.ts: type-only imports
 *
 * @usedBy
 * - src/app/admin/(dashboard)/resume/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

"use client";

import React, { useState } from "react";
import { PageHeader } from "@/components/admin/page-header";
import { GoogleDriveResumePicker } from "@/components/admin/resume/google-drive-resume-picker";
import type { ResumePortfolioDiff } from "@/server/jarvis/resume/resume-service";

export interface ResumeVersionSummary {
  id: string;
  version: number;
  fileName: string;
  mimeType: string;
  fileSize: number;
  summaryText: string;
  isActive: boolean;
  createdAt: string;
}

interface ResumeManagerProps {
  initialVersions: ResumeVersionSummary[];
  initialSelectedId: string | null;
  initialDiff: ResumePortfolioDiff | null;
}

const MAX_BYTES = 8 * 1024 * 1024;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function diffBadgeClass(
  status: "new" | "updated" | "unchanged" | "possible_match",
): string {
  if (status === "new") {
    return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
  }
  if (status === "updated") {
    return "border-line-strong bg-ink/10 text-ink";
  }
  if (status === "possible_match") {
    return "border-line-strong bg-cd-surface-2 text-ink";
  }
  return "border-line bg-bg text-mute";
}

function buildDefaultSelection(diff: ResumePortfolioDiff | null) {
  return {
    projects: new Set(
      diff?.projects
        .filter((item) => item.status === "new" || item.status === "updated")
        .map((item) => item.key) ?? [],
    ),
    experience: new Set(
      diff?.experience
        .filter((item) => item.status === "new" || item.status === "updated")
        .map((item) => item.key) ?? [],
    ),
    skills: new Set(
      diff?.skills
        .filter((item) => item.status === "new" || item.status === "updated")
        .map((item) => item.key) ?? [],
    ),
  };
}

export function ResumeManager({
  initialVersions,
  initialSelectedId,
  initialDiff,
}: ResumeManagerProps) {
  const [versions, setVersions] =
    useState<ResumeVersionSummary[]>(initialVersions);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSelectedId,
  );
  const [diff, setDiff] = useState<ResumePortfolioDiff | null>(initialDiff);

  const initialSel = buildDefaultSelection(initialDiff);
  const [selectedProjects, setSelectedProjects] = useState<Set<string>>(
    initialSel.projects,
  );
  const [selectedExperience, setSelectedExperience] = useState<Set<string>>(
    initialSel.experience,
  );
  const [selectedSkills, setSelectedSkills] = useState<Set<string>>(
    initialSel.skills,
  );

  const [file, setFile] = useState<File | null>(null);
  const [setLiveOnUpload, setSetLiveOnUpload] = useState(false);
  const [activateOnSync, setActivateOnSync] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [activatingId, setActivatingId] = useState<string | null>(null);
  const [loadingDiffId, setLoadingDiffId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  const selectedResume =
    versions.find((v) => v.id === selectedId) ?? versions[0] ?? null;
  const activeVersion = versions.find((v) => v.isActive) ?? null;

  function applyNewDiff(newDiff: ResumePortfolioDiff | null) {
    setDiff(newDiff);
    const defaults = buildDefaultSelection(newDiff);
    setSelectedProjects(defaults.projects);
    setSelectedExperience(defaults.experience);
    setSelectedSkills(defaults.skills);
  }

  async function refreshVersions(targetId?: string) {
    const query = targetId ? `?resumeId=${encodeURIComponent(targetId)}` : "";
    const res = await fetch(`/api/admin/resume${query}`);
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Failed to refresh resume history.");
    }
    setVersions(data.versions ?? []);
    setSelectedId(data.selectedResume?.id ?? null);
    applyNewDiff(data.diff ?? null);
  }

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!file) {
      setStatusMessage({
        type: "error",
        text: "Select a PDF resume file before uploading.",
      });
      return;
    }
    if (file.size > MAX_BYTES) {
      setStatusMessage({
        type: "error",
        text: "File exceeds the 8 MB limit.",
      });
      return;
    }

    setUploading(true);
    setStatusMessage(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("setActive", String(setLiveOnUpload));

      const res = await fetch("/api/admin/resume/upload", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Resume upload failed.");
      }

      setFile(null);
      await refreshVersions(data.resume?.id);
      setStatusMessage({
        type: "ok",
        text: `Parsed v${data.resume?.version} via Gemini 4 Hydrogen. Review the portfolio diff below before publishing.`,
      });
    } catch (err) {
      setStatusMessage({
        type: "error",
        text: err instanceof Error ? err.message : "Upload failed.",
      });
    } finally {
      setUploading(false);
    }
  }

  async function handleSelectVersion(id: string) {
    setLoadingDiffId(id);
    setStatusMessage(null);
    try {
      await refreshVersions(id);
    } catch (err) {
      setStatusMessage({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Failed to load selected version.",
      });
    } finally {
      setLoadingDiffId(null);
    }
  }

  async function handleSyncPortfolio() {
    if (!selectedResume) return;
    setSyncing(true);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/admin/resume/${selectedResume.id}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectKeys: Array.from(selectedProjects),
          experienceKeys: Array.from(selectedExperience),
          skillGroupKeys: Array.from(selectedSkills),
          activatePdf: activateOnSync,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Portfolio sync failed.");
      }

      await refreshVersions(selectedResume.id);
      const counts = data.syncedCounts ?? {
        projects: 0,
        experience: 0,
        skills: 0,
      };
      setStatusMessage({
        type: "ok",
        text: `Published v${selectedResume.version} and synced ${counts.projects} projects, ${counts.experience} experience entries, and ${counts.skills} skill groups. Brain RAG embedding queued.`,
      });
    } catch (err) {
      setStatusMessage({
        type: "error",
        text: err instanceof Error ? err.message : "Sync failed.",
      });
    } finally {
      setSyncing(false);
    }
  }

  async function handleActivateRollback(id: string, version: number) {
    setActivatingId(id);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/admin/resume/${id}/activate`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Rollback failed.");
      }
      await refreshVersions(id);
      setStatusMessage({
        type: "ok",
        text: `Rolled back live public PDF to v${version} and refreshed / + Brain memory.`,
      });
    } catch (err) {
      setStatusMessage({
        type: "error",
        text: err instanceof Error ? err.message : "Activation failed.",
      });
    } finally {
      setActivatingId(null);
    }
  }

  function toggleSetItem(
    setter: React.Dispatch<React.SetStateAction<Set<string>>>,
    key: string,
  ) {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="SITE // MULTIMODAL RESUME SYNC"
        title="Resume & Portfolio Sync"
        description="Upload a PDF resume for high-reasoning Gemini 4 Hydrogen extraction, inspect safe non-clobbering CMS diffs, publish updates to Neon + Brain RAG, or roll back the live public PDF."
        actions={
          activeVersion ? (
            <a
              href="/api/resume"
              download="Divyesh-Bakaraniya-Resume.pdf"
              className="inline-flex min-h-10 items-center gap-2 rounded-md border border-line-strong bg-ink/10 px-3.5 py-2 font-mono text-xs font-semibold text-ink no-underline transition hover:bg-white/10"
            >
              <span>Download Live v{activeVersion.version}</span>
            </a>
          ) : null
        }
      />

      {statusMessage && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-xs sm:text-sm ${
            statusMessage.type === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : "border-red/40 bg-red/10 text-red"
          }`}
        >
          {statusMessage.text}
        </div>
      )}

      {/* Upload & Parse Card */}
      <form
        onSubmit={handleUpload}
        className="space-y-4 rounded-xl border border-line bg-cd-surface/60 p-5"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-lg font-bold tracking-wide text-ink uppercase">
              Upload Resume PDF
            </h2>
            <p className="text-xs text-mute">
              Sent directly to Gemini 4 Hydrogen native PDF input (no fragile
              text scraping). Max 8 MB.
            </p>
          </div>
          {activeVersion && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-2xs text-emerald-300">
              <span className="size-1.5 rounded-full bg-emerald-400" />
              Live on /: v{activeVersion.version}
            </span>
          )}
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <label className="flex-1 cursor-pointer rounded-lg border border-dashed border-line bg-bg/70 px-4 py-3 transition hover:border-ink/40">
            <span className="block text-xs font-medium text-ink">
              {file
                ? `${file.name} (${formatBytes(file.size)})`
                : "Choose PDF resume file..."}
            </span>
            <input
              type="file"
              accept="application/pdf,.pdf"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="sr-only"
            />
          </label>

          <button
            type="submit"
            disabled={uploading || !file}
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg bg-cd-btn-bg px-5 py-2.5 font-mono text-xs font-bold tracking-wider text-bg uppercase transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {uploading ? "Parsing PDF..." : "Upload & Extract Diff"}
          </button>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-mute select-none">
          <input
            type="checkbox"
            checked={setLiveOnUpload}
            onChange={(e) => setSetLiveOnUpload(e.target.checked)}
            className="size-4 accent-ink"
          />
          <span>Set as live downloadable PDF immediately after upload</span>
        </label>

        <div className="border-t border-line pt-3">
          <GoogleDriveResumePicker
            setActive={setLiveOnUpload}
            disabled={uploading}
            onError={(msg) => setStatusMessage({ type: "error", text: msg })}
            onImported={async (payload) => {
              await refreshVersions(payload.resume?.id);
              setStatusMessage({
                type: "ok",
                text: `Imported v${payload.resume?.version} from Google Drive & parsed via Gemini 4 Hydrogen.`,
              });
            }}
          />
        </div>
      </form>

      {/* Safe CMS Diff Preview */}
      {selectedResume && diff && (
        <section className="space-y-5 rounded-xl border border-line bg-cd-surface/60 p-5">
          <div className="flex flex-col gap-3 border-b border-line pb-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-lg font-bold tracking-wide text-ink uppercase">
                  Portfolio CMS Diff — v{selectedResume.version}
                </h2>
                <span
                  className={`rounded-full border px-2 py-0.5 font-mono text-3xs uppercase ${
                    selectedResume.isActive
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                      : "border-line-strong bg-ink/10 text-ink"
                  }`}
                >
                  {selectedResume.isActive ? "Live PDF" : "Staged Version"}
                </span>
              </div>
              <p className="mt-1 text-xs text-mute">
                Checked items upsert into Neon inside one transaction.
                Hand-tuned <code className="font-mono text-ink">liveUrl</code> /{" "}
                <code className="font-mono text-ink">repoUrl</code> fields are
                preserved when omitted from the PDF.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-ink">
                <input
                  type="checkbox"
                  checked={activateOnSync}
                  onChange={(e) => setActivateOnSync(e.target.checked)}
                  className="size-4 accent-ink"
                />
                <span>Activate PDF for /</span>
              </label>
              <button
                type="button"
                onClick={handleSyncPortfolio}
                disabled={syncing}
                className="inline-flex min-h-10 items-center justify-center rounded-lg border border-line-strong bg-cd-btn-bg px-4 py-2 font-mono text-xs font-bold tracking-wider text-bg uppercase transition hover:opacity-90 disabled:opacity-50"
              >
                {syncing ? "Publishing..." : "Publish Resume & Sync Portfolio"}
              </button>
            </div>
          </div>

          <div className="rounded-lg border border-line bg-bg/70 p-3.5">
            <p className="mb-1 font-mono text-3xs tracking-widest text-ink uppercase">
              Extracted Summary & Brain RAG Payload
            </p>
            <p className="line-clamp-5 text-xs/relaxed whitespace-pre-line text-ink-soft">
              {selectedResume.summaryText}
            </p>
          </div>

          {/* Projects Diff Table */}
          <div className="space-y-2">
            <h3 className="font-mono text-xs font-bold tracking-widest text-mute uppercase">
              Projects ({diff.projects.length})
            </h3>
            <div className="overflow-x-auto rounded-lg border border-line">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="border-b border-line bg-bg/90 font-mono text-3xs tracking-wider text-mute uppercase">
                  <tr>
                    <th scope="col" className="w-10 px-3 py-2.5">
                      Sync
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      Status
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      Title & Stack
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      Summary
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      Links Preservation
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {diff.projects.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="px-3 py-4 text-center text-mute"
                      >
                        No projects extracted from this PDF.
                      </td>
                    </tr>
                  ) : (
                    diff.projects.map((item) => (
                      <tr key={item.key} className="hover:bg-bg/40">
                        <td className="px-3 py-2.5 align-top">
                          <input
                            type="checkbox"
                            checked={selectedProjects.has(item.key)}
                            onChange={() =>
                              toggleSetItem(setSelectedProjects, item.key)
                            }
                            aria-label={`Sync project ${item.title}`}
                            className="mt-0.5 size-4 accent-ink"
                          />
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <span
                            className={`inline-block rounded-full border px-2 py-0.5 font-mono text-3xs uppercase ${diffBadgeClass(item.status)}`}
                          >
                            {item.status}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <p className="font-medium text-ink">{item.title}</p>
                          <p className="mt-0.5 font-mono text-3xs text-mute">
                            {item.proposedTechStack.join(" · ") || "—"}
                          </p>
                        </td>
                        <td className="max-w-md px-3 py-2.5 align-top text-ink-soft">
                          {item.proposedSummary}
                        </td>
                        <td className="px-3 py-2.5 align-top font-mono text-3xs text-mute">
                          {item.existingLiveUrl || item.proposedLiveUrl
                            ? `Live: ${item.proposedLiveUrl ?? `${item.existingLiveUrl} (kept)`}`
                            : "Live: none"}
                          <br />
                          {item.existingRepoUrl || item.proposedRepoUrl
                            ? `Repo: ${item.proposedRepoUrl ?? `${item.existingRepoUrl} (kept)`}`
                            : "Repo: none"}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Experience Diff Table */}
          <div className="space-y-2">
            <h3 className="font-mono text-xs font-bold tracking-widest text-mute uppercase">
              Experience ({diff.experience.length})
            </h3>
            <div className="overflow-x-auto rounded-lg border border-line">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="border-b border-line bg-bg/90 font-mono text-3xs tracking-wider text-mute uppercase">
                  <tr>
                    <th scope="col" className="w-10 px-3 py-2.5">
                      Sync
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      Status
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      Company & Role
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      Period & Location
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      Highlights
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {diff.experience.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="px-3 py-4 text-center text-mute"
                      >
                        No experience roles extracted from this PDF.
                      </td>
                    </tr>
                  ) : (
                    diff.experience.map((item) => (
                      <tr key={item.key} className="hover:bg-bg/40">
                        <td className="px-3 py-2.5 align-top">
                          <input
                            type="checkbox"
                            checked={selectedExperience.has(item.key)}
                            onChange={() =>
                              toggleSetItem(setSelectedExperience, item.key)
                            }
                            aria-label={`Sync experience ${item.company} ${item.role}`}
                            className="mt-0.5 size-4 accent-ink"
                          />
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <span
                            className={`inline-block rounded-full border px-2 py-0.5 font-mono text-3xs uppercase ${diffBadgeClass(item.status)}`}
                          >
                            {item.status}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 align-top">
                          <p className="font-medium text-ink">{item.role}</p>
                          <p className="text-mute">{item.company}</p>
                        </td>
                        <td className="px-3 py-2.5 align-top font-mono text-2xs text-ink-soft">
                          {item.proposedPeriod}
                          <br />
                          <span className="text-mute">
                            {item.proposedLocation}
                          </span>
                        </td>
                        <td className="max-w-md px-3 py-2.5 align-top text-ink-soft">
                          {item.proposedHighlights.length} bullet(s)
                          {item.proposedHighlights[0]
                            ? ` — "${item.proposedHighlights[0]}"`
                            : ""}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Skill Groups Diff Table */}
          <div className="space-y-2">
            <h3 className="font-mono text-xs font-bold tracking-widest text-mute uppercase">
              Skill Groups ({diff.skills.length})
            </h3>
            <div className="overflow-x-auto rounded-lg border border-line">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="border-b border-line bg-bg/90 font-mono text-3xs tracking-wider text-mute uppercase">
                  <tr>
                    <th scope="col" className="w-10 px-3 py-2.5">
                      Sync
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      Status
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      Category
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      Merged Skills Preview
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {diff.skills.map((item) => (
                    <tr key={item.key} className="hover:bg-bg/40">
                      <td className="px-3 py-2.5 align-top">
                        <input
                          type="checkbox"
                          checked={selectedSkills.has(item.key)}
                          onChange={() =>
                            toggleSetItem(setSelectedSkills, item.key)
                          }
                          aria-label={`Sync skill group ${item.category}`}
                          className="mt-0.5 size-4 accent-ink"
                        />
                      </td>
                      <td className="px-3 py-2.5 align-top">
                        <span
                          className={`inline-block rounded-full border px-2 py-0.5 font-mono text-3xs uppercase ${diffBadgeClass(item.status)}`}
                        >
                          {item.status}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 align-top font-medium text-ink">
                        {item.category}
                        {item.addedItems.length > 0 && (
                          <span className="ml-2 font-mono text-3xs text-emerald-300">
                            +{item.addedItems.length} new
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 align-top text-ink-soft">
                        {item.proposedItems.join(", ")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* Version History & 1-Click Rollback */}
      <section className="space-y-3 rounded-xl border border-line bg-cd-surface/60 p-5">
        <h2 className="font-display text-lg font-bold tracking-wide text-ink uppercase">
          Resume Version History ({versions.length})
        </h2>
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="border-b border-line bg-bg/90 font-mono text-3xs tracking-wider text-mute uppercase">
              <tr>
                <th scope="col" className="px-3 py-2.5">
                  Version
                </th>
                <th scope="col" className="px-3 py-2.5">
                  File
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Size
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Uploaded
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {versions.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-6 text-center text-mute">
                    No resume versions uploaded yet. Upload your first PDF
                    above.
                  </td>
                </tr>
              ) : (
                versions.map((v) => (
                  <tr
                    key={v.id}
                    className={
                      v.id === selectedId ? "bg-ink/10" : "hover:bg-bg/40"
                    }
                  >
                    <td className="px-3 py-2.5 font-mono font-bold text-ink">
                      v{v.version}
                      {v.isActive && (
                        <span className="ml-2 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-3xs font-semibold text-emerald-300 uppercase">
                          Live
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-ink-soft">{v.fileName}</td>
                    <td className="px-3 py-2.5 font-mono text-mute">
                      {formatBytes(v.fileSize)}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-mute">
                      {new Date(v.createdAt).toLocaleString()}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleSelectVersion(v.id)}
                          disabled={loadingDiffId === v.id}
                          className="rounded-sm border border-line bg-bg px-2.5 py-1 font-mono text-2xs text-ink transition hover:border-ink/40"
                        >
                          {loadingDiffId === v.id
                            ? "Loading..."
                            : v.id === selectedId
                              ? "Viewing Diff"
                              : "Inspect Diff"}
                        </button>
                        {!v.isActive && (
                          <button
                            type="button"
                            onClick={() =>
                              handleActivateRollback(v.id, v.version)
                            }
                            disabled={activatingId === v.id}
                            className="rounded-sm border border-line-strong bg-ink/10 px-2.5 py-1 font-mono text-2xs text-ink transition hover:bg-white/10 disabled:opacity-50"
                          >
                            {activatingId === v.id
                              ? "Switching..."
                              : "Rollback to Live"}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
