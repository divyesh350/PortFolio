/**
 * @file resume-service.ts
 * @description Multimodal Gemini 4 Hydrogen resume PDF parser, safe portfolio CMS diff engine,
 *              transactional Project/Experience/SkillGroup sync, and KnowledgeEmbedding ingestion.
 *
 * @responsibilities
 * - Parse uploaded PDF bytes directly via Gemini 4 Hydrogen native PDF multimodal input (`inlineData`).
 * - Validate extracted structured resume payload against strict Zod `resumeExtractSchema`.
 * - Compute a non-destructive diff against live Neon `Project`, `Experience`, and `SkillGroup` tables.
 * - Transactional sync that activates the chosen `ResumeDocument`, upserts selected portfolio items
 *   without wiping hand-tuned fields (like `liveUrl` or `repoUrl`), and invalidates portfolio/hot caches.
 * - Embed resume summary and sections into `KnowledgeEmbedding` (`sourceType: "resume"`, `isPublic: true`)
 *   and supersede previous resume embeddings via `supersededById`.
 *
 * @dependencies
 * - node:crypto: randomUUID
 * - zod: Schema validation
 * - src/server/db/prisma.ts: Prisma client
 * - src/server/jarvis/embedding.ts: generateGeminiEmbedding, formatVectorForPg
 * - src/server/jarvis/hot-cache.ts: invalidateProfileHotCache
 * - src/server/jarvis/provider-secret-service.ts: resolveProviderKey
 * - src/server/jarvis/router/gemini-hydrogen.ts: GEMINI_4_HYDROGEN_MODEL
 * - src/server/jarvis/router-config.ts: LOCKED_EMBEDDING_CONFIG
 * - src/server/jarvis/usage-log.ts: recordApiUsage
 * - src/lib/slugify.ts: slugify
 *
 * @usedBy
 * - src/app/api/admin/resume/upload/route.ts
 * - src/app/api/admin/resume/[id]/sync/route.ts
 * - src/app/api/admin/resume/[id]/activate/route.ts
 * - src/app/api/resume/route.ts
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { slugify } from "@/lib/slugify";
import { getPrisma } from "@/server/db/prisma";
import {
  buildResumeB2Key,
  deleteB2Object,
  getB2ObjectBytes,
  isB2Configured,
  uploadB2Object,
  type B2OperationDeps,
} from "../storage/b2-client";
import { formatVectorForPg, generateGeminiEmbedding } from "../embedding";
import { invalidateProfileHotCache } from "../hot-cache";
import { resolveProviderKey } from "../provider-secret-service";
import { GEMINI_4_HYDROGEN_MODEL } from "../router/gemini-hydrogen";
import { LOCKED_EMBEDDING_CONFIG } from "../router-config";
import { recordApiUsage } from "../usage-log";

export const MAX_RESUME_PDF_BYTES = 8 * 1024 * 1024; // 8 MB

/**
 * Resolves resume PDF bytes with B2-first dual-read fallback to legacy Neon `fileBytes`.
 */
export async function resolveResumeBinaryBytes(
  doc: {
    b2ObjectKey?: string | null;
    fileBytes?: Uint8Array | Buffer | null;
  },
  b2Deps?: B2OperationDeps,
): Promise<Buffer | null> {
  if (doc.b2ObjectKey) {
    try {
      const bytes = await getB2ObjectBytes(doc.b2ObjectKey, b2Deps);
      if (bytes.byteLength > 0) return bytes;
    } catch (err) {
      console.warn(
        `[ResumeService] Failed loading ${doc.b2ObjectKey} from B2, checking fileBytes fallback:`,
        err,
      );
    }
  }

  if (doc.fileBytes && doc.fileBytes.length > 0) {
    return Buffer.from(doc.fileBytes);
  }

  return null;
}

/**
 * Prepares `b2ObjectKey` + `fileBytes` persistence fields for a newly uploaded resume PDF.
 * When Backblaze B2 is configured, uploads to `resumes/v{N}/Divyesh-Bakaraniya-Resume.pdf`
 * and stores `fileBytes: null` to keep Neon lean. Otherwise falls back to Neon `fileBytes`.
 */
