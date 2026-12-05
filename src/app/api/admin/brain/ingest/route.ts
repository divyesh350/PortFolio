/**
 * @file route.ts
 * @description Unified Brain Knowledge Ingestion & Privacy Firewall endpoint (/api/admin/brain/ingest).
 *              Handles Files (PDF, DOCX via mammoth, TXT/MD), Web URLs (Firecrawl), GitHub repos,
 *              and Manual Text notes; toggles `isPublic` firewall flags; manages learned `PersonaRule` rows.
 *
 * @responsibilities
 * - POST: Ingest Files (`multipart/form-data`), URLs, GitHub repositories, or Manual Text notes into
 *   chunked (~800-char) KnowledgeEmbedding rows (`isPublic` defaults false unless checked).
 * - GET: Return KnowledgeEmbedding list with source metadata + PersonaRule list for /admin/brain.
 * - PATCH: Toggle `isPublic`, update KnowledgeEmbedding content/category/title, or toggle PersonaRule.
 * - DELETE: Delete a KnowledgeEmbedding entry cleanly.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - zod: Schema validation
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/hot-cache.ts: invalidatePersonaHotCache
 * - src/server/jarvis/persona-rules-repository.ts: listPersonaRules, setPersonaRuleActiveState
 * - src/server/jarvis/rag/brain-ingest-service.ts
 *
 * @usedBy
 * - src/components/admin/brain/knowledge-uploader.tsx
 * - src/components/admin/brain/brain-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { randomUUID } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  guardAdminSessionResponse,
  parseJsonBody,
} from "@/server/http/api-route";
import { requireAdminSession } from "@/server/auth/session";
import { getPrisma } from "@/server/db/prisma";
import { invalidatePersonaHotCache } from "@/server/jarvis/hot-cache";
import {
  dispatchJarvisJob,
  getInngestMonthlyUsage,
} from "@/server/jarvis/jobs/execution-router";
import {
  listPersonaRules,
  setPersonaRuleActiveState,
} from "@/server/jarvis/persona-rules-repository";
import {
  archiveBrainFileToB2,
  cleanupOrphanedBrainB2Object,
  extractDocumentText,
  fetchGitHubRepoKnowledge,
  fetchUrlKnowledge,
  ingestBrainSource,
} from "@/server/jarvis/rag/brain-ingest-service";
import {
  formatVectorForPg,
  generateGeminiEmbedding,
} from "@/server/jarvis/embedding";

export const maxDuration = 60;

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

export async function GET() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const prisma = getPrisma();
    const [memories, rules] = await Promise.all([
      prisma.knowledgeEmbedding.findMany({
        orderBy: { createdAt: "desc" },
        take: 150,
        select: {
          id: true,
          title: true,
          content: true,
          category: true,
          sourceType: true,
          sourceRef: true,
          b2ObjectKey: true,
          ingestStatus: true,
          isPublic: true,
          isActive: true,
          supersededById: true,
          createdAt: true,
        },
      }),
      listPersonaRules(),
    ]);

    return NextResponse.json({ memories, rules });
  } catch (err) {
    console.error("[GET /api/admin/brain/ingest] Failed:", err);
    return NextResponse.json(
      { error: "Failed to load brain knowledge." },
      { status: 500 },
    );
  }
}

const jsonIngestSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("url"),
    url: z.string().trim().url(),
    title: z.string().trim().optional(),
    category: z.string().trim().default("venture"),
    isPublic: z.boolean().default(false),
    importanceScore: z.number().int().min(1).max(10).default(7),
  }),
  z.object({
    mode: z.literal("github"),
    repo: z.string().trim().min(3),
    title: z.string().trim().optional(),
    category: z.string().trim().default("career"),
    isPublic: z.boolean().default(false),
    importanceScore: z.number().int().min(1).max(10).default(7),
  }),
  z.object({
    mode: z.literal("text"),
    title: z.string().trim().min(2).max(140),
    content: z.string().trim().min(5).max(50000),
    category: z.string().trim().default("personal"),
    isPublic: z.boolean().default(false),
    importanceScore: z.number().int().min(1).max(10).default(7),
  }),
]);

export async function POST(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const prisma = getPrisma();
    const contentType = req.headers.get("content-type") ?? "";

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      const category = String(form.get("category") || "career").trim();
      const isPublic = form.get("isPublic") === "true";
      const customTitle = String(form.get("title") || "").trim();
      const importanceScore = Number(form.get("importanceScore") || 7);

      if (!(file instanceof Blob) || file.size === 0) {
        return NextResponse.json(
          { error: "Please attach a PDF, DOCX, TXT, or MD file." },
          { status: 400 },
        );
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        return NextResponse.json(
          { error: "Uploaded file exceeds 8 MB limit." },
          { status: 400 },
        );
      }

      const fileName =
        "name" in file && typeof file.name === "string" && file.name.trim()
          ? file.name.trim()
          : "document.txt";
      const mimeType = file.type || "text/plain";
      const buffer = Buffer.from(await file.arrayBuffer());
      const b2ObjectKey = await archiveBrainFileToB2({
        docGroupId: randomUUID(),
        fileName,
        buffer,
        mimeType,
      }).catch((err) => {
        console.warn("[BrainIngest] B2 file archive skipped:", err);
        return null;
      });

      const inngestUsage = await getInngestMonthlyUsage();
      const canDispatchAsync =
        Boolean(b2ObjectKey) &&
        inngestUsage.configured &&
        !inngestUsage.overFailoverLimit;

      if (canDispatchAsync && b2ObjectKey) {
        const placeholder = await prisma.knowledgeEmbedding.create({
          data: {
            title: customTitle || fileName,
            content: "Extracting and embedding uploaded file via Inngest...",
            category,
            sourceType: "file",
            sourceRef: fileName,
            b2ObjectKey,
            ingestStatus: "processing",
            isPublic,
            isActive: true,
          },
          select: { id: true },
        });

        const dispatched = await dispatchJarvisJob("brain_ingest", {
          triggerSource: "api",
          sourceType: "file",
          title: customTitle || fileName,
          category,
          isPublic,
          b2ObjectKey,
          fileName,
          mimeType,
          sourceRef: fileName,
          placeholderId: placeholder.id,
        });

        if (dispatched.engine === "inngest") {
          return NextResponse.json({
            success: true,
            queued: true,
            engine: "inngest",
            title: customTitle || fileName,
            b2ObjectKey,
            placeholderId: placeholder.id,
          });
        }
        const inlineRes = dispatched.inlineResult as
          | { insertedIds?: string[]; chunkCount?: number; title?: string }
          | undefined;
        return NextResponse.json({
          success: true,
          engine: dispatched.engine,
          title: inlineRes?.title ?? (customTitle || fileName),
          chunkCount: inlineRes?.chunkCount ?? 0,
          insertedIds: inlineRes?.insertedIds ?? [],
          b2ObjectKey,
        });
      }

      const extractedText = await extractDocumentText({
        buffer,
        fileName,
        mimeType,
      });

      const ingested = await ingestBrainSource({
        sourceType: "file",
        title: customTitle || fileName,
        sourceRef: fileName,
        b2ObjectKey,
        rawText: extractedText,
        category,
        isPublic,
        importanceScore: Number.isFinite(importanceScore) ? importanceScore : 7,
      });

      return NextResponse.json({
        success: true,
        engine: "manual",
        ...ingested,
      });
    }

    const body = await req.json().catch(() => null);
    const parsed = jsonIngestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid ingest payload." },
        { status: 400 },
      );
    }

    const payload = parsed.data;
    const inngestUsage = await getInngestMonthlyUsage();
    const canQueueInngest =
      inngestUsage.configured && !inngestUsage.overFailoverLimit;

    if (canQueueInngest) {
      const placeholderTitle =
        payload.mode === "url"
          ? payload.title || payload.url
          : payload.mode === "github"
            ? payload.title || `GitHub: ${payload.repo}`
            : payload.title;
      const placeholder = await prisma.knowledgeEmbedding.create({
        data: {
          title: placeholderTitle,
          content: "Ingesting and embedding chunks via Inngest...",
          category: payload.category,
          sourceType: payload.mode,
          sourceRef:
            payload.mode === "url"
              ? payload.url
              : payload.mode === "github"
                ? payload.repo
                : null,
          ingestStatus: "processing",
          isPublic: payload.isPublic,
          isActive: true,
        },
        select: { id: true },
      });

      const dispatched = await dispatchJarvisJob("brain_ingest", {
        triggerSource: "api",
        sourceType: payload.mode,
        title: placeholderTitle,
        category: payload.category,
        isPublic: payload.isPublic,
        url: payload.mode === "url" ? payload.url : undefined,
        repoSlug: payload.mode === "github" ? payload.repo : undefined,
        rawText: payload.mode === "text" ? payload.content : undefined,
        placeholderId: placeholder.id,
      });

      if (dispatched.engine === "inngest") {
        return NextResponse.json({
          success: true,
          queued: true,
          engine: "inngest",
          title: placeholderTitle,
          placeholderId: placeholder.id,
        });
      }

      const inlineRes = dispatched.inlineResult as
        | { insertedIds?: string[]; chunkCount?: number; title?: string }
        | undefined;
      return NextResponse.json({
        success: true,
        engine: dispatched.engine,
        title: inlineRes?.title ?? placeholderTitle,
        chunkCount: inlineRes?.chunkCount ?? 0,
        insertedIds: inlineRes?.insertedIds ?? [],
      });
    }

    if (payload.mode === "url") {
      const scraped = await fetchUrlKnowledge(payload.url);
      const ingested = await ingestBrainSource({
        sourceType: "url",
        title: payload.title || scraped.title,
        sourceRef: scraped.sourceRef,
        rawText: scraped.content,
        category: payload.category,
        isPublic: payload.isPublic,
        importanceScore: payload.importanceScore,
      });
      return NextResponse.json({
        success: true,
        engine: "manual",
        ...ingested,
      });
    }

    if (payload.mode === "github") {
      const repoData = await fetchGitHubRepoKnowledge(payload.repo);
      const ingested = await ingestBrainSource({
        sourceType: "github",
        title: payload.title || repoData.title,
        sourceRef: repoData.sourceRef,
        rawText: repoData.content,
        category: payload.category,
        isPublic: payload.isPublic,
        importanceScore: payload.importanceScore,
      });
      return NextResponse.json({
        success: true,
        engine: "manual",
        ...ingested,
      });
    }

    const ingested = await ingestBrainSource({
      sourceType: "text",
      title: payload.title,
      sourceRef: null,
      rawText: payload.content,
      category: payload.category,
      isPublic: payload.isPublic,
      importanceScore: payload.importanceScore,
    });
    return NextResponse.json({ success: true, engine: "manual", ...ingested });
  } catch (err) {
    console.error("[POST /api/admin/brain/ingest] Failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to ingest knowledge source.",
      },
      { status: 500 },
    );
  }
}

const patchBrainSchema = z.discriminatedUnion("target", [
  z.object({
    target: z.literal("memory"),
    id: z.string().min(1),
    isPublic: z.boolean().optional(),
    isActive: z.boolean().optional(),
    title: z.string().trim().min(1).max(160).optional(),
    category: z.string().trim().min(1).optional(),
    content: z.string().trim().min(2).max(20000).optional(),
  }),
  z.object({
    target: z.literal("rule"),
    id: z.string().min(1),
    isActive: z.boolean(),
  }),
]);

export async function PATCH(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = patchBrainSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid patch payload." },
      { status: 400 },
    );
  }

  try {
    const prisma = getPrisma();
    const data = parsed.data;

    if (data.target === "rule") {
      const updatedRule = await setPersonaRuleActiveState(
        data.id,
        data.isActive,
      );
      await invalidatePersonaHotCache().catch(() => {});
      return NextResponse.json({ success: true, rule: updatedRule });
    }

    if (data.content !== undefined) {
      const vec = await generateGeminiEmbedding(data.content);
      const vectorLiteral = formatVectorForPg(vec);
      await prisma.$executeRaw`
        UPDATE "KnowledgeEmbedding"
        SET
          content = ${data.content},
          embedding = ${vectorLiteral}::vector,
          "updatedAt" = NOW()
        WHERE id = ${data.id}
      `;
    }

    const updatedMemory = await prisma.knowledgeEmbedding.update({
      where: { id: data.id },
      data: {
        ...(data.isPublic !== undefined ? { isPublic: data.isPublic } : {}),
        ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
        ...(data.title !== undefined ? { title: data.title } : {}),
        ...(data.category !== undefined ? { category: data.category } : {}),
      },
      select: {
        id: true,
        title: true,
        content: true,
        category: true,
        sourceType: true,
        sourceRef: true,
        isPublic: true,
        isActive: true,
        supersededById: true,
        createdAt: true,
      },
    });

    return NextResponse.json({ success: true, memory: updatedMemory });
  } catch (err) {
    console.error("[PATCH /api/admin/brain/ingest] Failed:", err);
    return NextResponse.json(
      { error: "Failed to update brain entry." },
      { status: 500 },
    );
  }
}

const deleteKnowledgeSchema = z.object({
  id: z.string().trim().min(1, "ID is required.").max(128),
});

export async function DELETE(req: NextRequest) {
  const unauthorized = await guardAdminSessionResponse();
  if (unauthorized) return unauthorized;

  const parsed = await parseJsonBody(req, deleteKnowledgeSchema, 8 * 1024);
  if (!parsed.ok) return parsed.response;
  const { id } = parsed.data;

  try {
    const prisma = getPrisma();
    const existing = await prisma.knowledgeEmbedding.findUnique({
      where: { id },
      select: { b2ObjectKey: true },
    });
    await prisma.knowledgeEmbedding.delete({ where: { id } });
    if (existing?.b2ObjectKey) {
      await cleanupOrphanedBrainB2Object(existing.b2ObjectKey);
    }
    return NextResponse.json({ success: true, id });
  } catch (err) {
    console.error("[DELETE /api/admin/brain/ingest] Failed:", err);
    return NextResponse.json(
      { error: "Failed to delete entry." },
      { status: 500 },
    );
  }
}
