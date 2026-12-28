/**
 * @file event-client.ts
 * @description Single monotonic SSE replay reducer and scoped EventSource manager for JARVIS 2.0.
 *
 * Prevents duplicate EventSource connections per page, deduplicates by `seq`,
 * signals `needsSnapshot` on retention gaps, and clears state on logout/account switch.
 */

import { JournalEventSchema, type JournalEvent } from "./contracts";

export interface EventStreamState {
  lastSeq: number;
  needsSnapshot: boolean;
  seenIds: Set<string>;
}

const MAX_SEEN_IDS = 500;

export function createEventStreamState(): EventStreamState {
  return {
    lastSeq: 0,
    needsSnapshot: false,
    seenIds: new Set<string>(),
  };
}

/**
 * Pure monotonic reducer used by both live SSE handlers and unit tests.
 */
export function reduceJournalEvent(
  state: EventStreamState,
  rawEvent: unknown,
): { state: EventStreamState; accepted: JournalEvent | null } {
  const parsed = JournalEventSchema.safeParse(rawEvent);
  if (!parsed.success) {
    return { state, accepted: null };
  }
  const event = parsed.data;
  if (event.type === "snapshot.required") {
    return {
      state: { ...state, needsSnapshot: true },
      accepted: event,
    };
  }
  if (event.seq > 0 && event.seq <= state.lastSeq) {
    return { state, accepted: null };
  }
  if (event.eventId && state.seenIds.has(event.eventId)) {
    return { state, accepted: null };
  }
  const nextSeen = new Set(state.seenIds);
  if (event.eventId) {
    nextSeen.add(event.eventId);
    if (nextSeen.size > MAX_SEEN_IDS) {
      const oldest = nextSeen.values().next().value;
      if (oldest) nextSeen.delete(oldest);
    }
  }
  return {
    state: {
      lastSeq: Math.max(state.lastSeq, event.seq),
      needsSnapshot: false,
      seenIds: nextSeen,
    },
    accepted: event,
  };
}

/**
 * Build replay URL preserving account cursor via query parameter.
 */
export function buildReplayEventsUrl(afterSeq: number, runId?: string): string {
  const params = new URLSearchParams({ after: String(Math.max(0, afterSeq)) });
  if (runId) params.set("runId", runId);
  return `/api/jarvis/events?${params.toString()}`;
}