export async function prepareResumeStoragePayload(
  params: {
    version: number;
    buffer: Buffer;
    mimeType?: string;
  },
  b2Deps?: B2OperationDeps,
): Promise<{
  b2ObjectKey: string | null;
  fileBytes: Uint8Array | null;
}> {
  const configured = await isB2Configured(b2Deps);
  if (!configured) {
    return {
      b2ObjectKey: null,
      fileBytes: new Uint8Array(params.buffer),
    };
  }

  const key = buildResumeB2Key(params.version);
  await uploadB2Object(
    {
      key,
      body: params.buffer,
      contentType: params.mimeType || "application/pdf",
    },
    b2Deps,
  );
  return {
    b2ObjectKey: key,
    fileBytes: null,
  };
}

export { deleteB2Object };

export const resumeSkillExtractSchema = z.object({
  name: z.string().trim().min(1),
  category: z.string().trim().min(1),
  level: z.string().trim().optional(),
});

export const resumeExperienceExtractSchema = z.object({
  company: z.string().trim().min(1),
  role: z.string().trim().min(1),
  startDate: z.string().trim().min(1),
  endDate: z.string().trim().min(1),
  location: z.string().trim().optional(),
  highlights: z.array(z.string().trim().min(1)).default([]),
});

export const resumeProjectExtractSchema = z.object({
  title: z.string().trim().min(1),
  tagline: z.string().trim().min(1),
  description: z.string().trim().min(1),
  techStack: z.array(z.string().trim().min(1)).default([]),
  liveUrl: z.string().trim().nullable().optional(),
  repoUrl: z.string().trim().nullable().optional(),
});

export const resumeExtractSchema = z.object({
  summary: z.string().trim().min(10),
  skills: z.array(resumeSkillExtractSchema).default([]),
  experience: z.array(resumeExperienceExtractSchema).default([]),
  projects: z.array(resumeProjectExtractSchema).default([]),
});

export type ResumeExtractPayload = z.infer<typeof resumeExtractSchema>;

import {
  computeExperienceExternalKey,
  computeExperienceHighlightsHash,
  computeProjectContentHash,
  computeProjectExternalKey,
  findPossibleProjectMatches,
} from "../content-integrity";

export type DiffStatus = "new" | "updated" | "unchanged" | "possible_match";

export interface ProjectDiffItem {
  key: string;
  externalKey: string;
  status: DiffStatus;
  existingId: string | null;
  possibleMatchId?: string | null;
  possibleMatchTitle?: string | null;
  possibleMatchReason?: string | null;
  title: string;
  proposedSummary: string;
  existingSummary: string | null;
  proposedTechStack: string[];
  existingTechStack: string[];
  proposedLiveUrl: string | null;
  existingLiveUrl: string | null;
  proposedRepoUrl: string | null;
  existingRepoUrl: string | null;
}

export interface ExperienceDiffItem {
  key: string;
  externalKey: string;
  status: DiffStatus;
  existingId: string | null;
  company: string;
  role: string;
  proposedPeriod: string;
  existingPeriod: string | null;
  proposedLocation: string;
  existingLocation: string | null;
  isCurrent: boolean;
  proposedHighlights: string[];
  existingHighlights: string[];
  proposedHighlightsHash: string;
}

export interface SkillGroupDiffItem {
  key: string;
  status: DiffStatus;
  existingId: string | null;
  category: string;
  proposedItems: string[];
  existingItems: string[];
  addedItems: string[];
}

export interface ResumePortfolioDiff {
  projects: ProjectDiffItem[];
  experience: ExperienceDiffItem[];
  skills: SkillGroupDiffItem[];
}

export interface ResumeSyncSelection {
  projectKeys?: string[];
  experienceKeys?: string[];
  skillGroupKeys?: string[];
  /** Optional map of diff item key -> existing Project/Experience ID chosen via Merge UI. */
  mergeTargets?: Record<string, string>;
  activatePdf?: boolean;
}

