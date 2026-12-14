/**
 * @file RightRail.tsx
 * @description Right rail for Neural Core Today: Region Inspector with live
 *              domain slices, one-tap Pinned Skills deck, Glass-box execution
 *              trace, and compact Inbox Triage. Collapses to a short bottom
 *              sheet below 820px.
 *
 * @responsibilities
 * - Display selected brain region role and live slice (ops, finance, rag, tools, voice).
 * - Provide one-tap pinned skill execution streaming into the shared trace.
 * - Render live glass-box trace rows with safe approval links (never auto-executing).
 * - Render real Inbox Triage items with `/api/jarvis/inbox/triage/refresh`.
 *
 * @author Divyesh
 * @created 2026-12-14
 */

"use client";

import { useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronUp, ChevronDown, Mic, Play, RefreshCw } from "lucide-react";
import type { SkillCard } from "@/components/admin/command-center/types";
import type { OrbJob } from "@/hooks/use-job-orb-stream";
import type { StateSummaryPayload } from "@/server/jarvis/state-query-service";
import { BRAIN_REGION_BY_ID, type BrainRegionId } from "./region-map";

export interface TraceRow {
  id: string;
  label: string;
  detail?: string;
  region?: BrainRegionId | null;
  status: "running" | "ok" | "error";
  isApproval?: boolean;
}

export interface InboxTriageItem {
  threadId?: string;
  sender?: string;
  subject?: string;
  reason?: string;
}

interface RightRailProps {
  selectedRegion: BrainRegionId;
  pulse?: StateSummaryPayload;
  orbJobs: OrbJob[];
  skills: SkillCard[];
  traceRows: TraceRow[];
  runningSkillSlug: string | null;
  inboxItems: InboxTriageItem[];
  onRunSkill: (slug: string, effort?: string) => void;
}

function formatRupees(value: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(value);
}

