"use client";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { useEffect, useState, useCallback, useRef } from "react";
type Task = { id: string; title: string; state: string; created: string };
const active = (t: Task) => ["Running", "Queued"].includes(t.state);
export function AgentInbox() {
  const path = usePathname();
  return path === "/today" ? null : <ExecutionConsole />;
}
export function ExecutionConsole({
  children,
  onActivity,
}: {
  children?: React.ReactNode;
  onActivity?: (count: number, state: string) => void;
}) {
  const [tab, setTab] = useState("Agents");
  const [outputs, setOutputs] = useState<
    { id: string; title: string }[] | null
  >(null);
  const [sessions, setSessions] = useState<
    { id: string; site: string; status: string }[] | null
  >(null);
  const [query, setQuery] = useState("");
  const [loadError, setLoadError] = useState(false);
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
      const done = rows.filter(
        (t) =>
          !active(t) &&
          prior.current.some((old) => old.id === t.id && active(old)),
      );
      if (done.length)
        setNews(done.map((t) => t.title + " · " + t.state).join(", "));
      onActivity?.(rows.filter(active).length, done[0]?.state ?? "");
      prior.current = rows;
      setTasks(rows);
      setError(false);
    } catch {
      if (n === seq.current) setError(true);
    }
  }, [onActivity]);
  const count = tasks.filter(active).length;
  useEffect(() => {
    void refresh();
    const poll = () => {
      if (!document.hidden) void refresh();
    };
    const timer = setInterval(poll, open || count ? 3000 : 12000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [refresh, open, count]);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [open]);
  useEffect(() => {
    if (!open || !["Browser", "Outputs"].includes(tab)) return;
    let ignore = false;
    async function sync() {
      try {
        const r = await fetch(
          tab === "Browser"
            ? "/api/browser/sessions"
            : "/api/jarvis/artifacts?archived=false",
          { cache: "no-store" },
        );
        if (!r.ok) throw Error();
        const data = await r.json();
        if (!Array.isArray(data)) throw Error();
        if (ignore) return;
        setLoadError(false);
        if (tab === "Browser") setSessions(data);
        else setOutputs(data);
      } catch {
        if (!ignore) setLoadError(true);
      }
    }
    void sync();
    const id = setInterval(() => {
      if (!document.hidden) void sync();
    }, 10000);
    return () => {
      ignore = true;
      clearInterval(id);
    };
  }, [open, tab]);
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
    <div
      className={
        children
          ? "ja-console"
          : "fixed top-20 right-4 z-50 flex flex-col items-end gap-2"
      }
    >
      <button
        className={
          children
            ? "ja-strip"
            : "rounded-full border border-cd-line bg-cd-bg px-4 py-2 text-xs text-cd-text shadow-lg"
        }
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setNews("");
        }}
      >
        <span>
          {children ? "⌘   Execution console" : "Tasks"} · {count} active
        </span>
        <span aria-live="polite" className="max-w-44 truncate">
          {news}
        </span>
        {children && <span>{open ? "Close ↓" : "Open ↑"}</span>}
      </button>
      {open && (
        <aside
          aria-label="Execution console"
          className={
            children
              ? "ja-drawer"
              : "max-h-[65vh] w-96 max-w-[90vw] overflow-y-auto rounded-2xl border border-cd-line bg-cd-bg p-4 text-cd-text shadow-xl"
          }
        >
          <div className="flex flex-wrap gap-3 text-xs">
            {(children
              ? ["Agents", "Activity", "Outputs", "Browser"]
              : ["Agents", "Outputs", "Browser"]
            ).map((label) => (
              <button
                type="button"
                key={label}
                aria-pressed={tab === label}
                className={
                  tab === label ? "font-semibold underline" : "text-cd-muted"
                }
                onClick={() => {
                  setTab(label);
                  setLoadError(false);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {tab === "Activity" && children}
          {tab === "Agents" && (
            <>
              <p className="mt-3 text-xs text-cd-muted">
                Try “Research Bengaluru startups and also run job scout” or
                “Draft a study plan in the background”. Ask “Show my task
                results” in the same chat.
              </p>
              {!tasks.length && !error && (
                <p className="mt-4 text-sm">No recent background tasks.</p>
              )}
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
                <section
                  key={t.id}
                  className="mt-3 border-t border-cd-line pt-3"
                >
                  <p className="text-sm wrap-break-word">{t.title}</p>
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
            </>
          )}
          {tab === "Outputs" && (
            <div className="mt-3 grid gap-2 text-sm">
              <input
                aria-label="Search artifacts"
                placeholder="Search recent artifacts"
                className="rounded-lg border border-cd-line bg-cd-bg p-2"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {outputs
                ?.filter((o) =>
                  o.title.toLowerCase().includes(query.toLowerCase()),
                )
                .slice(0, 10)
                .map((o) => (
                  <Link
                    key={o.id}
                    onClick={() => setOpen(false)}
                    href={"/artifacts?id=" + encodeURIComponent(o.id)}
                  >
                    {o.title}
                  </Link>
                ))}
              <Link
                className="underline"
                onClick={() => setOpen(false)}
                href="/artifacts"
              >
                All artifacts →
              </Link>
            </div>
          )}
          {tab === "Browser" && (
            <div className="mt-3 grid gap-2 text-sm">
              {sessions?.slice(0, 10).map((row) => (
                <div key={row.id}>
                  {row.site} · {row.status}
                </div>
              ))}
              {sessions?.length === 0 && "No browser sessions."}
              <Link
                className="underline"
                href="/browser"
                onClick={() => setOpen(false)}
              >
                Open browser dock →
              </Link>
            </div>
          )}
          {loadError && (
            <p role="status">Unable to refresh. Retrying in 10 seconds.</p>
          )}
        </aside>
      )}
    </div>
  );
}
