import { z } from "zod";

const urlSchema = z
  .url()
  .refine(
    (value) => value.startsWith("http://") || value.startsWith("https://"),
    {
      message: "URL must use http or https",
    },
  );

export const projectCreateSchema = z.object({
  title: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(140)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  summary: z.string().trim().min(10).max(2000),
  techStack: z.array(z.string().trim().min(1).max(80)).min(1).max(20),
  liveUrl: urlSchema.optional().nullable(),
  repoUrl: urlSchema.optional().nullable(),
  isFeatured: z.boolean().default(true),
  isPublished: z.boolean().default(true),
  sortOrder: z.number().int().min(0).optional(),
});

export const projectUpdateSchema = projectCreateSchema.partial();

export const projectReorderSchema = z.object({
  orderedIds: z.array(z.string().min(1)).min(1),
});

export type ProjectCreateInput = z.infer<typeof projectCreateSchema>;
export type ProjectUpdateInput = z.infer<typeof projectUpdateSchema>;
