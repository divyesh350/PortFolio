"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { workspace } from "@/lib/workspace-client";

export function ResultDialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={close}
      className="m-auto max-h-[90dvh] w-[min(42rem,94vw)] rounded-2xl border border-cd-line bg-cd-surface p-0 text-cd-text backdrop:bg-black/70"
    >
      <header className="sticky top-0 flex items-center justify-between gap-3 border-b border-cd-line bg-cd-surface p-4">
        <h2 className="truncate font-semibold">{title}</h2>
        <button onClick={close} className="min-h-10 px-3">
          Close
        </button>
      </header>
      <div className="space-y-4 p-5 text-sm/relaxed [&_button]:min-h-10 [&_button]:rounded-lg [&_button]:border [&_button]:border-cd-line [&_button]:px-3 [&_button:disabled]:opacity-50">
        {children}
      </div>
    </dialog>
  );
}

type Detail = {
  subject: string;
  body?: string;
  version: string;
  excerpts: string[];
  canReply: boolean;
  to: string;
};
export function MailPreview({
  thread,
  close,
}: {
  thread: string;
  close: () => void;
}) {
  const [detail, setDetail] = useState<Detail>();
  const [notice, setNotice] = useState("Loading conversation…");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState(false);
  const path = "mail/" + encodeURIComponent(thread);
  useEffect(() => {
    const c = new AbortController();
    workspace<Detail>(path + "?includeBody=true", undefined, c.signal)
      .then((result) => {
        setDetail(result);
        setNotice("");
      })
      .catch(() => {
        if (!c.signal.aborted) setNotice("Could not load this conversation.");
      });
    return () => c.abort();
  }, [path]);
  async function reply(body: string) {
    if (!detail) return;
    setBusy(true);
    setNotice("");
    try {
      const result = await workspace<{ proposalId?: string; draft?: string }>(
        path + "/reply",
        { version: detail.version, body },
      );
      if (result.draft) setDraft(result.draft);
      else if (result.proposalId) {
        setQueued(true);
        setNotice("Reply queued for approval. Nothing has been sent.");
      } else throw new Error();
    } catch {
      setNotice(
        "Could not confirm the request. Review the thread and approvals in Mail.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <ResultDialog title={detail?.subject || "Mail"} close={close}>
      <p role="status">{notice}</p>
      {detail && (
        <>
          <p className="text-xs text-cd-muted">
            {detail.body
              ? "Latest message · plain text preview"
              : "Latest excerpt"}
          </p>
          <p className="max-h-[40dvh] overflow-auto wrap-anywhere whitespace-pre-wrap">
            {detail.body || detail.excerpts.at(-1)}
          </p>
          {detail.canReply && !queued && (
            <>
              <label className="block wrap-anywhere">
                Reply to {detail.to}
                <textarea
                  maxLength={4000}
                  disabled={busy}
                  className="mt-2 min-h-28 w-full rounded-lg border border-cd-line p-3"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  disabled={busy || !!draft.trim()}
                  onClick={() => void reply("")}
                >
                  AI draft
                </button>
                <button
                  disabled={busy || !draft.trim()}
                  onClick={() => void reply(draft)}
                >
                  Queue for approval
                </button>
              </div>
            </>
          )}
        </>
      )}
      <a href="/mail" className="underline">
        Open Mail
      </a>
    </ResultDialog>
  );
}
