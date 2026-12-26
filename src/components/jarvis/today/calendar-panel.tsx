"use client";
import { useState, useEffect } from "react";
import Link from "next/link";
import { decideProposalRequest } from "@/lib/proposal-decide";
import { workspace } from "@/lib/workspace-client";
type Entry = {
  id: string;
  summary?: string;
  etag: string;
  start: { dateTime?: string };
  end: { dateTime?: string };
  htmlLink?: string;
  recurringEventId?: string;
  attendees?: unknown[];
  organizer?: { self?: boolean };
};
type Day = {
  events: Entry[];
  account: string;
  checkedAt: string;
  partial: boolean;
};
function local(date: Date) {
  return new Date(+date - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
const button =
  "rounded-md border border-cd-line px-2 py-1 hover:bg-cd-line disabled:opacity-50";
export default function CalendarPanel() {
  const [date, setDate] = useState(""),
    [revision, refresh] = useState(0),
    [day, setDay] = useState<Day>(),
    [error, setError] = useState(""),
    [busy, lock] = useState(false);
  const [editor, edit] = useState<{
    entry?: Entry;
    start: string;
    end: string;
    title: string;
  }>();
  const [preview, review] = useState<{ proposalId: string; summary: string }>();
  useEffect(() => {
    if (!date) {
      const timer = setTimeout(
        () => setDate(local(new Date()).slice(0, 10)),
        0,
      );
      return () => clearTimeout(timer);
    }
    const controller = new AbortController();
    async function read() {
      const start = new Date(date + "T00:00"),
        end = new Date(start);
      end.setDate(start.getDate() + 1);
      try {
        const result = await workspace<Day>(
          "calendar/events?" +
            new URLSearchParams({
              start: start.toISOString(),
              end: end.toISOString(),
            }),
          undefined,
          controller.signal,
        );
        if (!controller.signal.aborted) {
          setDay(result);
          setError("");
        }
      } catch (e) {
        if (!controller.signal.aborted) setError((e as Error).message);
      }
    }
    void read();
    const t = setInterval(() => {
      if (!document.hidden) void read();
    }, 60000);
    return () => {
      clearInterval(t);
      controller.abort();
    };
  }, [date, revision]);
  function open(entry?: Entry) {
    const dt = new Date(date + "T09:00");
    edit({
      entry,
      title: entry?.summary || "",
      start: local(entry?.start.dateTime ? new Date(entry.start.dateTime) : dt),
      end: local(
        entry?.end.dateTime
          ? new Date(entry.end.dateTime)
          : new Date(+dt + 3600000),
      ),
    });
  }
  async function act(action: string) {
    lock(true);
    setError("");
    try {
      if (preview) {
        const decideRes = await decideProposalRequest(
          preview.proposalId,
          action as "approve" | "reject",
        );
        if (!decideRes.ok) throw new Error("Could not record this decision.");
        review(undefined);
        edit(undefined);
        refresh((x) => x + 1);
      } else if (editor) {
        const { entry, start, end, title } = editor;
        review(
          await workspace<{ proposalId: string; summary: string }>(
            "workspace/propose",
            {
              action,
              title,
              eventId: entry?.id,
              etag: entry?.etag,
              start: new Date(start).toISOString(),
              end: new Date(end).toISOString(),
            },
          ),
        );
      }
    } catch (e) {
      setError((e as Error).message);
      review(undefined);
    } finally {
      lock(false);
    }
  }
  return (
    <section className="space-y-3 rounded-xl border border-cd-line bg-cd-surface p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Google Calendar</h2>
        <input
          aria-label="Calendar date"
          type="date"
          value={date}
          disabled={!!editor}
          onChange={(e) => {
            if (e.target.value) {
              setDay(undefined);
              setDate(e.target.value);
            }
          }}
        />
        <button className={button} onClick={() => refresh((x) => x + 1)}>
          Refresh
        </button>
      </div>
      {error && (
        <p role="alert">
          {error}{" "}
          <Link href="/settings" className="underline">
            Settings
          </Link>
        </p>
      )}
      {day ? (
        <>
          <p className="break-all text-cd-muted">
            {day.account} · {Intl.DateTimeFormat().resolvedOptions().timeZone} ·{" "}
            {error ? "Last known" : "Synced"}{" "}
            {new Date(day.checkedAt).toLocaleTimeString()}{" "}
            {day.partial && " · Partial"}
          </p>
          {!day.events.length && <p>No events on this primary calendar.</p>}
          <ul className="max-h-52 overflow-auto">
            {day.events.map((e) => (
              <li
                key={e.id}
                className="flex items-center gap-2 border-t border-cd-line py-2"
              >
                <span className="font-mono">
                  {e.start.dateTime
                    ? local(new Date(e.start.dateTime)).slice(-5)
                    : "All day"}
                </span>
                <a
                  className="flex-1 truncate underline"
                  href={e.htmlLink}
                  target="_blank"
                  rel="noreferrer"
                >
                  {e.summary || "Busy"}
                </a>
                {!editor &&
                  e.organizer?.self &&
                  e.start.dateTime &&
                  !e.attendees?.length && (
                    <button onClick={() => open(e)}>
                      Edit{e.recurringEventId ? " occurrence" : ""}
                    </button>
                  )}
              </li>
            ))}
          </ul>
          {preview ? (
            <div className="space-y-2 wrap-break-word">
              <p>{preview.summary}</p>
              <button
                disabled={busy}
                className={button}
                onClick={() => act("approve")}
              >
                Confirm change
              </button>{" "}
              <button
                className={button}
                disabled={busy}
                onClick={() => act("reject")}
              >
                Reject
              </button>
            </div>
          ) : editor ? (
            <form
              className="grid gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void act(editor.entry ? "update" : "create");
              }}
            >
              <input
                className={button}
                required
                maxLength={180}
                placeholder="Event title"
                aria-label="Event title"
                value={editor.title}
                onChange={(e) => edit({ ...editor, title: e.target.value })}
              />
              {(["start", "end"] as const).map((k) => (
                <label key={k}>
                  {k}{" "}
                  <input
                    type="datetime-local"
                    required
                    value={editor[k]}
                    onChange={(e) => edit({ ...editor, [k]: e.target.value })}
                  />
                </label>
              ))}
              <div className="flex flex-wrap gap-2">
                <button disabled={busy} className={button}>
                  Review
                </button>
                {editor.entry && (
                  <button
                    disabled={busy}
                    type="button"
                    onClick={() => act("delete")}
                  >
                    Review deletion
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => edit(undefined)}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <button className={button} onClick={() => open()}>
              + New event
            </button>
          )}
        </>
      ) : (
        !error && "Loading your calendar…"
      )}
    </section>
  );
}
