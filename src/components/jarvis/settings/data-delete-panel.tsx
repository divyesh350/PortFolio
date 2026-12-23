"use client";

import { Button } from "@/components/ui/button";
import { Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

interface DataCategoryPreview {
  id: string;
  label: string;
  count: number;
}

interface DataPreviewResponse {
  categories: DataCategoryPreview[];
  confirmationPhrase: string;
  kept: string[];
}

interface DataDeleteResponse {
  ok?: boolean;
  deleted?: Record<string, unknown>;
  detail?: string;
}

const CONFIRMATION_PHRASE = "DELETE MY DATA";

async function readApiPayload<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!text.trim()) {
    return {} as T;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(text.trim() || `Request failed (${res.status}).`);
  }
}

export default function DataDeletePanel() {
  const [preview, setPreview] = useState<DataPreviewResponse | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [phrase, setPhrase] = useState("");
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const loadPreview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/settings/data/preview");
      const data = await readApiPayload<
        DataPreviewResponse & {
          detail?: string;
        }
      >(res);
      if (!res.ok) {
        throw new Error(data.detail || "Could not load data counts.");
      }
      setPreview(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load data counts.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) void loadPreview();
    });
    return () => controller.abort();
  }, [loadPreview]);

  const categoryIds = useMemo(
    () => preview?.categories.map((category) => category.id) ?? [],
    [preview],
  );
  const canDelete =
    selected.length > 0 && phrase === CONFIRMATION_PHRASE && !deleting;

  async function handleDelete() {
    if (!canDelete) return;
    setDeleting(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch("/api/settings/data/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          categories: selected,
          confirmationPhrase: phrase,
        }),
      });
      const data = await readApiPayload<DataDeleteResponse>(res);
      if (!res.ok) {
        throw new Error(data.detail || "Delete failed.");
      }
      setResult("Selected personal data was deleted. You are still signed in.");
      setSelected([]);
      setPhrase("");
      await loadPreview();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <section className="rounded-xl border border-cd-bad/40 bg-cd-surface/85 p-5 backdrop-blur-md">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
            <Trash2 className="size-3.5" aria-hidden="true" />
            Danger zone
          </h2>
          <p className="mt-1 text-xs text-cd-muted">
            Irreversible delete of your personal JARVIS data. Login, API keys,
            settings, Obsidian notes, and the public portfolio stay in place.
          </p>
        </div>
      </div>

      {loading ? (
        <p className="text-xs text-cd-muted">Loading counts…</p>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setSelected(categoryIds)}
            >
              Select all
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setSelected([])}
            >
              Clear
            </Button>
          </div>

          <ul className="space-y-2">
            {(preview?.categories ?? []).map((category) => {
              const checked = selected.includes(category.id);
              return (
                <li
                  key={category.id}
                  className="flex items-start justify-between gap-3 rounded-lg border border-cd-line px-3 py-2"
                >
                  <label className="flex min-w-0 items-start gap-2.5 text-sm text-cd-text">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(event) => {
                        const next = event.target.checked;
                        setSelected((current) =>
                          next
                            ? [...current, category.id]
                            : current.filter((id) => id !== category.id),
                        );
                      }}
                      className="mt-0.5 size-4 accent-cd-text"
                    />
                    <span>{category.label}</span>
                  </label>
                  <span className="font-mono text-xs text-cd-muted">
                    {category.count}
                  </span>
                </li>
              );
            })}
          </ul>

          {preview?.kept?.length ? (
            <p className="text-xs text-cd-muted">
              Kept: {preview.kept.join(" · ")}
            </p>
          ) : null}

          <label className="block space-y-1.5">
            <span className="font-mono text-3xs tracking-label text-cd-muted uppercase">
              Type {CONFIRMATION_PHRASE} to confirm
            </span>
            <input
              value={phrase}
              onChange={(event) => setPhrase(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              className="w-full rounded-md border border-cd-line bg-transparent px-3 py-2 font-mono text-sm text-cd-text outline-hidden focus-visible:ring-2 focus-visible:ring-cd-text"
            />
          </label>

          <Button
            type="button"
            variant="danger"
            disabled={!canDelete}
            onClick={() => void handleDelete()}
          >
            {deleting ? "Deleting…" : "Delete selected data"}
          </Button>
        </div>
      )}

      {error ? <p className="mt-3 text-xs text-cd-bad">{error}</p> : null}
      {result ? <p className="mt-3 text-xs text-cd-text">{result}</p> : null}
    </section>
  );
}
