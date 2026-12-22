"use client";
import { useState, useEffect, useRef } from "react";

type Check = { id: string; label: string; ready: boolean };
type Result = { ok: boolean; detail: string; ms?: number; audio?: string };
const path = "/api/auth/test/workspace/checks";
export function ProviderChecks() {
  const [checks, setChecks] = useState<Check[]>([]);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [current, setCurrent] = useState("");
  const [error, setError] = useState("");
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    fetch(path, { cache: "no-store", signal: ctrl.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error();
        setChecks(await r.json());
      })
      .catch(() => {
        if (!ctrl.signal.aborted)
          setError("Could not load checks. Refresh the page.");
      });
    return () => {
      ctrl.abort();
      abort.current?.abort();
    };
  }, []);
  async function run(items: Check[]) {
    const ctrl = new AbortController();
    abort.current = ctrl;
    for (const item of items) {
      if (ctrl.signal.aborted) break;
      setCurrent(item.id);
      let result: Result;
      try {
        const res = await fetch(path + "/" + item.id, {
          method: "POST",
          cache: "no-store",
          signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(52000)]),
        });
        if (res.status === 401) {
          window.location.replace("/login");
          return;
        }
        const body = await res.json();
        result = res.ok
          ? body
          : {
              ok: false,
              detail:
                typeof body.detail === "string" ? body.detail : "Check failed",
            };
      } catch {
        result = {
          ok: false,
          detail: ctrl.signal.aborted
            ? "Stopped"
            : "No response. Check the service before retrying.",
        };
      }
      setResults((old) => ({ ...old, [item.id]: result }));
    }
    setCurrent("");
  }
  const ready = checks.filter((c) => c.ready);
  return (
    <section className="space-y-4">
      <h2 className="text-xl font-semibold">Live provider checks</h2>
      <p>
        Uses server credentials and real quota. Run only with test credits or an
        approved budget. Speech checks generate a sample. Whisper also uses one
        speech provider. No Google, outbound messages or job submissions.
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <button
          className="bg-cyan-300 text-slate-950"
          disabled={!!current || !ready.length}
          onClick={() => {
            setResults({});
            void run(ready);
          }}
        >
          Run configured checks ({ready.length})
        </button>
        {current && (
          <button onClick={() => abort.current?.abort()}>
            Stop remaining checks
          </button>
        )}
        <span role="status">
          {Object.values(results).filter((r) => r.ok).length} passed ·{" "}
          {Object.values(results).filter((r) => !r.ok).length} failed ·{" "}
          {checks.length - ready.length} unavailable
        </span>
      </div>
      {checks.map((c) => {
        const result = results[c.id];
        return (
          <article
            key={c.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cd-line p-4"
          >
            <div>
              <h3 className="font-medium">{c.label}</h3>
              <p className="text-sm text-cd-muted">
                {!c.ready ? (
                  "Missing server configuration"
                ) : current === c.id ? (
                  "Running…"
                ) : result ? (
                  <>
                    {result.ok ? "Passed" : "Failed"} · {result.detail}
                    {result.ms !== undefined && " · " + result.ms + " ms"}
                  </>
                ) : (
                  "Ready"
                )}
              </p>
              {result?.audio && (
                <audio
                  aria-label={c.label}
                  controls
                  preload="none"
                  className="max-w-full"
                  src={"data:audio/mpeg;base64," + result.audio}
                />
              )}
            </div>
            <button disabled={!!current || !c.ready} onClick={() => run([c])}>
              Run check
            </button>
          </article>
        );
      })}
    </section>
  );
}
