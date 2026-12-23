"use client";
import { useEffect, useState } from "react";

type Health = {
  total: number;
  embedded: number;
  pending: number;
  rows: {
    id: string;
    title: string | null;
    source: string;
    error: string;
    retry: string | null;
  }[];
};

export default function IndexPanel() {
  const [health, setHealth] = useState<Health | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/brain/index", { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!controller.signal.aborted) setHealth(data);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setNotice("Could not load index health.");
      });
    return () => controller.abort();
  }, [refresh]);
  async function rebuild() {
    if (
      !window.confirm(
        "Queue all eligible memories for re-embedding? This uses Gemini quota.",
      )
    )
      return;
    setBusy(true);
    try {
      const response = await fetch("/api/brain/index/rebuild", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      setNotice(
        `${result.queued} memories queued. The worker checks every five minutes.`,
      );
      setRefresh((n) => n + 1);
    } catch {
      setNotice("Could not queue rebuild.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mx-auto max-w-3xl px-5 pt-8 pb-28">
      <h1 className="text-xl font-semibold">Memory index</h1>
      <div className="my-5 flex flex-wrap gap-3 text-sm">
        <button
          className="rounded-lg border border-cd-line px-4 py-2"
          onClick={() => {
            setNotice("");
            setRefresh((n) => n + 1);
          }}
        >
          Refresh
        </button>
        <button
          className="rounded-lg bg-cd-btn-bg px-4 py-2 text-cd-btn-ink disabled:opacity-50"
          disabled={busy || !health}
          onClick={rebuild}
        >
          {busy ? "Queuing…" : "Rebuild index"}
        </button>
      </div>
      <p role="status">{notice || (!health ? "Loading index…" : "")}</p>
      {health && (
        <>
          <p className="my-5 font-mono text-sm">
            {health.embedded} of {health.total} active memories embedded ·{" "}
            {health.pending} pending or failed
          </p>
          {health.pending > health.rows.length && (
            <p>Showing the first {health.rows.length} entries.</p>
          )}
          <ul>
            {health.rows.map((row) => (
              <li
                className="border-t border-cd-line py-4 wrap-anywhere"
                key={row.id}
              >
                <strong>{row.title || row.source}</strong>
                <p className="text-sm text-cd-muted">
                  {row.error}
                  {row.retry &&
                    ` · Retry after ${new Date(row.retry).toLocaleString()}`}
                </p>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
