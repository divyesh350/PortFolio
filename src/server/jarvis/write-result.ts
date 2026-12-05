/**
 * @file write-result.ts
 * @description Canonical idempotent mutation contract (`WriteResult<T>`) for JARVIS
 *              tool calls & patch tools. Eliminates duplicate creates, false-positive
 *              error retries when desired state already matches, and silent noops.
 *
 * @responsibilities
 * - Define strongly typed discriminated `WriteResult<T>` (`changed`, `noop`, `conflict`, `proposal`).
 * - Provide concise constructor helpers & natural-language formatter for LLM tool receipts.
 *
 * @dependencies
 * - none
 *
 * @usedBy
 * - src/server/jarvis/tool-orchestrator.ts
 * - src/server/jarvis/life-os/ops-patch-tools.ts
 * - tests/jarvis-v10-state-parity.test.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

export type WriteResult<T = Record<string, unknown>> =
  | {
      status: "changed";
      entity: string;
      id: string;
      data: T;
      before?: Partial<T>;
      message: string;
    }
  | {
      status: "noop";
      entity: string;
      id: string;
      reason: "already_matches";
      data: T;
      message: string;
    }
  | {
      status: "conflict";
      entity: string;
      candidates?: Array<{ id: string; title: string }>;
      message: string;
    }
  | {
      status: "proposal";
      entity: string;
      proposalId: string;
      summary: string;
      message: string;
    };

export function makeChangedWriteResult<T>(input: {
  entity: string;
  id: string;
  data: T;
  before?: Partial<T>;
  message: string;
}): WriteResult<T> {
  return {
    status: "changed",
    entity: input.entity,
    id: input.id,
    data: input.data,
    ...(input.before !== undefined ? { before: input.before } : {}),
    message: input.message,
  };
}

export function makeNoopWriteResult<T>(input: {
  entity: string;
  id: string;
  data: T;
  message?: string;
}): WriteResult<T> {
  return {
    status: "noop",
    entity: input.entity,
    id: input.id,
    reason: "already_matches",
    data: input.data,
    message:
      input.message ??
      `No change needed; ${input.entity} already matches requested state.`,
  };
}

export function makeConflictWriteResult<T = Record<string, unknown>>(input: {
  entity: string;
  candidates?: Array<{ id: string; title: string }>;
  message: string;
}): WriteResult<T> {
  return {
    status: "conflict",
    entity: input.entity,
    ...(input.candidates ? { candidates: input.candidates } : {}),
    message: input.message,
  };
}

export function makeProposalWriteResult<T = Record<string, unknown>>(input: {
  entity: string;
  proposalId: string;
  summary: string;
  message: string;
}): WriteResult<T> {
  return {
    status: "proposal",
    entity: input.entity,
    proposalId: input.proposalId,
    summary: input.summary,
    message: input.message,
  };
}

export function isWriteResultNoopOrChanged(
  value: unknown,
): value is Extract<WriteResult, { status: "changed" | "noop" }> {
  return (
    value !== null &&
    typeof value === "object" &&
    "status" in value &&
    ((value as { status?: string }).status === "changed" ||
      (value as { status?: string }).status === "noop")
  );
}