export function normalizeCompareKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeUrlValue(url: string | null | undefined): string | null {
  const clean = url?.trim() ?? "";
  if (!clean) return null;
  if (/^https?:\/\//i.test(clean)) return clean;
  if (/^[a-z0-9.-]+\.[a-z]{2,}/i.test(clean)) return `https://${clean}`;
  return null;
}

function cleanJsonResponseText(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

/**
 * Parses raw PDF bytes directly with Gemini 4 Hydrogen multimodal native PDF input (`inlineData`).
 */
export async function parseResumePdfWithGemini(
  pdfBytes: Buffer,
  deps?: {
    apiKey?: string | null;
    fetchImpl?: typeof fetch;
  },
): Promise<ResumeExtractPayload> {
  const apiKey = deps?.apiKey ?? (await resolveProviderKey("gemini"));
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is required for multimodal PDF resume parsing. Configure it in /admin/settings.",
    );
  }

  const fetchImpl = deps?.fetchImpl ?? fetch;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_4_HYDROGEN_MODEL}:generateContent`;
  const base64Pdf = pdfBytes.toString("base64");

  const prompt = `Analyze the attached resume PDF carefully and extract structured portfolio data as strict JSON matching this exact shape:
{
  "summary": "2-4 sentence executive engineering bio summarizing experience, core stack, and impact",
  "skills": [
    { "name": "Next.js", "category": "Frontend and mobile", "level": "Expert" }
  ],
  "experience": [
    {
      "company": "Company Name",
      "role": "Role Title",
      "startDate": "Month YYYY",
      "endDate": "Present or Month YYYY",
      "location": "City, Country or Remote",
      "highlights": ["Quantified achievement 1", "Quantified achievement 2"]
    }
  ],
  "projects": [
    {
      "title": "Project Name",
      "tagline": "Short 1-line summary",
      "description": "Concise 2-3 sentence technical summary with architecture and metrics",
      "techStack": ["Next.js", "TypeScript"],
      "liveUrl": "https://... or null",
      "repoUrl": "https://github.com/... or null"
    }
  ]
}

