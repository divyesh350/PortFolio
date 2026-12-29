"use client";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { unescapeHtml } from "@/lib/html-unescape";
import { ApprovalEditor } from "@/components/jarvis/approvals/approval-editor";
import { SpatialShell } from "@/components/jarvis/spatial/spatial-shell";
import { useIsSpatial } from "@/components/jarvis/spatial/use-is-spatial";
import { workspace } from "@/lib/workspace-client";
type Inbox = {
  account: string;
  total: number;
  unread: number;
  next?: string;
  threads: { id: string; snippet: string }[];
  attention: {
    id: string;
    sender: string;
    subject: string;
    aiSummary?: string;
    threadId: string;
  }[];
  approvals: {
    id: string;
    from: string;
    to: string;
    subject: string;
    body: string;
  }[];
  partial: boolean;
  lastSync?: string;
};
type Detail = {
  threadId: string;
  subject: string;
  body?: string;
  excerpts: string[];
  to: string;
  from?: string;
  sender?: string;
  attachments?: string[];
  canReply: boolean;
  canModify: boolean;
  version: string;
};
const btn =
  "rounded-lg border border-cd-line px-3 py-2 hover:bg-cd-line active:bg-cd-surface-2 disabled:opacity-50";
export default function Mail() {
  const isSpatial = useIsSpatial();
  const [data, set] = useState<Inbox>(),
    [tab, choose] = useState(0),
    [cursor, page] = useState(""),
    [rev, refresh] = useState(0),
    [detail, open] = useState<Detail>(),
    [draft, edit] = useState(""),
    [busy, lock] = useState(false),
    [notice, say] = useState(""),
    [filter, search] = useState(""),
    [keptApprovals, setKeptApprovals] = useState<Inbox["approvals"]>([]);
  useEffect(() => {
    const c = new AbortController();
    workspace<Inbox>(
      "mail?" + new URLSearchParams({ unread: String(tab === 1), cursor }),
      undefined,
      c.signal,
    )
      .then((d) => {
        if (!c.signal.aborted) set(d);
      })
      .catch((e) => {
        if (!c.signal.aborted) say(e.message);
      });
    return () => c.abort();
  }, [tab, cursor, rev]);
  const liveApprovals = data?.approvals ?? [];
  if (
    liveApprovals.some(
      (item) => !keptApprovals.some((kept) => kept.id === item.id),
    )
  ) {
    const next = [...keptApprovals];
    for (const item of liveApprovals) {
      if (!next.some((existing) => existing.id === item.id)) next.push(item);
    }
    setKeptApprovals(next);
  }
  function change(i: number) {
    choose(i);
    page("");
    open(undefined);
    set(undefined);
    search("");
    edit("");
  }
  async function action(fn: () => Promise<void>) {
    lock(true);
    say("");
    try {
      await fn();
    } catch (e) {
      say((e as Error).message);
    } finally {
      lock(false);
    }
  }
  async function view(id: string) {
    open(undefined);
    edit("");
    open(
      await workspace<Detail>(
        "mail/" + encodeURIComponent(id) + "?includeBody=true",
      ),
    );
  }
  async function reply(body: string) {
    if (!detail) return;
    const res = await workspace<{ draft?: string; proposalId?: string }>(
      "mail/" + encodeURIComponent(detail.threadId) + "/reply",
      { body, version: detail.version },
    );
    if (res.draft) edit(res.draft);
    if (res.proposalId) {
      change(3);
      say("Review the exact message below before approving.");
    }
  }
  const match = (value: string) =>
    value.toLowerCase().includes(filter.toLowerCase());
  const mailContent = (
    <div className="mx-auto max-w-6xl space-y-6">
      {!isSpatial ? (
        <nav className="flex justify-between text-sm text-cd-muted">
          <Link href="/today" className="inline-flex items-center gap-1.5">
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            Today
          </Link>
          <Link href="/settings">Connections</Link>
        </nav>
      ) : null}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          {!isSpatial ? (
            <h1 className="text-3xl font-semibold tracking-tight">Mail</h1>
          ) : null}
          <p className="text-sm text-cd-muted">{data?.account}</p>
        </div>
        <button
          className={btn}
          disabled={busy}
          onClick={() =>
            action(async () => {
              await workspace("gmail/sync", {});
              refresh((x) => x + 1);
              say("Checked recent unread mail.");
            })
          }
        >
          {busy ? "Working…" : "Check for action items"}
        </button>
      </header>
      {notice && (
        <p
          className="rounded-lg border border-cd-line p-3 text-sm"
          role="status"
        >
          {notice}
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {["Inbox threads", "Unread", "Flagged messages", "Pending drafts"].map(
          (label, i) => (
            <button
              className={
                "rounded-xl border p-4 text-left " +
                (tab === i
                  ? "bg-cd-btn-bg text-cd-btn-ink"
                  : "border-cd-line bg-cd-surface")
              }
              key={label}
              aria-pressed={tab === i}
              disabled={busy}
              onClick={() => {
                if (tab === i) refresh((x) => x + 1);
                change(i);
              }}
            >
              <span className="text-xs">{label}</span>
              <strong className="block text-3xl tabular-nums">
                {data
                  ? [
                      data.total,
                      data.unread,
                      data.attention.length + (data.partial ? "+" : ""),
                      data.approvals.length,
                    ][i]
                  : "—"}
              </strong>
            </button>
          ),
        )}
      </div>
      <p className="text-xs text-cd-muted">
        Inbox counts come from Gmail. Flags cover recent unread mail reviewed by
        AI and remain until dismissed. Last check{" "}
        {data?.lastSync
          ? new Date(data.lastSync).toLocaleString()
          : "unavailable"}
        .
      </p>
      {data && (
        <div className={"grid gap-5 " + (detail ? "md:grid-cols-2" : "")}>
          {detail && (
            <article className="order-first min-w-0 space-y-4 rounded-xl border border-cd-line bg-cd-surface p-5 wrap-break-word md:order-last">
              <button
                className="text-xs underline"
                disabled={busy}
                onClick={() => open(undefined)}
              >
                Close
              </button>
              <h2 className="text-xl">{detail.subject}</h2>
              <p className="text-xs text-cd-muted">
                From {detail.sender || detail.from || "Sender unavailable"}
              </p>
              {detail.attachments && detail.attachments.length > 0 ? (
                <p className="text-xs text-cd-muted">
                  Attachments: {detail.attachments.join(", ")}
                </p>
              ) : detail.attachments ? (
                <p className="text-xs text-cd-muted">No attachments</p>
              ) : (
                <p className="text-xs text-cd-muted">Attachments unavailable</p>
              )}
              <p className="text-xs text-cd-muted">
                Recent excerpts ·{" "}
                <a
                  target="_blank"
                  rel="noreferrer"
                  className="underline"
                  href={
                    "https://mail.google.com/mail/?authuser=" +
                    encodeURIComponent(data.account) +
                    "#all/" +
                    encodeURIComponent(detail.threadId)
                  }
                >
                  Full thread in Gmail
                </a>
              </p>
              {detail.body && (
                <details open>
                  <summary>Latest message · plain text preview</summary>
                  <p className="max-h-96 overflow-y-auto text-sm wrap-anywhere whitespace-pre-wrap">
                    {detail.body}
                  </p>
                </details>
              )}
              {detail.excerpts.map((s, i) => (
                <p key={i} className="border-l border-cd-line pl-3 text-sm">
                  {s}
                </p>
              ))}
              {detail.canModify ? (
                <div className="flex flex-wrap gap-2">
                  {(["read", "archive", "trash"] as const).map((operation) => (
                    <button
                      key={operation}
                      disabled={busy}
                      className={btn}
                      onClick={() =>
                        action(async () => {
                          await workspace(
                            "mail/" +
                              encodeURIComponent(detail.threadId) +
                              "/actions",
                            { action: operation, version: detail.version },
                          );
                          say("Message change queued for approval in Today.");
                        })
                      }
                    >
                      {operation === "read"
                        ? "Mark read"
                        : operation === "archive"
                          ? "Archive"
                          : "Move to trash"}
                    </button>
                  ))}
                  <Link href="/today" className="self-center underline">
                    Review in Today
                  </Link>
                </div>
              ) : (
                <Link href="/settings" className="underline">
                  Enable Gmail actions in Settings
                </Link>
              )}
              {detail.canReply && (
                <>
                  <p className="text-sm">Reply to {detail.to}</p>
                  <textarea
                    className="min-h-48 w-full rounded-lg border border-cd-line p-3"
                    maxLength={4000}
                    aria-label="Reply draft"
                    placeholder="Write a reply or generate a draft from the excerpts"
                    value={draft}
                    onChange={(e) => edit(e.target.value)}
                  />
                  <div className="flex flex-wrap gap-3">
                    <button
                      className={btn}
                      disabled={busy}
                      onClick={() => action(() => reply(""))}
                    >
                      AI draft
                    </button>
                    <button
                      className={btn}
                      disabled={busy || !draft.trim()}
                      onClick={() => action(() => reply(draft))}
                    >
                      Review reply
                    </button>
                  </div>
                </>
              )}
            </article>
          )}
          <section className="min-w-0 space-y-3">
            <input
              className={"w-full" + btn}
              placeholder="Filter this page"
              aria-label="Filter visible mail"
              value={filter}
              onChange={(e) => search(e.target.value)}
            />
            {tab < 2 &&
              data.threads
                .filter((t) => match(unescapeHtml(t.snippet || "")))
                .map((t) => (
                  <button
                    className="block w-full border-b border-cd-line py-4 text-left text-sm wrap-break-word"
                    disabled={busy}
                    key={t.id}
                    onClick={() => action(() => view(t.id))}
                  >
                    {unescapeHtml(t.snippet || "") || "Open conversation"}
                  </button>
                ))}
            {tab < 2 && data.next && (
              <button
                className={btn}
                disabled={busy}
                onClick={() => {
                  page(data.next!);
                  open(undefined);
                  set(undefined);
                }}
              >
                Next page
              </button>
            )}
            {tab === 2 &&
              data.attention
                .filter((t) => match(t.subject + t.sender))
                .map((t) => (
                  <div
                    className="space-y-2 border-b border-cd-line py-3"
                    key={t.id}
                  >
                    <button
                      className="text-left font-semibold"
                      disabled={busy}
                      onClick={() => action(() => view(t.threadId))}
                    >
                      {t.subject}
                    </button>
                    <p className="text-sm text-cd-muted">
                      {t.sender} · {t.aiSummary}
                    </p>
                    <button
                      disabled={busy}
                      className="text-xs underline"
                      onClick={() =>
                        action(async () => {
                          await workspace(
                            "gmail/items/" + t.id + "/dismiss",
                            {},
                          );
                          refresh((x) => x + 1);
                        })
                      }
                    >
                      Dismiss flag
                    </button>
                  </div>
                ))}
            {tab === 3 &&
              [
                ...data.approvals,
                ...keptApprovals.filter(
                  (kept) => !data.approvals.some((item) => item.id === kept.id),
                ),
              ]
                .filter((a) => match(a.to + a.subject))
                .map((a) => (
                  <article
                    key={a.id}
                    className="space-y-3 rounded-xl border border-cd-line p-5 wrap-break-word"
                  >
                    <p className="text-sm">
                      {a.from} to {a.to}
                    </p>
                    <h2 className="font-semibold">{a.subject}</h2>
                    <p className="whitespace-pre-wrap">{a.body}</p>
                    <ApprovalEditor
                      proposalId={a.id}
                      payload={{
                        kind: "gmail_send",
                        to: a.to,
                        subject: a.subject,
                        body: a.body,
                      }}
                      onResolved={(status) => {
                        if (status === "approved") {
                          setKeptApprovals((prev) =>
                            prev.some((item) => item.id === a.id)
                              ? prev
                              : [...prev, a],
                          );
                        }
                        refresh((x) => x + 1);
                      }}
                    />
                  </article>
                ))}
            {!(
              tab < 2
                ? data.threads
                : tab === 2
                  ? data.attention
                  : data.approvals
            ).length &&
              !(tab === 3 && keptApprovals.length) && (
                <p>Nothing in this view.</p>
              )}
          </section>
        </div>
      )}
    </div>
  );

  if (isSpatial) {
    return <SpatialShell title="Mail">{mailContent}</SpatialShell>;
  }

  return <main className="px-4 py-8 md:px-10">{mailContent}</main>;
}
