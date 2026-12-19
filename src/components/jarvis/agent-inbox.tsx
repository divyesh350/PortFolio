"use client";
import Link from "next/link";
import { useEffect, useState, useCallback, useRef } from "react";
type Task = { id: string; title: string; state: string; created: string };
const active = (t: Task) => ["Running", "Queued"].includes(t.state);
export function AgentInbox() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const [news, setNews] = useState("");
  const seq = useRef(0);
  const prior = useRef<Task[]>([]);
  const refresh = useCallback(async () => {
    const n = ++seq.current;
    try {
      const response = await fetch("/api/jarvis/background", {
        cache: "no-store",
      });
      if (!response.ok) throw Error();
      const rows: Task[] = await response.json();
      if (n !== seq.current || !Array.isArray(rows)) return;
      const done = rows.find(
        (t) =>
          !active(t) &&
          prior.current.some((old) => old.id === t.id && active(old)),
      );
      if (done) setNews(done.state);
      prior.current = rows;
      setTasks(rows);
      setError(false);
    } catch {
      if (n === seq.current) setError(true);
    }
  }, []);
  const count = tasks.filter(active).length;
  useEffect(() => {
    void refresh();
    const poll = () => {
      if (!document.hidden) void refresh();
    };
    const timer = setInterval(poll, open || count ? 3000 : 12000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      seq.current++;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [refresh, open, count]);
  async function stop(id: string) {
    try {
      const res = await fetch(
        "/api/jarvis/background/" + encodeURIComponent(id) + "/cancel",
        { method: "POST" },
      );
      if (!res.ok && res.status !== 409) throw Error();
      await refresh();
    } catch {
      setError(true);
    }
  }
  return (
    <div className="fixed right-4 top-20 z-50 flex flex-col items-end gap-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setNews("");
        }}
        className="rounded-full border border-cd-line bg-cd-bg px-4 py-2 text-xs text-cd-text shadow-lg"
      >
        Tasks · {count} active <span aria-live="polite">{news}</span>
      </button>
      {open && (
        <aside
          aria-label="Background tasks"
          className="max-h-[65vh] w-96 max-w-[90vw] overflow-y-auto rounded-2xl border border-cd-line bg-cd-bg p-4 text-cd-text shadow-xl"
        >
          <h2 className="text-sm font-semibold">Background work</h2>
          <p className="mt-2 text-xs text-cd-muted">
            Try “Research Bengaluru startups” or “Run Job Scout”. Keep talking
            while they work.
          </p>
          {error && (
            <button
              type="button"
              className="my-3 text-xs underline"
              onClick={() => void refresh()}
            >
              Connection interrupted · Retry
            </button>
          )}
          {tasks.map((t) => (
            <section key={t.id} className="mt-3 border-t border-cd-line pt-3">
              <p className="break-words text-sm">{t.title}</p>
              <div className="mt-2 flex items-center justify-between gap-2 text-xs text-cd-muted">
                <span>
                  {t.state} ·{" "}
                  {new Date(t.created).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
                {active(t) ? (
                  <button type="button" onClick={() => void stop(t.id)}>
                    Cancel result
                  </button>
                ) : t.state === "Ready" ? (
                  <Link
                    className="underline"
                    href={"/artifacts?id=" + encodeURIComponent(t.id)}
                    onClick={() => setOpen(false)}
                  >
                    Open result
                  </Link>
                ) : t.state === "Needs profile" ? (
                  <Link href="/career#profile">Edit profile</Link>
                ) : null}
              </div>
            </section>
          ))}
        </aside>
      )}
    </div>
  );
}