Rules:
- Preserve exact company names, dates, metrics, and project titles from the PDF.
- Group skills into clear portfolio categories (e.g., "Frontend and mobile", "Backend", "Data and infrastructure", "AI engineering").
- Use null (not placeholder strings) if liveUrl or repoUrl is not present in the PDF.
- Return valid JSON only.`;

  const startTime = performance.now();
  const res = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: "application/pdf",
                data: base64Pdf,
              },
            },
            { text: prompt },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: "application/json",
        thinkingConfig: {
          thinkingLevel: "HIGH",
        },
      },
    }),
  });

  const latencyMs = Math.round(performance.now() - startTime);

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    recordApiUsage({
      surface: "chat",
      operation: "completion",
      agentName: "ResumeParser",
      provider: "gemini",
      model: GEMINI_4_HYDROGEN_MODEL,
      thinkingLevel: "high",
      latencyMs,
      statusCode: res.status,
      errorMessage: `HTTP ${res.status}`,
    });
    throw new Error(
      `Gemini multimodal resume parse failed (HTTP ${res.status}): ${errText.slice(0, 200)}`,
    );
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
    };
  };

  recordApiUsage({
    surface: "chat",
    operation: "completion",
    agentName: "ResumeParser",
    provider: "gemini",
    model: GEMINI_4_HYDROGEN_MODEL,
    thinkingLevel: "high",
    inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
    outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
    promptTokens: data.usageMetadata?.promptTokenCount ?? 0,
    completionTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
    totalTokens: data.usageMetadata?.totalTokenCount ?? 0,
    latencyMs,
    statusCode: 200,
  });

  const rawText = (data.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("")
    .trim();

  if (!rawText) {
    throw new Error("Gemini returned an empty response when parsing the PDF.");
  }

  const parsedJson = JSON.parse(cleanJsonResponseText(rawText)) as Record<
    string,
    unknown
  >;

  if (Array.isArray(parsedJson.projects)) {
    parsedJson.projects = parsedJson.projects.map((p) => {
      if (!p || typeof p !== "object") return p;
      const proj = p as Record<string, unknown>;
      return {
        ...proj,
        liveUrl: normalizeUrlValue(
          typeof proj.liveUrl === "string" ? proj.liveUrl : null,
        ),
        repoUrl: normalizeUrlValue(
          typeof proj.repoUrl === "string" ? proj.repoUrl : null,
        ),
      };
    });
  }

  return resumeExtractSchema.parse(parsedJson);
}

/**
 * Formats parsed resume JSON into clean plain text for RAG embedding and Job Scout scoring.
 */
export function buildResumeSummaryText(parsed: ResumeExtractPayload): string {
  const parts: string[] = [`Executive Summary: ${parsed.summary.trim()}`];

  if (parsed.experience.length > 0) {
    parts.push(
      "Experience:\n" +
        parsed.experience
          .map(
            (e) =>
              `- ${e.role} at ${e.company} (${e.startDate} – ${e.endDate}${e.location ? `, ${e.location}` : ""}): ${e.highlights.join(" ")}`,
          )
          .join("\n"),
    );
  }

  if (parsed.projects.length > 0) {
    parts.push(
      "Projects:\n" +
        parsed.projects
          .map(
            (p) =>
              `- ${p.title} (${p.techStack.join(", ")}): ${p.tagline}. ${p.description}`,
          )
          .join("\n"),
    );
  }

  if (parsed.skills.length > 0) {
    const grouped = new Map<string, string[]>();
    for (const skill of parsed.skills) {
      const cat = skill.category.trim();
      const arr = grouped.get(cat) ?? [];
      arr.push(skill.name.trim());
      grouped.set(cat, arr);
    }
    parts.push(
      "Skills:\n" +
        Array.from(grouped.entries())
          .map(([cat, items]) => `- ${cat}: ${items.join(", ")}`)
          .join("\n"),
    );
  }

  return parts.join("\n\n");
}

function sameStringArrayIgnoreOrder(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a.map((v) => normalizeCompareKey(v)));
  const setB = new Set(b.map((v) => normalizeCompareKey(v)));
  if (setA.size !== setB.size) return false;
  for (const item of setA) {
    if (!setB.has(item)) return false;
  }
  return true;
}

/**
 * Computes structured diff between parsed resume sections and live Neon portfolio tables.
 */
export async function computeResumePortfolioDiff(
  parsed: ResumeExtractPayload,
  liveOverride?: {
    projects: Array<{
      id: string;
      slug: string;
      externalKey?: string | null;
      contentHash?: string | null;
      title: string;
      summary: string;
      techStack: string[];
      liveUrl: string | null;
      repoUrl: string | null;
    }>;
    experiences: Array<{
      id: string;
      externalKey?: string | null;
      highlightsHash?: string | null;
      role: string;
      company: string;
      location: string;
      period: string;
      isCurrent: boolean;
      highlights: string[];
    }>;
    skillGroups: Array<{
      id: string;
      title: string;
      items: string[];
    }>;
  },
): Promise<ResumePortfolioDiff> {
  const live =
    liveOverride ??
    (await (async () => {
      const prisma = getPrisma();
      const [projects, experiences, skillGroups] = await Promise.all([
        prisma.project.findMany({ orderBy: { sortOrder: "asc" } }),
        prisma.experience.findMany({ orderBy: { sortOrder: "asc" } }),
        prisma.skillGroup.findMany({ orderBy: { sortOrder: "asc" } }),
      ]);
      return { projects, experiences, skillGroups };
    })());

  // 1. Projects diff
  const projectsDiff: ProjectDiffItem[] = parsed.projects.map((p, idx) => {
    const normTitle = normalizeCompareKey(p.title);
    const normSlug = slugify(p.title);
    const externalKey = computeProjectExternalKey(p.title, normSlug);
    const existing =
      live.projects.find(
        (ep) =>
          (ep.externalKey && ep.externalKey === externalKey) ||
          normalizeCompareKey(ep.title) === normTitle ||
          ep.slug === normSlug,
      ) ?? null;

    const proposedSummary = p.description
      .toLowerCase()
      .startsWith(p.tagline.toLowerCase())
      ? p.description
      : `${p.tagline} — ${p.description}`;

    const proposedLiveUrl = normalizeUrlValue(p.liveUrl);
    const proposedRepoUrl = normalizeUrlValue(p.repoUrl);
    const proposedContentHash = computeProjectContentHash({
      title: p.title,
      summary: proposedSummary,
      techStack: p.techStack,
    });

    let status: DiffStatus = "new";
    let possibleMatchId: string | null = null;
    let possibleMatchTitle: string | null = null;
    let possibleMatchReason: string | null = null;

    if (existing) {
      const summaryChanged =
        normalizeCompareKey(existing.summary) !==
        normalizeCompareKey(proposedSummary);
      const stackChanged = !sameStringArrayIgnoreOrder(
        existing.techStack,
        p.techStack,
      );
      const liveUrlChanged =
        Boolean(proposedLiveUrl) && proposedLiveUrl !== existing.liveUrl;
      const repoUrlChanged =
        Boolean(proposedRepoUrl) && proposedRepoUrl !== existing.repoUrl;
      const hashChanged =
        Boolean(existing.contentHash) &&
        existing.contentHash !== proposedContentHash;
      status =
        summaryChanged ||
        stackChanged ||
        liveUrlChanged ||
        repoUrlChanged ||
        hashChanged
          ? "updated"
          : "unchanged";
    } else {
      const fuzzy = findPossibleProjectMatches(
        { title: p.title, techStack: p.techStack },
        live.projects,
        0.55,
      );
      if (fuzzy.length > 0) {
        status = "possible_match";
        possibleMatchId = fuzzy[0]!.candidate.id;
        possibleMatchTitle = fuzzy[0]!.candidate.title;
        possibleMatchReason = fuzzy[0]!.reason;
      }
    }

    return {
      key: `proj:${idx}:${normSlug || idx}`,
      externalKey,
      status,
      existingId: existing?.id ?? null,
      possibleMatchId,
      possibleMatchTitle,
      possibleMatchReason,
      title: p.title,
      proposedSummary,
      existingSummary: existing?.summary ?? null,
      proposedTechStack: p.techStack,
      existingTechStack: existing?.techStack ?? [],
      proposedLiveUrl,
      existingLiveUrl: existing?.liveUrl ?? null,
      proposedRepoUrl,
      existingRepoUrl: existing?.repoUrl ?? null,
    };
  });

  // 2. Experience diff
  const experienceDiff: ExperienceDiffItem[] = parsed.experience.map(
    (e, idx) => {
      const normCompany = normalizeCompareKey(e.company);
      const normRole = normalizeCompareKey(e.role);
      const proposedPeriod = `${e.startDate} – ${e.endDate}`;
      const proposedLocation = e.location?.trim() || "Remote";
      const externalKey = computeExperienceExternalKey(
        e.company,
        e.role,
        proposedPeriod,
      );
      const companyRoleExternalPrefix = computeExperienceExternalKey(
        e.company,
        e.role,
      );

      const existing =
        live.experiences.find(
          (ee) =>
            ee.externalKey === externalKey ||
            (ee.externalKey &&
              ee.externalKey.startsWith(companyRoleExternalPrefix)),
        ) ??
        live.experiences.find(
          (ee) =>
            normalizeCompareKey(ee.company) === normCompany &&
            normalizeCompareKey(ee.role) === normRole,
        ) ??
        live.experiences.find(
          (ee) =>
            normalizeCompareKey(ee.company).includes(normCompany) ||
            normCompany.includes(normalizeCompareKey(ee.company)),
        ) ??
        null;

      const isCurrent = /present|current/i.test(e.endDate);
      const proposedHighlightsHash = computeExperienceHighlightsHash(
        e.highlights,
      );

      let status: DiffStatus = "new";
      if (existing) {
        const periodChanged =
          normalizeCompareKey(existing.period) !==
          normalizeCompareKey(proposedPeriod);
        const roleChanged =
          normalizeCompareKey(existing.role) !== normalizeCompareKey(e.role);
        const locationChanged =
          Boolean(e.location?.trim()) &&
          normalizeCompareKey(existing.location) !==
            normalizeCompareKey(proposedLocation);
        const existingHighlightsHash =
          existing.highlightsHash ??
          computeExperienceHighlightsHash(existing.highlights);
        const highlightsChanged =
          existing.highlights.length !== e.highlights.length ||
          existingHighlightsHash !== proposedHighlightsHash;
        status =
          periodChanged || roleChanged || locationChanged || highlightsChanged
            ? "updated"
            : "unchanged";
      }

      return {
        key: `exp:${idx}:${slugify(e.company)}-${slugify(e.role)}`,
        externalKey,
        status,
        existingId: existing?.id ?? null,
        company: e.company,
        role: e.role,
        proposedPeriod,
        existingPeriod: existing?.period ?? null,
        proposedLocation,
        existingLocation: existing?.location ?? null,
        isCurrent,
        proposedHighlights: e.highlights,
        existingHighlights: existing?.highlights ?? [],
        proposedHighlightsHash,
      };
    },
  );

  // 3. Skills grouped by category
  const groupedSkills = new Map<
    string,
    { category: string; items: string[] }
  >();
  for (const s of parsed.skills) {
    const normCat = normalizeCompareKey(s.category);
    const existingGroup = groupedSkills.get(normCat);
    if (existingGroup) {
      if (
        !existingGroup.items.some(
          (i) => normalizeCompareKey(i) === normalizeCompareKey(s.name),
        )
      ) {
        existingGroup.items.push(s.name);
      }
    } else {
      groupedSkills.set(normCat, {
        category: s.category.trim(),
        items: [s.name.trim()],
      });
    }
  }

  const skillsDiff: SkillGroupDiffItem[] = Array.from(
    groupedSkills.entries(),
  ).map(([normCat, grp], idx) => {
    const existing =
      live.skillGroups.find(
        (eg) => normalizeCompareKey(eg.title) === normCat,
      ) ?? null;

    const existingNormSet = new Set(
      (existing?.items ?? []).map((item) => normalizeCompareKey(item)),
    );
    const addedItems = grp.items.filter(
      (item) => !existingNormSet.has(normalizeCompareKey(item)),
    );
    const mergedItems = existing
      ? [...existing.items, ...addedItems]
      : grp.items;

    const status: DiffStatus = !existing
      ? "new"
      : addedItems.length > 0
        ? "updated"
        : "unchanged";

    return {
      key: `skill:${idx}:${slugify(grp.category)}`,
      status,
      existingId: existing?.id ?? null,
      category: existing?.title ?? grp.category,
      proposedItems: mergedItems,
      existingItems: existing?.items ?? [],
      addedItems,
    };
  });

  return {
    projects: projectsDiff,
    experience: experienceDiff,
    skills: skillsDiff,
  };
}

/**
 * Embeds the active resume summary & structured sections into KnowledgeEmbedding
 * (`category: "career"`, `sourceType: "resume"`, `isPublic: true`) and supersedes prior resume rows.
 */
export async function embedResumeToBrain(doc: {
  id: string;
  version: number;
  fileName: string;
  summaryText: string;
  parsedJson: ResumeExtractPayload;
}): Promise<{ embeddedCount: number }> {
  const prisma = getPrisma();

  const sections: Array<{ title: string; content: string }> = [
    {
      title: `Resume v${doc.version} — Summary`,
      content: `Resume v${doc.version} Executive Summary: ${doc.parsedJson.summary}`,
    },
  ];

  for (const exp of doc.parsedJson.experience) {
    sections.push({
      title: `Resume v${doc.version} — ${exp.role} at ${exp.company}`,
      content: `${exp.role} at ${exp.company} (${exp.startDate} – ${exp.endDate}, ${exp.location ?? "Remote"}): ${exp.highlights.join(" ")}`,
    });
  }

  for (const proj of doc.parsedJson.projects) {
    sections.push({
      title: `Resume v${doc.version} — Project ${proj.title}`,
      content: `Project ${proj.title} (${proj.techStack.join(", ")}): ${proj.tagline}. ${proj.description}`,
    });
  }

  if (doc.parsedJson.skills.length > 0) {
    const skillText = doc.parsedJson.skills
      .map((s) => `${s.name} (${s.category})`)
      .join(", ");
    sections.push({
      title: `Resume v${doc.version} — Technical Skills`,
      content: `Divyesh technical skills from Resume v${doc.version}: ${skillText}`,
    });
  }

  const insertedIds: string[] = [];
  for (const sec of sections) {
    const clean = sec.content.trim();
    if (!clean) continue;
    try {
      const vector = await generateGeminiEmbedding(clean);
      const vectorStr = formatVectorForPg(vector);
      const id = `mem_res_${randomUUID().replace(/-/g, "")}`;
      await prisma.$executeRaw`
        INSERT INTO "KnowledgeEmbedding" (
          "id",
          "title",
          "content",
          "category",
          "sourceType",
          "sourceRef",
          "isPublic",
          "embeddingModel",
          "dimensions",
          "isActive",
          "embedding",
          "createdAt",
          "updatedAt"
        ) VALUES (
          ${id},
          ${sec.title},
          ${clean},
          'career',
          'resume',
          ${doc.fileName},
          true,
          ${LOCKED_EMBEDDING_CONFIG.model},
          ${LOCKED_EMBEDDING_CONFIG.dimensions},
          true,
          ${vectorStr}::vector,
          NOW(),
          NOW()
        );
      `;
      insertedIds.push(id);
    } catch (err) {
      console.warn(
        `[ResumeService] Skipping resume embedding section "${sec.title}":`,
        err,
      );
    }
  }

  if (insertedIds.length > 0) {
    await prisma.knowledgeEmbedding.updateMany({
      where: {
        sourceType: "resume",
        isActive: true,
        id: { notIn: insertedIds },
      },
      data: {
        isActive: false,
        supersededById: insertedIds[0],
      },
    });
  }

  return { embeddedCount: insertedIds.length };
}

/**
 * Transactionally activates a ResumeDocument and upserts selected portfolio items
 * without overwriting preserved hand-tuned fields (like custom URLs or sortOrder).
 */
export async function syncResumeToPortfolio(
  resumeId: string,
  selection: ResumeSyncSelection,
  deps?: {
    prismaOverride?: unknown;
  },
): Promise<{
  resume: {
    id: string;
    version: number;
    fileName: string;
    summaryText: string;
    parsedJson: ResumeExtractPayload;
    isActive: boolean;
  };
  syncedCounts: { projects: number; experience: number; skills: number };
}> {
  const prisma = (deps?.prismaOverride ?? getPrisma()) as ReturnType<
    typeof getPrisma
  >;

  const target = await prisma.resumeDocument.findUnique({
    where: { id: resumeId },
  });
  if (!target) {
    throw new Error("ResumeDocument not found.");
  }

  const parsed = resumeExtractSchema.parse(target.parsedJson);
  const [liveProjects, liveExperiences, liveSkillGroups] = await Promise.all([
    prisma.project.findMany({
      select: {
        id: true,
        slug: true,
        externalKey: true,
        contentHash: true,
        title: true,
        summary: true,
        techStack: true,
        liveUrl: true,
        repoUrl: true,
      },
    }),
    prisma.experience.findMany({
      select: {
        id: true,
        externalKey: true,
        highlightsHash: true,
        role: true,
        company: true,
        location: true,
        period: true,
        isCurrent: true,
        highlights: true,
      },
    }),
    prisma.skillGroup.findMany({
      select: {
        id: true,
        title: true,
        items: true,
      },
    }),
  ]);
  const diff = await computeResumePortfolioDiff(parsed, {
    projects: liveProjects,
    experiences: liveExperiences,
    skillGroups: liveSkillGroups,
  });

  const selectedProjKeys = new Set(selection.projectKeys ?? []);
  const selectedExpKeys = new Set(selection.experienceKeys ?? []);
  const selectedSkillKeys = new Set(selection.skillGroupKeys ?? []);
  const shouldActivate = selection.activatePdf !== false;

  const syncedCounts = { projects: 0, experience: 0, skills: 0 };

  await prisma.$transaction(async (tx) => {
    if (shouldActivate) {
      await tx.resumeDocument.updateMany({
        where: { isActive: true, id: { not: resumeId } },
        data: { isActive: false },
      });
      await tx.resumeDocument.update({
        where: { id: resumeId },
        data: { isActive: true },
      });
    }

    // Upsert selected projects
    const maxProjSort = await tx.project.aggregate({
      _max: { sortOrder: true },
    });
    let nextProjOrder = (maxProjSort._max.sortOrder ?? -1) + 1;

    for (const item of diff.projects) {
      if (!selectedProjKeys.has(item.key)) continue;
      const targetId =
        selection.mergeTargets?.[item.key] ?? item.existingId ?? null;
      const nextStack =
        item.proposedTechStack.length > 0
          ? item.proposedTechStack
          : item.existingTechStack;
      const nextHash = computeProjectContentHash({
        title: item.title,
        summary: item.proposedSummary,
        techStack: nextStack,
      });

      if (targetId) {
        await tx.project.update({
          where: { id: targetId },
          data: {
            title: item.title,
            externalKey: item.externalKey,
            contentHash: nextHash,
            summary: item.proposedSummary,
            techStack: nextStack,
            // Preserve existing liveUrl / repoUrl when parsed resume didn't provide one
            ...(item.proposedLiveUrl ? { liveUrl: item.proposedLiveUrl } : {}),
            ...(item.proposedRepoUrl ? { repoUrl: item.proposedRepoUrl } : {}),
          },
        });
      } else {
        const baseSlug = slugify(item.title) || `project-${Date.now()}`;
        const slugCollision = await tx.project.findUnique({
          where: { slug: baseSlug },
          select: { id: true },
        });
        const uniqueSlug = slugCollision
          ? `${baseSlug}-${target.version}`
          : baseSlug;
        await tx.project.create({
          data: {
            title: item.title,
            slug: uniqueSlug,
            externalKey: item.externalKey,
            contentHash: nextHash,
            summary: item.proposedSummary,
            techStack: item.proposedTechStack,
            liveUrl: item.proposedLiveUrl,
            repoUrl: item.proposedRepoUrl,
            isFeatured: true,
            isPublished: true,
            sortOrder: nextProjOrder++,
          },
        });
      }
      syncedCounts.projects++;
    }

    // Upsert selected experience
    const maxExpSort = await tx.experience.aggregate({
      _max: { sortOrder: true },
    });
    let nextExpOrder = (maxExpSort._max.sortOrder ?? -1) + 1;

    for (const item of diff.experience) {
      if (!selectedExpKeys.has(item.key)) continue;
      const nextHighlights =
        item.proposedHighlights.length > 0
          ? item.proposedHighlights
          : item.existingHighlights;
      const nextHighlightsHash =
        computeExperienceHighlightsHash(nextHighlights);

      if (item.existingId) {
        await tx.experience.update({
          where: { id: item.existingId },
          data: {
            externalKey: item.externalKey,
            highlightsHash: nextHighlightsHash,
            role: item.role,
            company: item.company,
            location: item.proposedLocation,
            period: item.proposedPeriod,
            isCurrent: item.isCurrent,
            highlights: nextHighlights,
          },
        });
      } else {
        await tx.experience.create({
          data: {
            externalKey: item.externalKey,
            highlightsHash: nextHighlightsHash,
            role: item.role,
            company: item.company,
            location: item.proposedLocation,
            period: item.proposedPeriod,
            isCurrent: item.isCurrent,
            highlights: item.proposedHighlights,
            techStack: [],
            isPublished: true,
            sortOrder: nextExpOrder++,
          },
        });
      }
      syncedCounts.experience++;
    }

    // Upsert selected skill groups
    const maxSkillSort = await tx.skillGroup.aggregate({
      _max: { sortOrder: true },
    });
    let nextSkillOrder = (maxSkillSort._max.sortOrder ?? -1) + 1;

    for (const item of diff.skills) {
      if (!selectedSkillKeys.has(item.key)) continue;
      if (item.existingId) {
        await tx.skillGroup.update({
          where: { id: item.existingId },
          data: {
            items: item.proposedItems,
          },
        });
      } else {
        await tx.skillGroup.create({
          data: {
            title: item.category,
            items: item.proposedItems,
            isPublished: true,
            sortOrder: nextSkillOrder++,
          },
        });
      }
      syncedCounts.skills++;
    }
  });

  await invalidateProfileHotCache().catch(() => {});

  return {
    resume: {
      id: target.id,
      version: target.version,
      fileName: target.fileName,
      summaryText: target.summaryText,
      parsedJson: parsed,
      isActive: shouldActivate ? true : target.isActive,
    },
    syncedCounts,
  };
}
