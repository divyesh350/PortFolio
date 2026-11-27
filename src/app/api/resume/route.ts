/**
 * @file route.ts
 * @description Public resume PDF download endpoint. Streams the active ResumeDocument
 *              binary payload without requiring authentication, or returns 404 gracefully.
 *
 * @responsibilities
 * - Fetch the active `ResumeDocument` (`isActive: true`).
 * - Stream PDF bytes with attachment filename `Divyesh-Bakaraniya-Resume.pdf` and 1h public cache.
 *
 * @dependencies
 * - next/server: NextResponse
 * - src/server/db/prisma.ts: getPrisma
 *
 * @usedBy
 * - src/components/sections/hero-section.tsx
 * - src/components/sections/contact-section.tsx
 * - src/components/portfolio/recruiter-ai-widget.tsx
 * - scripts/job-runner/src/runner-client.ts
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { connection, NextResponse } from "next/server";
import { getPrisma } from "@/server/db/prisma";
import { resolveResumeBinaryBytes } from "@/server/jarvis/resume/resume-service";

export async function GET() {
  await connection();
  try {
    const active = await getPrisma().resumeDocument.findFirst({
      where: { isActive: true },
      orderBy: { version: "desc" },
      select: {
        fileBytes: true,
        b2ObjectKey: true,
        mimeType: true,
        fileSize: true,
      },
    });

    if (!active) {
      return NextResponse.json(
        { error: "No active resume is published yet." },
        { status: 404 },
      );
    }

    const buffer = await resolveResumeBinaryBytes(active);
    if (!buffer) {
      return NextResponse.json(
        { error: "Active resume file bytes are unavailable." },
        { status: 404 },
      );
    }

    const bytes = new Uint8Array(buffer);

    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": active.mimeType || "application/pdf",
        "Content-Disposition":
          'attachment; filename="Divyesh-Bakaraniya-Resume.pdf"',
        "Content-Length": String(bytes.byteLength),
        "Cache-Control": "public, s-maxage=3600",
      },
    });
  } catch (err) {
    console.error("[GET /api/resume] Failed streaming resume PDF:", err);
    return NextResponse.json(
      { error: "Unable to load resume PDF right now." },
      { status: 500 },
    );
  }
}
