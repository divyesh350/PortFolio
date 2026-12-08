/**
 * @file route.ts
 * @description Admin resume PDF upload endpoint. Accepts multipart/form-data PDF (<= 8 MB),
 *              parses via Gemini 4 Hydrogen native multimodal PDF input, saves a new versioned
 *              ResumeDocument row, and computes a safe diff against live Neon portfolio tables.
 *
 * @responsibilities
 * - Authenticate admin session via requireAdminSession().
 * - Validate PDF MIME/signature and <= 8 MB file size limit.
 * - Extract structured bio/skills/experience/projects using Gemini 4 Hydrogen (`thinkingLevel: "high"`).
 * - Persist versioned ResumeDocument and return structured portfolio diff preview.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/cache/refresh-portfolio.ts: refreshPortfolioFromRoute
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/hot-cache.ts: invalidateProfileHotCache
 * - src/server/jarvis/resume/resume-service.ts
 *
 * @usedBy
 * - src/components/admin/resume/resume-manager.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { type NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { refreshPortfolioFromRoute } from "@/server/cache/refresh-portfolio";
import { getPrisma } from "@/server/db/prisma";
import { invalidateProfileHotCache } from "@/server/jarvis/hot-cache";
import {
  buildResumeSummaryText,
  computeResumePortfolioDiff,
  deleteB2Object,
  MAX_RESUME_PDF_BYTES,
  parseResumePdfWithGemini,
  prepareResumeStoragePayload,
} from "@/server/jarvis/resume/resume-service";

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  let session;
  try {
    session = await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const formData = await req.formData();
    const file = formData.get("file");
    const setActive = formData.get("setActive") === "true";

    if (!(file instanceof Blob) || file.size === 0) {
      return NextResponse.json(
        { error: "Please select a PDF file to upload." },
        { status: 400 },
      );
    }

    if (file.size > MAX_RESUME_PDF_BYTES) {
      return NextResponse.json(
        { error: "Resume PDF must be 8 MB or smaller." },
        { status: 400 },
      );
    }

    const fileName =
      "name" in file && typeof file.name === "string" && file.name.trim()
        ? file.name.trim()
        : "resume.pdf";
    const mimeType = file.type || "application/pdf";
    const buffer = Buffer.from(await file.arrayBuffer());

    const isPdfHeader = buffer.subarray(0, 5).toString("ascii") === "%PDF-";
    if (
      !isPdfHeader &&
      mimeType !== "application/pdf" &&
      !fileName.toLowerCase().endsWith(".pdf")
    ) {
      return NextResponse.json(
        { error: "Only valid PDF files are supported for resume sync." },
        { status: 400 },
      );
    }

    const parsedJson = await parseResumePdfWithGemini(buffer);
    const summaryText = buildResumeSummaryText(parsedJson);
    const prisma = getPrisma();

    const preAgg = await prisma.resumeDocument.aggregate({
      _max: { version: true },
    });
    const provisionalVersion = (preAgg._max.version ?? 0) + 1;
    const storage = await prepareResumeStoragePayload({
      version: provisionalVersion,
      buffer,
      mimeType: "application/pdf",
    });

    let saved;
    try {
      saved = await prisma.$transaction(async (tx) => {
        const agg = await tx.resumeDocument.aggregate({
          _max: { version: true },
        });
        const nextVersion = Math.max(
          provisionalVersion,
          (agg._max.version ?? 0) + 1,
        );

        if (setActive) {
          await tx.resumeDocument.updateMany({
            where: { isActive: true },
            data: { isActive: false },
          });
        }

        return tx.resumeDocument.create({
          data: {
            version: nextVersion,
            fileName,
            mimeType: "application/pdf",
            fileSize: buffer.byteLength,
            fileBytes: storage.fileBytes
              ? Buffer.from(storage.fileBytes)
              : null,
            b2ObjectKey: storage.b2ObjectKey,
            parsedJson,
            summaryText,
            isActive: setActive,
            userId: session.userId ?? null,
          },
          select: {
            id: true,
            version: true,
            fileName: true,
            mimeType: true,
            fileSize: true,
            b2ObjectKey: true,
            summaryText: true,
            parsedJson: true,
            isActive: true,
            createdAt: true,
          },
        });
      });
    } catch (txErr) {
      if (storage.b2ObjectKey) {
        await deleteB2Object(storage.b2ObjectKey);
      }
      throw txErr;
    }

    if (setActive) {
      refreshPortfolioFromRoute();
      await invalidateProfileHotCache().catch(() => {});
    }

    const diff = await computeResumePortfolioDiff(parsedJson);

    return NextResponse.json({
      success: true,
      resume: saved,
      diff,
    });
  } catch (err) {
    console.error("[POST /api/admin/resume/upload] Failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to parse and store resume PDF.",
      },
      { status: 500 },
    );
  }
}