function RegionSlice({
  region,
  pulse,
  orbJobs,
}: {
  region: BrainRegionId;
  pulse?: StateSummaryPayload;
  orbJobs: OrbJob[];
}) {
  if (region === "ops") {
    const open = pulse?.tasks?.open ?? [];
    return (
      <div className="mt-2 space-y-1 border-t border-line pt-2">
        <div className="flex items-center justify-between font-mono text-3xs text-ink-soft">
          <span>OPEN TASKS ({pulse?.tasks?.openCount ?? open.length})</span>
          <Link href="/admin/workspace" className="hover:text-ink">
            Workspace →
          </Link>
        </div>
        {open.length === 0 ? (
          <p className="font-mono text-3xs text-ink-soft">All clear.</p>
        ) : (
          <ul className="space-y-1">
            {open.slice(0, 3).map((t) => (
              <li key={t.id} className="truncate text-xs text-ink">
                · {t.title}
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  if (region === "finance") {
    const m = pulse?.money;
    return (
      <div className="mt-2 space-y-1 border-t border-line pt-2">
        <div className="flex items-center justify-between font-mono text-3xs text-ink-soft">
          <span>FINANCE SLICE</span>
          <Link href="/admin/finance" className="hover:text-ink">
            Money →
          </Link>
        </div>
        {m?.loanConfigured ? (
          <p className="font-mono text-xs text-ink tabular-nums">
            Loan paid: {Math.round(m.loanPercentPaid ?? 0)}% · Spent{" "}
            {formatRupees(m.monthlyExpensesRupees)}
          </p>
        ) : (
          <p className="font-mono text-xs text-ink tabular-nums">
            Month spend: {formatRupees(m?.monthlyExpensesRupees ?? 0)}
          </p>
        )}
      </div>
    );
  }

  if (region === "rag") {
    return (
      <div className="mt-2 flex items-center justify-between border-t border-line pt-2 font-mono text-3xs">
        <span className="text-ink-soft">Second Brain &amp; Obsidian</span>
        <Link
          href="/admin/brain"
          className="rounded-sm border border-line px-2 py-0.5 text-ink hover:border-line-strong"
        >
          Open Brain →
        </Link>
      </div>
    );
  }

  if (region === "tools") {
    return (
      <div className="mt-2 space-y-1 border-t border-line pt-2">
        <div className="flex items-center justify-between font-mono text-3xs text-ink-soft">
          <span>ACTIVE JOBS ({orbJobs.length})</span>
          <Link href="/admin/skills" className="hover:text-ink">
            Skills →
          </Link>
        </div>
        {orbJobs.length === 0 ? (
          <p className="font-mono text-3xs text-ink-soft">No active jobs.</p>
        ) : (
          <ul className="space-y-1">
            {orbJobs.slice(0, 3).map((j) => (
              <li
                key={j.jobId}
                className="flex items-center justify-between font-mono text-3xs text-ink"
              >
                <span className="truncate">{j.name}</span>
                <span className="text-ink-soft uppercase">{j.status}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  if (region === "voice") {
    return (
      <div className="mt-2 flex items-center justify-between border-t border-line pt-2 font-mono text-3xs">
        <span className="text-ink-soft">Duplex Voice Stage</span>
        <Link
          href="/admin/chat?voice=1"
          className="flex items-center gap-1 rounded-sm border border-line px-2 py-0.5 text-ink hover:border-line-strong"
        >
          <Mic className="size-3" /> Live Voice →
        </Link>
      </div>
    );
  }

  if (region === "strategy") {
    return (
      <div className="mt-2 flex items-center justify-between border-t border-line pt-2 font-mono text-3xs">
        <span className="text-ink-soft">
          Active goals: {pulse?.goals?.activeCount ?? 0}
        </span>
        <Link href="/admin/goals" className="text-ink hover:underline">
          Goals →
        </Link>
      </div>
    );
  }

  return (
    <div className="mt-2 flex items-center justify-between border-t border-line pt-2 font-mono text-3xs text-ink-soft">
      <span>{BRAIN_REGION_BY_ID[region].anatomy}</span>
      <Link href="/admin/chat" className="text-ink hover:underline">
        Chat →
      </Link>
    </div>
  );
}

export function RightRail({
  selectedRegion,
  pulse,
  orbJobs,
  skills,
  traceRows,
  runningSkillSlug,
  inboxItems: initialInbox,
  onRunSkill,
}: RightRailProps) {
  const [inboxItems, setInboxItems] = useState<InboxTriageItem[]>(initialInbox);
  const [refreshingInbox, setRefreshingInbox] = useState(false);
  const [inboxError, setInboxError] = useState("");
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);

  const regionDef = BRAIN_REGION_BY_ID[selectedRegion];

  async function refreshInbox() {
    setRefreshingInbox(true);
    setInboxError("");
    try {
      const res = await fetch("/api/jarvis/inbox/triage/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!res.ok) throw new Error("Refresh failed");
      const data = (await res.json()) as { items?: InboxTriageItem[] };
      setInboxItems(data.items ?? []);
    } catch {
      setInboxError("Could not refresh inbox.");
    } finally {
      setRefreshingInbox(false);
    }
  }

  const traceContent = (
    <section className="rounded-sm border border-line bg-bg/70 p-2.5">
      <header className="mb-1.5 flex items-center justify-between">
        <h2 className="font-mono text-3xs tracking-widest text-ink-soft uppercase">
          Glass-Box Trace
        </h2>
        <span className="font-mono text-3xs text-faint tabular-nums">
          {traceRows.length} events
        </span>
      </header>
      {traceRows.length === 0 ? (
        <p className="font-mono text-3xs text-ink-soft">
          Send a prompt or run a skill to stream live reasoning.
        </p>
      ) : (
        <ul className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
          <AnimatePresence initial={false}>
            {traceRows.map((row) => (
              <motion.li
                key={row.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16, ease: "easeOut" }}
                className="border-b border-line pb-1 text-xs last:border-b-0 last:pb-0"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-ink">
                    {row.label}
                  </span>
                  <span className="shrink-0 font-mono text-3xs text-ink-soft uppercase">
                    {row.region ? `${row.region} · ` : ""}
                    {row.status}
                  </span>
                </div>
                {row.detail ? (
                  <p className="truncate font-mono text-3xs text-ink-soft">
                    {row.detail}
                  </p>
                ) : null}
                {row.isApproval ? (
                  <Link
                    href="/admin/chat"
                    className="mt-0.5 inline-block font-mono text-3xs text-ink underline"
                  >
                    Review approval in Chat →
                  </Link>
                ) : null}
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      )}
    </section>
  );

  return (
    <>
      {/* Desktop right rail (>= 821px) */}
      <motion.aside
        initial={{ opacity: 0, x: 12 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.22, ease: "easeOut" }}
        aria-label="Inspector, skills, trace, and inbox"
        className="hidden min-h-0 w-80 shrink-0 flex-col gap-3 overflow-y-auto border-l border-line bg-surface/60 p-3 min-[821px]:flex"
      >
        {/* Region Inspector */}
        <section className="rounded-sm border border-line bg-bg/70 p-2.5">
          <header className="flex items-center justify-between">
            <h2 className="font-mono text-3xs tracking-widest text-ink-soft uppercase">
              Region · {regionDef.shortLabel}
            </h2>
            <span className="font-mono text-3xs text-faint">
              {regionDef.anatomy}
            </span>
          </header>
          <p className="mt-1 text-sm font-medium text-ink">{regionDef.label}</p>
          <p className="mt-0.5 text-xs text-ink-soft">{regionDef.role}</p>
          <RegionSlice
            region={selectedRegion}
            pulse={pulse}
            orbJobs={orbJobs}
          />
        </section>

        {/* Pinned Skills (one-tap row) */}
        <section className="rounded-sm border border-line bg-bg/70 p-2.5">
          <header className="mb-2 flex items-center justify-between">
            <h2 className="font-mono text-3xs tracking-widest text-ink-soft uppercase">
              Pinned Skills
            </h2>
            <Link
              href="/admin/skills"
              className="font-mono text-3xs text-ink-soft hover:text-ink"
            >
              Configure →
            </Link>
          </header>
          {skills.length === 0 ? (
            <p className="font-mono text-3xs text-ink-soft">
              No pinned skills yet.
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {skills.map((skill) => {
                const isRunning = runningSkillSlug === skill.slug;
                return (
                  <button
                    key={skill.slug}
                    type="button"
                    disabled={isRunning}
                    onClick={() => onRunSkill(skill.slug, skill.defaultEffort)}
                    className="flex items-center gap-1.5 rounded-sm border border-line bg-surface px-2 py-1 font-mono text-3xs text-ink transition-colors hover:border-line-strong disabled:opacity-60"
                    title={`Run /${skill.slug} (${skill.defaultModel})`}
                  >
                    <Play className="size-2.5 text-ink-soft" />
                    <span className="max-w-28 truncate">{skill.name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Glass-box Trace */}
        {traceContent}

        {/* Compact Inbox Triage */}
        <section className="rounded-sm border border-line bg-bg/70 p-2.5">
          <header className="mb-2 flex items-center justify-between">
            <h2 className="font-mono text-3xs tracking-widest text-ink-soft uppercase">
              Inbox Triage
            </h2>
            <button
              type="button"
              aria-label="Refresh inbox"
              disabled={refreshingInbox}
              onClick={() => void refreshInbox()}
              className="rounded-sm border border-line p-1 text-ink-soft hover:text-ink"
            >
              <RefreshCw
                className={`size-3 ${refreshingInbox ? "animate-spin" : ""}`}
              />
            </button>
          </header>
          {inboxItems.length === 0 ? (
            <div className="flex items-center gap-2">
              <Link
                href="/admin/settings"
                className="rounded-sm border border-line px-2 py-1 font-mono text-3xs text-ink-soft hover:text-ink"
              >
                Connect Gmail
              </Link>
              <button
                type="button"
                disabled={refreshingInbox}
                onClick={() => void refreshInbox()}
                className="rounded-sm border border-line px-2 py-1 font-mono text-3xs text-ink-soft hover:text-ink"
              >
                Refresh
              </button>
            </div>
          ) : (
            <ul className="space-y-1.5">
              {inboxItems.slice(0, 4).map((item, idx) => (
                <li
                  key={item.threadId ?? idx}
                  className="border-b border-line pb-1.5 text-xs last:border-b-0 last:pb-0"
                >
                  <p className="truncate font-medium text-ink">
                    {item.sender ?? "Unknown"}
                  </p>
                  <p className="truncate text-ink-soft">
                    {item.subject ?? "(no subject)"}
                  </p>
                  <Link
                    href={`/admin/chat?prompt=${encodeURIComponent(`Draft a reply to Gmail thread ${item.threadId ?? ""} (${item.subject ?? ""}). Create a draft only; do not send.`)}`}
                    className="mt-0.5 inline-block font-mono text-3xs text-ink-soft uppercase hover:text-ink"
                  >
                    Draft Reply →
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {inboxError ? (
            <p className="mt-1.5 font-mono text-3xs text-ink-soft">
              {inboxError}
            </p>
          ) : null}
        </section>
      </motion.aside>

      {/* Mobile collapsed trace bottom sheet (< 820px) */}
      <div className="border-t border-line bg-surface/95 px-3 py-1.5 min-[821px]:hidden">
        <button
          type="button"
          aria-expanded={mobileSheetOpen}
          onClick={() => setMobileSheetOpen((v) => !v)}
          className="flex w-full items-center justify-between font-mono text-3xs tracking-widest text-ink-soft uppercase"
        >
          <span>
            Trace ({traceRows.length}) · {regionDef.shortLabel}
          </span>
          {mobileSheetOpen ? (
            <ChevronDown className="size-3.5" />
          ) : (
            <ChevronUp className="size-3.5" />
          )}
        </button>
        <AnimatePresence initial={false}>
          {mobileSheetOpen ? (
            <motion.div
              key="mobile-trace-sheet"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              className="mt-2 max-h-48 overflow-y-auto pb-1"
            >
              {traceContent}
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </>
  );
}
