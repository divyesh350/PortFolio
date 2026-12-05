/**
 * @file turn-state-service.ts
 * @description Cross-channel `TurnState` persisted in Redis (`jarvis:turn-state:<channel>`)
 *              with a 30-minute TTL and in-memory test fallback. Tracks last route, last agent,
 *              last pending question, proposal IDs, and topic consistently across Web, Telegram,
 *              and Voice turns.
 *
 * @responsibilities
 * - Load and save `TurnState` per channel (`web`, `telegram`, `voice`).
 * - Allow clearing stale turn state after resolution or reset.
 *
 * @dependencies
 * - src/server/jarvis/circuit-breaker: getUpstashRedisClient
 * - src/server/jarvis/graph/state: JarvisChannel, TurnRouteClass
 *
 * @usedBy
 * - src/server/jarvis/chat-service.ts
 * - tests/jarvis-v10-state-parity.test.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { getUpstashRedisClient } from "./circuit-breaker";
import type { JarvisChannel, TurnRouteClass } from "./graph/state";

export const TURN_STATE_TTL_SECONDS = 30 * 60;

export interface TurnState {
  channel: JarvisChannel;
  lastRouteClass?: TurnRouteClass;
  lastAgent?: string;
  lastPendingQuestion?: string | null;
  lastProposalIds?: string[];
  lastTopic?: string | null;
  updatedAt: string;
}

const localTurnStateMap = new Map<
  string,
  { value: TurnState; expiresAt: number }
>();

export function getTurnStateRedisKey(channel: JarvisChannel): string {
  return `jarvis:turn-state:${channel}`;
}

export async function loadTurnState(
  channel: JarvisChannel,
): Promise<TurnState | null> {
  const key = getTurnStateRedisKey(channel);
  const local = localTurnStateMap.get(key);
  if (local && Date.now() < local.expiresAt) {
    return local.value;
  }

  const redis = await getUpstashRedisClient().catch(() => null);
  if (redis) {
    try {
      const raw = await redis.get<unknown>(key);
      if (raw) {
        const parsed =
          typeof raw === "string"
            ? (JSON.parse(raw) as TurnState)
            : (raw as TurnState);
        if (parsed && typeof parsed === "object") {
          localTurnStateMap.set(key, {
            value: parsed,
            expiresAt: Date.now() + TURN_STATE_TTL_SECONDS * 1000,
          });
          return parsed;
        }
      }
    } catch {
      // Non-fatal fallback
    }
  }
  return null;
}

export async function saveTurnState(
  channel: JarvisChannel,
  state: Omit<TurnState, "channel" | "updatedAt">,
): Promise<TurnState> {
  const next: TurnState = {
    channel,
    lastRouteClass: state.lastRouteClass,
    lastAgent: state.lastAgent,
    lastPendingQuestion: state.lastPendingQuestion ?? null,
    lastProposalIds: state.lastProposalIds ?? [],
    lastTopic: state.lastTopic ?? null,
    updatedAt: new Date().toISOString(),
  };

  const key = getTurnStateRedisKey(channel);
  localTurnStateMap.set(key, {
    value: next,
    expiresAt: Date.now() + TURN_STATE_TTL_SECONDS * 1000,
  });

  const redis = await getUpstashRedisClient().catch(() => null);
  if (redis) {
    try {
      await redis.set(key, JSON.stringify(next), {
        ex: TURN_STATE_TTL_SECONDS,
      });
    } catch {
      // Non-fatal
    }
  }

  return next;
}

export async function clearTurnState(channel?: JarvisChannel): Promise<void> {
  const channels: JarvisChannel[] = channel
    ? [channel]
    : ["web", "telegram", "voice"];
  for (const ch of channels) {
    localTurnStateMap.delete(getTurnStateRedisKey(ch));
  }
  const redis = await getUpstashRedisClient().catch(() => null);
  if (redis) {
    try {
      await redis.del(...channels.map((ch) => getTurnStateRedisKey(ch)));
    } catch {
      // Non-fatal
    }
  }
}

export function clearLocalTurnStateForTests(): void {
  localTurnStateMap.clear();
}
