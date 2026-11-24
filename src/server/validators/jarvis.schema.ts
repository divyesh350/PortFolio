/**
 * @file jarvis.schema.ts
 * @description Zod validation schemas for JARVIS brain operations, persona mutation,
 *              memory management, and test chat messages.
 *
 * @responsibilities
 * - Validate user instructions for prompt mutations.
 * - Validate persona versions and summaries.
 * - Validate memory categories and content strings.
 * - Validate chat messages.
 *
 * @dependencies
 * - zod: TypeScript-first schema validation
 *
 * @usedBy
 * - src/server/actions/jarvis.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { z } from "zod";

export const proposePromptMutationSchema = z.object({
  instruction: z
    .string()
    .min(3, "Instruction must be at least 3 characters.")
    .max(2000, "Instruction cannot exceed 2000 characters."),
});

export const savePersonaVersionSchema = z.object({
  systemPrompt: z
    .string()
    .min(50, "System prompt must be at least 50 characters."),
  changeSummary: z
    .string()
    .min(3, "Change summary must be at least 3 characters.")
    .max(500, "Change summary cannot exceed 500 characters."),
});

export const rollbackPersonaVersionSchema = z.object({
  version: z.number().int().positive("Version must be a positive integer."),
});

export const JARVIS_MEMORY_CATEGORIES = [
  "career",
  "finance",
  "habit",
  "venture",
  "personal",
] as const;

export type JarvisMemoryCategory = (typeof JARVIS_MEMORY_CATEGORIES)[number];

export const memoryCategorySchema = z.enum(JARVIS_MEMORY_CATEGORIES);

export const addMemorySchema = z.object({
  content: z
    .string()
    .min(3, "Memory content must be at least 3 characters.")
    .max(5000, "Memory content cannot exceed 5000 characters."),
  category: memoryCategorySchema,
});

export const updateMemorySchema = z.object({
  id: z.string().min(1, "Memory ID is required."),
  content: z
    .string()
    .min(3, "Memory content must be at least 3 characters.")
    .max(5000, "Memory content cannot exceed 5000 characters."),
  category: memoryCategorySchema,
});

export const deleteMemorySchema = z.object({
  id: z.string().min(1, "Memory ID is required."),
});

export const sendChatMessageSchema = z.object({
  message: z
    .string()
    .min(1, "Message cannot be empty.")
    .max(4000, "Message cannot exceed 4000 characters."),
});
