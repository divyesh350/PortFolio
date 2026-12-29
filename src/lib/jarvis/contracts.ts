/**
 * @file contracts.ts
 * @description Zod v4 runtime-validated DTOs for JARVIS 2.0 Tasks, Agents, Memory Stats, and SSE events.
 *
 * @dependencies
 * - zod
 */

import { z } from "zod";

export const RunStateSchema = z.enum([
  "queued",
  "running",
  "paused",
  "waiting_retry",
  "waiting_approval",
  "waiting_input",
  "reconcile_required",
  "succeeded",
  "partial",
  "failed",
  "cancelled",
]);

export type RunState = z.infer<typeof RunStateSchema>;

export const TaskSummarySchema = z.object({
  id: z.string(),
  parentRunId: z.string().nullable().optional(),
  conversationId: z.string().nullable().optional(),
  agentId: z.string().default("general"),
  kind: z.string(),
  title: z.string(),
  state: RunStateSchema,
  phase: z.string().nullable().optional(),
  attempt: z.number().int().nonnegative().default(0),
  maxAttempts: z.number().int().positive().default(3),
  goalVersion: z.number().int().nonnegative().optional(),
  planRevision: z.number().int().nonnegative().optional(),
  checkpointVersion: z.number().int().nonnegative().optional(),
  completedSteps: z.array(z.string()).optional(),
  remainingSteps: z.array(z.string()).optional(),
  evidenceCount: z.number().int().nonnegative().optional(),
  partialAvailable: z.boolean().optional(),
  nextRetryAt: z.string().nullable().optional(),
  resultText: z.string().nullable().optional(),
  resultRef: z.string().nullable().optional(),
  errorCode: z.string().nullable().optional(),
  errorSummary: z.string().nullable().optional(),
  heartbeatAt: z.string().nullable().optional(),
  startedAt: z.string().nullable().optional(),
  finishedAt: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type TaskSummary = z.infer<typeof TaskSummarySchema>;

export const TaskListResponseSchema = z.object({
  items: z.array(TaskSummarySchema),
  total: z.number().int().nonnegative(),
  runtime: z.string().default("v1"),
});

export const AgentConfigItemSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  purpose: z.string(),
  instructions: z.string().default(""),
  isEnabled: z.boolean().default(true),
  isBuiltin: z.boolean().default(false),
  version: z.number().int().positive().default(1),
});

export type AgentConfigItem = z.infer<typeof AgentConfigItemSchema>;

export const AgentListResponseSchema = z.object({
  items: z.array(AgentConfigItemSchema),
  total: z.number().int().nonnegative(),
  runtime: z.string().default("v1"),
});

export const MemoryStatsSchema = z.object({
  scope: z.object({
    tenantId: z.string(),
    ownerId: z.string(),
  }),
  asOf: z.string(),
  activeFacts: z.number().int().nonnegative(),
  indexedFacts: z.number().int().nonnegative(),
  pendingFacts: z.number().int().nonnegative(),
  failedFacts: z.number().int().nonnegative(),
  knowledgeNodes: z.number().int().nonnegative(),
  vaultNotes: z.number().int().nonnegative(),
  vaultChunks: z.number().int().nonnegative(),
  visibleSkills: z.object({
    user: z.number().int().nonnegative(),
    builtin: z.number().int().nonnegative(),
  }),
});

export type MemoryStats = z.infer<typeof MemoryStatsSchema>;

export const McpConnectionItemSchema = z.object({
  id: z.string(),
  slug: z.string(),
  displayName: z.string(),
  transport: z.enum(["streamable_http", "composio"]),
  endpointUrl: z.string(),
  protocolRevision: z.string().default("2025-11-25"),
  status: z.enum(["connected", "auth_required", "degraded", "revoked"]),
  activeGeneration: z.number().int().nonnegative().default(0),
  discoveredToolCount: z.number().int().nonnegative().default(0),
  lastErrorCode: z.string().nullable().optional(),
  lastRefreshedAt: z.string().nullable().optional(),
});

export type McpConnectionItem = z.infer<typeof McpConnectionItemSchema>;

export const McpConnectionListResponseSchema = z.object({
  enabled: z.boolean(),
  items: z.array(McpConnectionItemSchema),
});

export const JournalEventSchema = z.object({
  eventId: z.string().optional(),
  seq: z.number().int().nonnegative().default(0),
  type: z.string(),
  runId: z.string().nullable().optional(),
  taskId: z.string().nullable().optional(),
  conversationId: z.string().nullable().optional(),
  occurredAt: z.string().optional(),
  data: z.record(z.string(), z.unknown()).default({}),
});

export type JournalEvent = z.infer<typeof JournalEventSchema>;
