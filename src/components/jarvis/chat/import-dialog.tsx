/**
 * @file import-dialog.tsx
 * @description Explicit private chunked text import dialog with section preview,
 *              deduplication, progress indicator, cancellation, and retry for failed chunks.
 *              Never auto-publishes to Brain public scope, Obsidian, or public profiles.
 */

"use client";

import { useMemo, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
} from "@/components/jarvis/spatial/workspace-dialog";
import {
  IMPORT_CHUNK_CHARS,
  MAX_IMPORT_BYTES,
  countCodePoints,
  splitIntoPreviewSections,
  utf8ByteLength,
} from "./chat-limits";

interface ChunkResult {
  index: number;
  heading: string;
  hash: string;
  status: string;
  savedCount?: number;
  needsReviewCount?: number;
  skippedCount?: number;
  failedCount?: number;
  reason?: string;
}

export function PrivateImportDialog({
  open,
  seedText,
  sessionId,
  onClose,
  onImported,
}: {
  open: boolean;
  seedText: string;
  sessionId: string | null;
  onClose: () => void;
  onImported: (summary: {
    savedCount: number;
    needsReviewCount: number;
    failedCount: number;
  }) => void;
}) {
  const [title, setTitle] = useState("Private notes import");
  const [rawText, setRawText] = useState("");
  const [prevSeed, setPrevSeed] = useState("");
  const [deselected, setDeselected] = useState<Record<string, boolean>>({});
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState<ChunkResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  if (open && seedText !== prevSeed) {
    setPrevSeed(seedText);
    if (seedText) setRawText(seedText);
    setResults([]);
    setError(null);
    setProgress(0);
  }

  const sections = useMemo(
    () => splitIntoPreviewSections(rawText, IMPORT_CHUNK_CHARS),
    [rawText],
  );
  const totalBytes = useMemo(() => utf8ByteLength(rawText), [rawText]);
  const totalChars = useMemo(() => countCodePoints(rawText), [rawText]);
  const overBytes = totalBytes > MAX_IMPORT_BYTES;
  const selectedSections = sections.filter(
    (s) => !s.duplicate && !s.overLimit && !deselected[s.hash],
  );

  const runImport = async (onlyHashes?: string[]) => {
    const targets = onlyHashes
      ? sections.filter((s) => onlyHashes.includes(s.hash))
      : selectedSections;
    if (targets.length === 0 || overBytes) return;
    setRunning(true);
    setError(null);
    setProgress(0);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const accumulated: ChunkResult[] = onlyHashes
      ? results.filter((r) => !onlyHashes.includes(r.hash))
      : [];

    let savedCount = 0;
    let needsReviewCount = 0;
    let failedCount = 0;

    try {
      for (let i = 0; i < targets.length; i += 1) {
        if (ctrl.signal.aborted) break;
        const sec = targets[i]!;
        const res = await fetch("/api/jarvis/imports", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: title.trim() || "Private notes import",
            content: sec.content,
            sessionId,
            previewOnly: false,
            selectedHashes: [sec.hash],
          }),
          signal: ctrl.signal,
        });
        if (!res.ok) {
          failedCount += 1;
          accumulated.push({
            index: sec.index,
            heading: sec.heading,
            hash: sec.hash,
            status: "failed",
            reason: `HTTP ${res.status}`,
          });
        } else {
          const data = (await res.json()) as {
            savedCount?: number;
            needsReviewCount?: number;
            failedCount?: number;
            chunks?: ChunkResult[];
          };
          savedCount += data.savedCount ?? 0;
          needsReviewCount += data.needsReviewCount ?? 0;
          failedCount += data.failedCount ?? 0;
          const chunk = data.chunks?.[0];
          accumulated.push(
            chunk ?? {
              index: sec.index,
              heading: sec.heading,
              hash: sec.hash,
              status: "saved",
            },
          );
        }
        setResults([...accumulated]);
        setProgress(Math.round(((i + 1) / targets.length) * 100));
      }
      if (!ctrl.signal.aborted) {
        onImported({ savedCount, needsReviewCount, failedCount });
      }
    } catch (err) {
      if (!(err instanceof Error && err.name === "AbortError")) {
        setError("Import interrupted. Retry failed sections to finish.");
      }
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  };

  const failedHashes = results
    .filter((r) => r.status === "failed")
    .map((r) => r.hash);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          abortRef.current?.abort();
          onClose();
        }
      }}
    >
      <DialogContent title="Private Import (Split & Review)">
        <div className="space-y-3 text-xs text-cd-text">
          <p className="text-cd-muted">
            Long text is split by headings and paragraphs, deduplicated, and
            saved privately to your memory. Nothing is published to Obsidian or
            public profiles automatically.
          </p>
          <div>
            <label
              htmlFor="private-import-title"
              className="mb-1 block font-mono text-3xs tracking-label text-cd-muted uppercase"
            >
              Import label
            </label>
            <input
              id="private-import-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-xs text-cd-text focus:border-cd-text focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="private-import-text"
              className="mb-1 flex items-center justify-between font-mono text-3xs tracking-label text-cd-muted uppercase"
            >
              <span>Text to import</span>
              <span>
                {totalChars.toLocaleString()} chars ·{" "}
                {(totalBytes / 1024).toFixed(1)} KB
              </span>
            </label>
            <textarea
              id="private-import-text"
              rows={6}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="Paste large notes, logs, or profile sections here…"
              className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-2xs text-cd-text focus:border-cd-text focus:outline-none"
            />
            {overBytes ? (
              <p className="mt-1 text-2xs text-cd-bad">
                Exceeds {(MAX_IMPORT_BYTES / 1000).toFixed(0)} KB limit. Import
                in smaller batches.
              </p>
            ) : null}
          </div>

          {sections.length > 0 ? (
            <div className="max-h-44 space-y-1.5 overflow-y-auto rounded-lg border border-cd-line bg-cd-bg/60 p-2">
              <div className="font-mono text-3xs text-cd-muted uppercase">
                Preview · {selectedSections.length} of {sections.length} section
                {sections.length === 1 ? "" : "s"} selected
              </div>
              {sections.map((sec) => {
                const outcome = results.find((r) => r.hash === sec.hash);
                return (
                  <label
                    key={`${sec.hash}-${sec.index}`}
                    className="flex cursor-pointer items-start gap-2 rounded-md border border-cd-line/70 bg-cd-surface px-2.5 py-1.5"
                  >
                    <input
                      type="checkbox"
                      disabled={sec.duplicate || sec.overLimit || running}
                      checked={
                        !sec.duplicate &&
                        !sec.overLimit &&
                        !deselected[sec.hash]
                      }
                      onChange={() =>
                        setDeselected((p) => ({
                          ...p,
                          [sec.hash]: !p[sec.hash],
                        }))
                      }
                      className="mt-0.5"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-cd-text">
                          {sec.heading}
                        </span>
                        <span className="shrink-0 font-mono text-3xs text-cd-muted">
                          {sec.duplicate
                            ? "duplicate"
                            : sec.overLimit
                              ? "over limit"
                              : outcome
                                ? outcome.status
                                : `${sec.charCount.toLocaleString()} ch`}
                        </span>
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          ) : null}

          {running ? (
            <div className="space-y-1">
              <div className="h-1.5 overflow-hidden rounded-full bg-cd-line">
                <div
                  className="h-full bg-cd-text transition-[width]"
                  style={{ width: `${progress}%` }}
                />
              </div>
              <p className="font-mono text-3xs text-cd-muted">
                Importing… {progress}%
              </p>
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="text-2xs text-cd-bad">
              {error}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-cd-line pt-3">
            {failedHashes.length > 0 && !running ? (
              <button
                type="button"
                onClick={() => void runImport(failedHashes)}
                className="min-h-9 rounded-lg border border-cd-line-strong px-3 py-1.5 font-mono text-3xs text-cd-text uppercase hover:border-cd-text"
              >
                Retry failed ({failedHashes.length})
              </button>
            ) : null}
            {running ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="min-h-9 rounded-lg border border-cd-line-strong px-3 py-1.5 font-mono text-3xs text-cd-text uppercase hover:border-cd-text"
              >
                Cancel
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="min-h-9 rounded-lg border border-cd-line px-3 py-1.5 font-mono text-3xs text-cd-muted uppercase hover:text-cd-text"
              >
                Close
              </button>
            )}
            <button
              type="button"
              disabled={running || overBytes || selectedSections.length === 0}
              onClick={() => void runImport()}
              className="min-h-9 rounded-lg bg-cd-btn-bg px-4 py-1.5 text-xs font-semibold text-cd-btn-ink disabled:cursor-not-allowed disabled:opacity-50"
            >
              {running
                ? "Importing…"
                : `Import ${selectedSections.length} section${selectedSections.length === 1 ? "" : "s"}`}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
