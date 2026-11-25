/**
 * @file proposal-queue.tsx
 * @description Pending approval queue displayed directly under the chat in JARVIS Center.
 *              Lists proposed money transactions, goal updates, tasks, reminders, and habit check-ins
 *              with explicit Approve and Skip buttons.
 *
 * @responsibilities
 * - Display active pending proposals as plain sentences with source labels.
 * - Execute approveProposalAction / rejectProposalAction with accessible button names and live status.
 * - Notify parent CommandCenter to synchronize tasks, habits, finance, and profile widgets.
 *
 * @dependencies
 * - src/components/ui/card.tsx
 * - src/components/ui/badge.tsx
 * - src/components/ui/button.tsx
 * - src/server/actions/jarvis-phase2.actions.ts
 *
 * @usedBy
 * - src/components/admin/jarvis/command-center.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

"use client";

import { useState, useTransition } from "react";
import { Check, Clock, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  approveProposalAction,
  rejectProposalAction,
} from "@/server/actions/jarvis-phase2.actions";
import type { FinanceSummaryData } from "@/server/jarvis/finance-repository";
import type { HabitItemStatus } from "@/server/jarvis/habit-repository";
import type {
  LifeGoalRecord,
  ScheduleWindowRecord,
} from "@/server/jarvis/profile-repository";
import type { JarvisProposalRecord } from "@/server/jarvis/proposal-repository";
import type { TaskRecord } from "@/server/jarvis/task-repository";

interface ProposalQueueProps {
  proposals: JarvisProposalRecord[];
  onProposalsUpdated: (proposals: JarvisProposalRecord[]) => void;
  onTasksUpdated?: (tasks: TaskRecord[]) => void;
  onHabitsUpdated?: (habits: HabitItemStatus[]) => void;
  onFinanceUpdated?: (finance: FinanceSummaryData) => void;
  onProfileUpdated?: (
    goals: LifeGoalRecord[],
    scheduleWindows: ScheduleWindowRecord[],
  ) => void;
}

function formatExpiryHint(expiresAt: Date | string): string {
  const msLeft = new Date(expiresAt).getTime() - Date.now();
  if (msLeft <= 0) return "Expiring";
  const hours = Math.ceil(msLeft / (60 * 60 * 1000));
  return hours >= 24 ? "24h window" : `${hours}h left`;
}

export function ProposalQueue({
  proposals,
  onProposalsUpdated,
  onTasksUpdated,
  onHabitsUpdated,
  onFinanceUpdated,
  onProfileUpdated,
}: ProposalQueueProps) {
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const handleApprove = (proposal: JarvisProposalRecord) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setResolvingId(proposal.id);

    startTransition(async () => {
      const res = await approveProposalAction(proposal.id);
      setResolvingId(null);

      const mutated = res.mutatedDomains;
      if (res.proposals) {
        onProposalsUpdated(res.proposals);
      }
      if (res.tasksSummary && (!mutated || mutated.includes("tasks"))) {
        onTasksUpdated?.(res.tasksSummary.tasks);
      }
      if (res.habits && (!mutated || mutated.includes("habits"))) {
        onHabitsUpdated?.(res.habits);
      }
      if (res.finance && (!mutated || mutated.includes("finance"))) {
        onFinanceUpdated?.(res.finance);
      }
      if (
        res.goals &&
        res.scheduleWindows &&
        (!mutated || mutated.includes("goals"))
      ) {
        onProfileUpdated?.(res.goals, res.scheduleWindows);
      }

      if (res.success) {
        setStatusMessage(res.message || `Approved: ${proposal.summary}`);
      } else {
        setErrorMessage(
          res.error || res.message || "Could not approve proposal.",
        );
      }
    });
  };

  const handleSkip = (proposal: JarvisProposalRecord) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setResolvingId(proposal.id);

    startTransition(async () => {
      const res = await rejectProposalAction(proposal.id);
      setResolvingId(null);

      if (res.proposals) {
        onProposalsUpdated(res.proposals);
      }

      if (res.success) {
        setStatusMessage(res.message || `Skipped: ${proposal.summary}`);
      } else {
        setErrorMessage(res.error || res.message || "Could not skip proposal.");
      }
    });
  };

  return (
    <Card
      className="rounded-xl border-line bg-surface/80 p-4 space-y-3"
      aria-labelledby="proposal-queue-heading"
    >
      <div className="flex items-center justify-between border-b border-line pb-2.5">
        <div className="flex items-center gap-2">
          <h3
            id="proposal-queue-heading"
            className="font-display text-base font-bold uppercase tracking-wider text-ink"
          >
            Approval Queue
          </h3>
          <Badge className="border-gold/40 bg-gold/10 text-gold font-mono text-[11px]">
            {proposals.length} pending
          </Badge>
        </div>
        <span className="text-[11px] font-mono text-mute">
          Writes wait for approval
        </span>
      </div>

      <div aria-live="polite" className="space-y-2">
        {statusMessage && (
          <p
            role="status"
            className="rounded border border-arc/40 bg-arc/10 px-3 py-2 text-xs font-mono text-arc"
          >
            {statusMessage}
          </p>
        )}
      </div>

      {errorMessage && (
        <p
          role="alert"
          className="rounded border border-red/40 bg-red/10 px-3 py-2 text-xs font-mono text-red"
        >
          {errorMessage}
        </p>
      )}

      {proposals.length === 0 ? (
        <p className="text-xs font-mono text-mute py-2">
          No pending proposals. Loan payments, expenses, goal changes, and cron
          suggestions will appear here for approval.
        </p>
      ) : (
        <ul className="space-y-2" data-testid="proposal-queue-list">
          {proposals.map((proposal) => {
            const isBusy = isPending && resolvingId === proposal.id;
            return (
              <li
                key={proposal.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-md border border-line bg-surface/60 px-3.5 py-2.5"
              >
                <div className="space-y-1 min-w-0">
                  <p className="text-xs font-medium text-ink">
                    {proposal.summary}
                  </p>
                  <div className="flex items-center gap-2 text-[10px] font-mono text-mute">
                    <span className="uppercase text-gold">
                      {proposal.source}
                    </span>
                    <span>•</span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="size-3" aria-hidden="true" />
                      {formatExpiryHint(proposal.expiresAt)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <Button
                    type="button"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => handleApprove(proposal)}
                    aria-label={`Approve: ${proposal.summary}`}
                    className="bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90 h-8 px-3 gap-1"
                  >
                    <Check className="size-3.5" aria-hidden="true" />
                    {isBusy ? "Saving..." : "Approve"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={isBusy}
                    onClick={() => handleSkip(proposal)}
                    aria-label={`Skip: ${proposal.summary}`}
                    className="border border-line text-mute hover:text-red hover:border-red/40 font-mono text-xs h-8 px-3 gap-1"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                    Skip
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
