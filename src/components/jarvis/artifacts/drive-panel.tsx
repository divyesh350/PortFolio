"use client";
import { cn } from "@/lib/cn";
import { useState } from "react";
import { workspace } from "@/lib/workspace-client";
type FileItem = { id: string; name: string; mimeType: string };
type Preview = {
  text?: string;
  rows?: unknown[][];
  version?: string;
  range?: string;
  truncated?: boolean;
};
const control =
  "min-h-10 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 disabled:opacity-50";
export default function DrivePanel() {
  const [files, setFiles] = useState<FileItem[]>([]);
  const [query, search] = useState("");
  const [notice, say] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, select] = useState<FileItem>();
  const [preview, show] = useState<Preview>();
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    say("");
    try {
      await fn();
    } catch (error) {
      say(error instanceof Error ? error.message : "Could not load file.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="mb-6 rounded-xl border border-cd-line bg-cd-surface p-4 text-sm">
      <summary className="cursor-pointer font-medium">Google Drive</summary>
      <div className="my-3 flex flex-wrap gap-2">
        <button
          className={control}
          disabled={busy}
          onClick={() =>
            run(async () => {
              show(undefined);
              select(undefined);
              setFiles([]);
              const page = await workspace<{
                files: FileItem[];
                partial: boolean;
              }>("drive/files");
              setFiles(page.files);
              say(
                page.partial
                  ? "Showing the 50 most recent files."
                  : page.files.length
                    ? ""
                    : "No accessible files.",
              );
            })
          }
        >
          Load authorized files
        </button>
        <input
          className={control}
          aria-label="Filter Drive files"
          placeholder="Filter by name"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </div>
      <p role="status">{busy ? "Working…" : notice}</p>
      <div className="mt-3 grid min-w-0 gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <ul className="max-h-96 overflow-auto">
          {files
            .filter((f) => f.name.toLowerCase().includes(query.toLowerCase()))
            .map((f) => (
              <li key={f.id}>
                <button
                  disabled={busy}
                  className="w-full truncate rounded-lg p-2 text-left hover:bg-cd-bg aria-pressed:bg-cd-bg"
                  aria-pressed={selected?.id === f.id}
                  onClick={() =>
                    run(async () => {
                      select(f);
                      show(undefined);
                      show(
                        await workspace<Preview>(
                          "drive/files/" + encodeURIComponent(f.id),
                        ),
                      );
                    })
                  }
                >
                  {f.name}
                </button>
              </li>
            ))}
        </ul>
        {selected && preview && (
          <section key={selected.id} className="min-w-0 space-y-3">
            <h3 className="wrap-anywhere">
              {selected.name} · {preview.range ?? "Text preview"}
            </h3>
            {preview.rows ? (
              <>
                <div className="max-h-72 overflow-auto">
                  <table>
                    <tbody>
                      {preview.rows.map((row, i) => (
                        <tr key={i}>
                          <th className="p-2">{i + 1}</th>
                          {row.map((cell, j) => (
                            <td
                              className="border border-cd-line p-2 whitespace-nowrap"
                              key={j}
                            >
                              {String(cell)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <form
                  className="space-y-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const form = new FormData(e.currentTarget);
                    void run(async () => {
                      const rows = String(form.get("values"))
                        .replace(/\r/g, "")
                        .replace(/\n+$/, "")
                        .split("\n")
                        .map((row) => row.split("\t"));
                      await workspace(
                        "drive/files/" +
                          encodeURIComponent(selected.id) +
                          "/edits",
                        {
                          operation: form.get("operation"),
                          version: preview.version,
                          rows,
                        },
                      );
                      say(
                        "Review the proposed change in Today. No cells have changed yet.",
                      );
                    });
                  }}
                >
                  <p>
                    Private spreadsheets you own only. Paste tab-separated rows
                    for the first tab.
                  </p>
                  <textarea
                    className={cn(control, "w-full")}
                    name="values"
                    aria-label="Sheet values"
                    required
                  />
                  <div className="flex flex-wrap gap-2">
                    <select
                      className={control}
                      name="operation"
                      aria-label="Sheet operation"
                    >
                      <option value="append">Append rows</option>
                      <option value="update">Overwrite from A1</option>
                    </select>
                    <button className={control} disabled={busy}>
                      Queue for approval
                    </button>
                    <a className="self-center underline" href="/today">
                      Review changes
                    </a>
                  </div>
                </form>
              </>
            ) : (
              <p className="max-h-96 overflow-auto wrap-anywhere whitespace-pre-wrap">
                {preview.text}
                {preview.truncated ? "…" : ""}
              </p>
            )}
          </section>
        )}
      </div>
    </details>
  );
}
