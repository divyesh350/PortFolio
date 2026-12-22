"use client";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ProviderChecks } from "./provider-checks";
import { TestVoice } from "./test-voice";

const modes = {
  task: ["Tasks", "Add a task"],
  habit: ["Habits", "Add a habit"],
  calendar: ["Calendar", "Add a demo event with its date and time"],
  chat: ["Chat", "Ask JARVIS"],
  memory: ["Memory", "Remember a synthetic preference"],
  web: ["Web search", "Enter a synthetic search query for Firecrawl or Tavily"],
  research: [
    "Research",
    "Paste source excerpts and a question. No web access.",
  ],
  resume: ["Resume", "Paste synthetic resume text for role suggestions"],
  job: ["Jobs", "Draft a job application for review"],
  gmail: ["Gmail", "Draft an email"],
  telegram: ["Telegram", "Draft a message"],
} as const;
type Kind = keyof typeof modes;
type Tab = Kind | "today" | "profile" | "checks";
type Item = {
  id: string;
  kind: Kind;
  text: string;
  status: "open" | "done" | "failed" | "running";
  answer?: string;
  source?: string;
  ms?: number;
  model?: string;
  attempts?: number;
};
const kinds = Object.keys(modes) as Kind[];
const remote = ["job", "gmail", "telegram"];
const ai = ["chat", "research", "resume", "web"];
const endpoint = "/api/auth/test/workspace";
export function TestWorkspace({
  children,
  candidate,
}: {
  children: ReactNode;
  candidate: string;
}) {
  const [tab, select] = useState<Tab>("today");
  const [rows, setRows] = useState<Item[] | null>(null);
  const [draft, setDraft] = useState<Partial<Record<Kind, string>>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const request = useCallback(
    async (
      kind?: Kind | "dismiss" | "complete" | "reset",
      text = "",
      target = "",
    ) => {
      const current = ++seq.current;
      if (kind) setBusy(true);
      try {
        const res = await fetch(endpoint, {
          cache: "no-store",
          signal: AbortSignal.timeout(12000),
          ...(kind
            ? {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ kind, text, target }),
              }
            : {}),
        });
        if (res.status === 401) {
          window.location.replace("/login");
          return;
        }
        const data = await res.json();
        if (!res.ok)
          throw new Error(
            typeof data.detail === "string"
              ? data.detail
              : "Workspace unavailable.",
          );
        if (seq.current === current) {
          setRows(data);
          setError("");
        }
        if (kind === "reset") setDraft({});
        else if (kind && kind !== "complete" && kind !== "dismiss")
          setDraft((d) => ({ ...d, [kind]: "" }));
      } catch (e) {
        if (current === seq.current)
          setError(e instanceof Error ? e.message : "Request failed.");
      } finally {
        if (kind) setBusy(false);
      }
    },
    [],
  );
  const active = rows?.filter((r) => r.status === "running").length ?? 0;
  useEffect(() => {
    const id = setTimeout(() => void request(), 0);
    return () => clearTimeout(id);
  }, [request]);
  useEffect(() => {
    if (!active || busy) return;
    let stopped = false;
    async function poll() {
      await request();
      if (!stopped) id = setTimeout(poll, 3000);
    }
    let id = setTimeout(poll, 3000);
    return () => {
      stopped = true;
      clearTimeout(id);
    };
  }, [active, busy, request]);
  const list = rows ?? [];
  const mode =
    tab === "checks" || tab === "today" || tab === "profile" ? null : tab;
  const visible = list.filter((r) =>
    mode ? r.kind === mode : r.kind !== "memory",
  );
  const tabs: Tab[] = ["today", "checks", ...kinds, "profile"];
  return (
    <section className="space-y-5 [&_button]:rounded-xl [&_button]:border [&_button]:border-cd-line [&_button]:px-3 [&_button]:py-2 [&_button]:text-sm [&_button:disabled]:opacity-50">
      <nav aria-label="Test tools" className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button
            key={t}
            aria-pressed={tab === t}
            className={tab === t ? "bg-cyan-300 text-slate-950" : ""}
            onClick={() => select(t)}
          >
            {t === "today"
              ? "Today"
              : t === "checks"
                ? "Provider checks"
                : t === "profile"
                  ? "Candidate profile"
                  : modes[t][0]}
          </button>
        ))}
      </nav>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span>
          {active} running · {list.filter((r) => r.status === "open").length}{" "}
          open
        </span>
        <button disabled={busy} onClick={() => request()}>
          Refresh
        </button>
        <button
          disabled={busy}
          onClick={() => {
            if (
              confirm(
                "Replace demo records and drafts with samples? The candidate profile stays unchanged.",
              )
            )
              void request("reset");
          }}
        >
          Reset demo
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {tab === "checks" ? (
        <ProviderChecks />
      ) : tab === "profile" ? (
        children
      ) : (
        <>
          {mode ? (
            <div className="space-y-3 rounded-2xl border border-cd-line p-5">
              <h2 className="text-xl font-semibold">{modes[mode][0]}</h2>
              {ai.includes(mode) && (
                <p className="text-sm text-cd-muted">
                  Live AI · Sends synthetic text, saved notes and recent chat or
                  research to configured free-tier models. Up to three runs at
                  once.{" "}
                  {mode === "web" &&
                    "The first 300 characters are sent to Firecrawl or Tavily."}
                </p>
              )}
              {remote.includes(mode) && (
                <p>
                  Simulation only. Approval records a local decision. Nothing is
                  sent.
                </p>
              )}
              <textarea
                aria-label={modes[mode][0]}
                className="w-full rounded-xl border border-cd-line bg-transparent p-3"
                rows={4}
                maxLength={3000}
                disabled={busy}
                value={draft[mode] ?? ""}
                placeholder={modes[mode][1]}
                onChange={(e) => setDraft({ ...draft, [mode]: e.target.value })}
              />
              <button
                className="bg-cyan-300 text-slate-950"
                disabled={busy || !draft[mode]?.trim()}
                onClick={() => request(mode, draft[mode])}
              >
                {ai.includes(mode)
                  ? "Run in background"
                  : remote.includes(mode)
                    ? "Save demo draft"
                    : "Add"}
              </button>
              {mode === "job" && (
                <button
                  disabled={busy || !candidate}
                  onClick={() =>
                    setDraft((d) => ({
                      ...d,
                      job: ["Orion Studio · QA Engineer", candidate].join("\n"),
                    }))
                  }
                >
                  Autofill demo from candidate profile
                </button>
              )}
              {mode === "chat" && (
                <TestVoice
                  onText={(s) => setDraft((d) => ({ ...d, chat: s }))}
                  answer={
                    list.find((r) => r.kind === "chat" && r.status === "done")
                      ?.answer ?? ""
                  }
                />
              )}
            </div>
          ) : (
            <h2 className="text-xl font-semibold">Today · Demo activity</h2>
          )}
          {!visible.length && (
            <p>{!rows && !error ? "Loading…" : "No items yet."}</p>
          )}
          <div className="grid items-start gap-3 md:grid-cols-2">
            {visible.map((r) => {
              const sim = remote.includes(r.kind);
              return (
                <article
                  key={r.id}
                  className="min-w-0 space-y-3 rounded-2xl border border-cd-line p-5 wrap-anywhere"
                >
                  <div className="text-xs font-semibold tracking-wider text-cyan-400 uppercase">
                    {modes[r.kind][0]} · {sim ? "Simulated · " : ""}
                    {sim && r.status === "done" ? "approved" : r.status}
                  </div>
                  <p className="whitespace-pre-wrap">{r.text}</p>
                  {r.answer && (
                    <p className="border-t border-cd-line pt-3 whitespace-pre-wrap">
                      {r.answer}
                    </p>
                  )}
                  {r.model && (
                    <p className="text-xs text-cd-muted">
                      {r.source && r.source + " · "}
                      {r.model} · {r.ms} ms · {r.attempts} attempts
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {!ai.includes(r.kind) && r.kind !== "memory" && (
                      <button
                        disabled={busy}
                        onClick={() => request("complete", "", r.id)}
                      >
                        {r.status === "done"
                          ? "Reopen"
                          : sim
                            ? "Approve simulation"
                            : "Mark done"}
                      </button>
                    )}
                    {r.status !== "running" && (
                      <button
                        disabled={busy}
                        onClick={() => request("dismiss", "", r.id)}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
