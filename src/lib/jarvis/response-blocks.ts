/**
 * @file response-blocks.ts
 * @description AF-20 Typed Adaptive Response Rendering schemas.
 *              Defines a strict, allowlisted Zod v4 contract for visual blocks
 *              emitted alongside JARVIS prose replies. Rejects unsafe URLs,
 *              oversized payloads, and unknown component types with a safe fallback.
 */

import { z } from "zod";

export const SafeUrlSchema = z
  .string()
  .max(2048)
  .trim()
  .refine((val) => {
    const trimmed = val.trim();
    if (!trimmed || /[\\\u0000-\u0020\u007f]/.test(trimmed)) return false;
    if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
    try {
      const parsed = new URL(trimmed);
      return (
        (parsed.protocol === "https:" || parsed.protocol === "http:") &&
        Boolean(parsed.hostname) &&
        !parsed.username &&
        !parsed.password
      );
    } catch {
      return false;
    }
  }, "Unsafe URL protocol");

export const AdaptiveBlockSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("prose"),
    text: z.string().max(12_000),
  }),
  z.object({
    type: z.literal("task_list"),
    title: z.string().max(120),
    dataRef: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal("table"),
    title: z.string().max(120),
    dataRef: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal("metric_summary"),
    title: z.string().max(120),
    dataRef: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal("timeline"),
    title: z.string().max(120),
    dataRef: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal("chart"),
    title: z.string().max(120),
    kind: z.enum(["bar", "line"]),
    unit: z.string().max(32),
    dataRef: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal("map"),
    title: z.string().max(120),
    attribution: z.string().max(200),
    dataRef: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal("architecture_diagram"),
    title: z.string().max(120),
    mode: z.enum(["current", "proposed"]),
    dataRef: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal("checklist"),
    title: z.string().max(120),
    dataRef: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal("report_artifact"),
    title: z.string().max(120),
    artifactId: z.string().min(1).max(128),
  }),
  z.object({
    type: z.literal("source_list"),
    title: z.string().max(120),
    items: z
      .array(
        z.object({
          label: z.string().min(1).max(200),
          url: SafeUrlSchema,
        }),
      )
      .max(50),
  }),
  z.object({
    type: z.literal("approval_card"),
    proposalId: z.string().min(1).max(128),
  }),
]);

export type AdaptiveBlock = z.infer<typeof AdaptiveBlockSchema>;

export interface UnknownAdaptiveBlock {
  type: "unknown_fallback";
  originalType: string;
  label: string;
}

export type SafeAdaptiveBlock = AdaptiveBlock | UnknownAdaptiveBlock;

/**
 * Parses an untrusted array of response blocks into allowlisted contracts.
 * Invalid or unsupported entries gracefully degrade to `unknown_fallback`
 * instead of crashing the transcript or executing arbitrary markup.
 */
export function parseAdaptiveBlocks(raw: unknown): SafeAdaptiveBlock[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 24).map((entry) => {
    const parsed = AdaptiveBlockSchema.safeParse(entry);
    if (parsed.success) return parsed.data;
    const rawType =
      entry && typeof entry === "object" && "type" in entry
        ? String((entry as { type?: unknown }).type ?? "unknown")
        : "unknown";
    const rawTitle =
      entry && typeof entry === "object" && "title" in entry
        ? String((entry as { title?: unknown }).title ?? "")
        : "";
    return {
      type: "unknown_fallback",
      originalType: rawType.slice(0, 64),
      label: rawTitle.slice(0, 120) || "Unsupported response block",
    };
  });
}
