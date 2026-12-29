import { z } from "zod";

/** Data is separate from a model-authored block descriptor. Only resolve data
 * from the current authenticated message or its linked saved artifact. */
const label = z.string().min(1).max(160);
const text = z.string().max(500);
const number = z.number().finite();
const item = z.object({
  label,
  detail: text.optional(),
  status: label.optional(),
});
const point = z.object({ label, value: number });
export const AdaptiveDataSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("task_list"), items: z.array(item).max(100) }),
  z
    .object({
      type: z.literal("table"),
      columns: z.array(label).min(1).max(12),
      rows: z
        .array(z.array(z.union([text, number, z.null()])).max(12))
        .max(200),
    })
    .refine(
      (data) => data.rows.every((row) => row.length === data.columns.length),
      "Table row width must match columns",
    ),
  z.object({
    type: z.literal("metric_summary"),
    items: z
      .array(
        z.object({
          label,
          value: z.union([text, number]),
          unit: z.string().max(32).optional(),
        }),
      )
      .max(24),
  }),
  z.object({
    type: z.literal("timeline"),
    items: z.array(item.extend({ time: label })).max(100),
  }),
  z.object({ type: z.literal("chart"), points: z.array(point).max(100) }),
  z.object({
    type: z.literal("map"),
    points: z
      .array(
        z.object({
          label,
          lat: number.min(-90).max(90),
          lng: number.min(-180).max(180),
        }),
      )
      .max(100),
  }),
  z
    .object({
      type: z.literal("architecture_diagram"),
      nodes: z.array(z.object({ id: label, label })).max(40),
      edges: z
        .array(z.object({ from: label, to: label, label: text.optional() }))
        .max(100),
    })
    .refine(
      (data) =>
        new Set(data.nodes.map((n) => n.id)).size === data.nodes.length &&
        data.edges.every(
          (edge) =>
            data.nodes.some((node) => node.id === edge.from) &&
            data.nodes.some((node) => node.id === edge.to),
        ),
      "Diagram edges must reference known nodes",
    ),
  z.object({
    type: z.literal("checklist"),
    items: z
      .array(z.object({ label, checked: z.boolean(), detail: text.optional() }))
      .max(100),
  }),
]);
export type AdaptiveData = z.infer<typeof AdaptiveDataSchema>;

export function parseAdaptiveData(
  raw: unknown,
  type: string,
): AdaptiveData | null {
  const parsed = AdaptiveDataSchema.safeParse(raw);
  return parsed.success && parsed.data.type === type ? parsed.data : null;
}

/** Prevent model-provided IDs from accessing unrelated artifacts. */
export function linkedArtifactId(
  ref: string,
  artifactId?: string | null,
): string | null {
  if (!artifactId || !/^[a-zA-Z0-9_-]{1,110}$/.test(artifactId)) return null;
  return ref === `artifact:${artifactId}` ? artifactId : null;
}

export function parseArtifactData(
  content: unknown,
  type: string,
): AdaptiveData | null {
  if (typeof content !== "string" || content.length > 100_000) return null;
  try {
    return parseAdaptiveData(JSON.parse(content), type);
  } catch {
    return null;
  }
}
