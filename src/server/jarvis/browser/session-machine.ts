/**
 * @file session-machine.ts
 * @description Allowed browser-session status moves. A session ends submitted,
 *              failed, cancelled, or expired — never a bare Completed.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import {
  isTerminalBrowserStatus,
  type BrowserSessionStatus,
} from "./constants";

const TRANSITIONS: Record<
  BrowserSessionStatus,
  readonly BrowserSessionStatus[]
> = {
  queued: ["connecting", "failed", "cancelled", "expired"],
  connecting: [
    "logging_in",
    "filling",
    "needs_human",
    "failed",
    "cancelled",
    "expired",
  ],
  logging_in: ["needs_human", "filling", "failed", "cancelled", "expired"],
  needs_human: [
    "filling",
    "logging_in",
    "review",
    "failed",
    "cancelled",
    "expired",
  ],
  filling: ["needs_human", "review", "failed", "cancelled", "expired"],
  review: ["submitting", "needs_human", "failed", "cancelled", "expired"],
  submitting: ["submitted", "failed", "needs_human", "cancelled", "expired"],
  submitted: [],
  failed: [],
  cancelled: [],
  expired: [],
};

export function canTransitionBrowserStatus(from: string, to: string): boolean {
  if (from === to) return true;
  const next = TRANSITIONS[from as BrowserSessionStatus];
  if (!next) return false;
  return next.includes(to as BrowserSessionStatus);
}

export function isBrowserSessionExpired(
  startedAt: Date,
  sessionMinutes: number,
  now = new Date(),
): boolean {
  const minutes = Number.isFinite(sessionMinutes) ? sessionMinutes : 10;
  const deadline = startedAt.getTime() + minutes * 60_000;
  return now.getTime() >= deadline;
}

export function sessionMustClose(status: string): boolean {
  return isTerminalBrowserStatus(status);
}
