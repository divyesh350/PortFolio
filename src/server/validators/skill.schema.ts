import { z } from "zod";

export const marqueeTokenSchema = z.object({
  label: z.string().trim().min(1).max(60),
  outlined: z.boolean(),
});

export const skillGroupCreateSchema = z.object({
  title: z.string().trim().min(2).max(120),
  items: z.array(z.string().trim().min(1).max(80)).min(1).max(30),
  isPublished: z.boolean().default(true),
  sortOrder: z.number().int().min(0).optional(),
});

export const skillGroupUpdateSchema = skillGroupCreateSchema.partial();

export const skillMarqueeCreateSchema = z.object({
  direction: z.enum(["left", "right"]),
  shiftPercent: z.number().int().min(1).max(100).default(16),
  items: z.array(marqueeTokenSchema).min(1).max(40),
  isPublished: z.boolean().default(true),
  sortOrder: z.number().int().min(0).optional(),
});

export const skillMarqueeUpdateSchema = skillMarqueeCreateSchema.partial();

export const reorderSchema = z.object({
  orderedIds: z.array(z.string().min(1)).min(1),
});

export type SkillGroupCreateInput = z.infer<typeof skillGroupCreateSchema>;
export type SkillMarqueeCreateInput = z.infer<typeof skillMarqueeCreateSchema>;
