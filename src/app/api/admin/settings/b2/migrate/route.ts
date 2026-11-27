/**
 * @file route.ts
 * @description One-time Neon-to-Backblaze B2 binary backfill endpoint
 *              (`POST /api/admin/settings/b2/migrate`). Uploads legacy `ResumeDocument.fileBytes`
 *              and `JobApplication.proofScreenshotBase64` blobs into B2, verifies byte parity
 *              before clearing the heavy Neon column, and reports migration counts.
 *
 * @responsibilities
 * - Enforce admin session via requireAdminSession().
 * - Require valid configured B2 bucket before mutating rows.
 * - Upload & verify ResumeDocument PDFs and JobApplication JPEG proofs before nulling legacy columns.
 *
 * @dependencies
 * - next/server: NextResponse
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/storage/b2-client.ts
 *
 * @usedBy
 * - src/components/admin/settings/b2-storage-card.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { getPrisma } from "@/server/db/prisma";
import {
  buildJobProofB2Key,
  buildResumeB2Key,
  getB2ObjectBytes,
  isB2Configured,
  uploadB2Object,
} from "@/server/jarvis/storage/b2-client";

export const maxDuration = 60;

export function decodeBase64ProofToBuffer(rawBase64: string): Buffer {
  const clean = rawBase64
    .trim()
    .replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/i, "");
  return Buffer.from(clean, "base64");
}

export async function POST() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const configured = await isB2Configured();
    if (!configured) {
      return NextResponse.json(
        {
          error:
            "Backblaze B2 must be configured and tested before migrating Neon files.",
        },
        { status: 400 },
      );
    }

    const prisma = getPrisma();
    const [legacyResumes, legacyProofs] = await Promise.all([
      prisma.resumeDocument.findMany({
        where: { fileBytes: { not: null } },
        select: {
          id: true,
          version: true,
          mimeType: true,
          fileBytes: true,
          b2ObjectKey: true,
        },
      }),
      prisma.jobApplication.findMany({
        where: { proofScreenshotBase64: { not: null } },
        select: {
          id: true,
          proofScreenshotBase64: true,
          proofB2Key: true,
        },
      }),
    ]);

    let migratedResumes = 0;
    let migratedProofs = 0;
    const errors: string[] = [];

    for (const resume of legacyResumes) {
      if (!resume.fileBytes || resume.fileBytes.length === 0) continue;
      const key = resume.b2ObjectKey || buildResumeB2Key(resume.version);
      const buffer = Buffer.from(resume.fileBytes);

      try {
        await uploadB2Object({
          key,
          body: buffer,
          contentType: resume.mimeType || "application/pdf",
        });
        const verified = await getB2ObjectBytes(key);
        if (verified.byteLength !== buffer.byteLength) {
          throw new Error(
            `Byte mismatch for ${key} (${verified.byteLength} !== ${buffer.byteLength})`,
          );
        }

        await prisma.resumeDocument.update({
          where: { id: resume.id },
          data: {
            b2ObjectKey: key,
            fileBytes: null,
          },
        });
        migratedResumes++;
      } catch (err) {
        errors.push(
          `Resume v${resume.version}: ${err instanceof Error ? err.message : "Upload failed"}`,
        );
      }
    }

    for (const job of legacyProofs) {
      if (!job.proofScreenshotBase64?.trim()) continue;
      const key = job.proofB2Key || buildJobProofB2Key(job.id);
      const buffer = decodeBase64ProofToBuffer(job.proofScreenshotBase64);
      if (buffer.byteLength === 0) continue;

      try {
        await uploadB2Object({
          key,
          body: buffer,
          contentType: "image/jpeg",
        });
        const verified = await getB2ObjectBytes(key);
        if (verified.byteLength !== buffer.byteLength) {
          throw new Error(
            `Byte mismatch for ${key} (${verified.byteLength} !== ${buffer.byteLength})`,
          );
        }

        await prisma.jobApplication.update({
          where: { id: job.id },
          data: {
            proofB2Key: key,
            proofScreenshotBase64: null,
          },
        });
        migratedProofs++;
      } catch (err) {
        errors.push(
          `Job proof ${job.id}: ${err instanceof Error ? err.message : "Upload failed"}`,
        );
      }
    }

    return NextResponse.json({
      success: errors.length === 0,
      migratedResumes,
      migratedProofs,
      errors,
    });
  } catch (err) {
    console.error("[POST /api/admin/settings/b2/migrate] Failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Neon-to-B2 backfill failed.",
      },
      { status: 500 },
    );
  }
}
