import { z } from "zod";

const urlSchema = z
  .url()
  .refine(
    (value) => value.startsWith("http://") || value.startsWith("https://"),
    {
      message: "URL must use http or https",
    },
  );

export const experienceCreateSchema = z.object({
  role: z.string().trim().min(2).max(120),
  company: z.string().trim().min(2).max(160),
  companyUrl: urlSchema.optional().nullable(),
  location: z.string().trim().min(2).max(120),
  employmentType: z.string().trim().max(60).optional().nullable(),
  period: z.string().trim().min(2).max(80),
  isCurrent: z.boolean().default(false),
  summary: z.string().trim().max(2000).optional().nullable(),
  highlights: z.array(z.string().trim().min(1).max(1000)).min(1).max(20),
  techStack: z.array(z.string().trim().min(1).max(80)).max(30),
  isPublished: z.boolean().default(true),
  sortOrder: z.number().int().min(0).optional(),
});

export const experienceUpdateSchema = experienceCreateSchema.partial();

export const experienceReorderSchema = z.object({
  orderedIds: z.array(z.string().min(1)).min(1),
});

export type ExperienceCreateInput = z.infer<typeof experienceCreateSchema>;
export type ExperienceUpdateInput = z.infer<typeof experienceUpdateSchema>;
