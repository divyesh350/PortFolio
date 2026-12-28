"use client";
import { useState } from "react";
import { z } from "zod";

const httpsUrl = z.url().refine((value) => {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}, "HTTPS URL required");

const reply = z.object({
  status: z
    .enum(["disabled", "connected", "disconnected", "authorization_required"])
    .optional(),
  url: httpsUrl.optional(),
  revoked: z.boolean().optional(),
  items: z
    .array(z.object({ number: z.number(), title: z.string(), url: httpsUrl }))
    .optional(),
});

export function GithubReader() {
  const [result, setResult] = useState<z.infer<typeof reply>>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  async function load(
    action: "" | "/authorize" | "/pulls" | "/disconnect",
    repo?: string,
  ) {
    setFailed(null);
    setBusy(true);
    setResult(undefined);
    try {
      const [owner, name] = repo?.trim().split("/") ?? [];
      const isDisconnect = action === "/disconnect";
      const response = await fetch(
        "/api/jarvis/connections/github" + (isDisconnect ? "" : action),
        {
          method: isDisconnect ? "DELETE" : action ? "POST" : "GET",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: repo ? JSON.stringify({ owner, repo: name }) : undefined,
        },
      );
      if (!response.ok) {
        const err = (await response.json().catch(() => null)) as {
          detail?: string;
        } | null;
        throw new Error(err?.detail || `HTTP ${response.status}`);
      }
      setResult(reply.parse(await response.json()));
    } catch (error) {
      setFailed(
        error instanceof Error && error.message
          ? error.message
          : "Could not load GitHub. Check repository access and connection settings.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="rounded-xl border border-cd-line bg-cd-surface p-4 text-sm text-cd-text">
      <summary className="cursor-pointer font-medium">
        GitHub · Open pull requests
      </summary>
      <p className="my-2 text-cd-muted">
        This view only reads open pull requests through Composio. Review GitHub
        permissions before connecting.
      </p>
      <button
        type="button"
        className="underline"
        disabled={busy}
        onClick={() => void load("")}
      >
        {busy ? "Checking…" : "Check connection"}
      </button>
      <div aria-live="polite">
        {failed && <p>{failed}</p>}
        {result?.status === "disabled" && (
          <p>The server has no active Composio configuration.</p>
        )}
        {result?.status === "disconnected" && (
          <button
            type="button"
            className="mt-2 underline"
            onClick={() => void load("/authorize")}
          >
            Create GitHub connection link
          </button>
        )}
        {result?.url && (
          <a
            className="underline"
            href={result.url}
            rel="noreferrer"
            target="_blank"
          >
            Connect GitHub, then check connection again
          </a>
        )}
        {(result?.status === "connected" || result?.items) && (
          <form
            className="mt-3 flex flex-wrap gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void load(
                "/pulls",
                String(new FormData(event.currentTarget).get("repository")),
              );
            }}
          >
            <input
              aria-label="GitHub owner and repository"
              required
              pattern="[a-zA-Z0-9\-]+/[a-zA-Z0-9_.\-]+"
              className="min-w-0 rounded-sm border border-cd-line bg-cd-bg p-2"
              placeholder="owner/repository"
              name="repository"
            />
            <button className="underline" type="submit">
              List open PRs
            </button>
            <button
              className="underline"
              type="button"
              disabled={busy}
              onClick={() => void load("/disconnect")}
            >
              Disconnect
            </button>
          </form>
        )}
        {result?.items?.length === 0 && <p>No open pull requests returned.</p>}
        {result?.items?.map((pr) => (
          <a
            key={pr.number}
            className="mt-2 block wrap-anywhere underline"
            target="_blank"
            rel="noreferrer"
            href={pr.url}
          >
            #{pr.number} {pr.title}
          </a>
        ))}
      </div>
    </details>
  );
}
