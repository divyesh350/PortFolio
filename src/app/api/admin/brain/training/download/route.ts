/**
 * @file route.ts
 * @description Authenticated artifact download stream for the Living Self-Training Vault
 *              (`/api/admin/brain/training/download?artifact=dossier|sft|dpo&sanitized=1`).
 *              Reads from Backblaze B2 when stored there, falls back cleanly to Postgres/on-demand
 *              synthesis if B2 is unconfigured, and optionally strips ₹/INR/paise/salary/loan figures.
 *
 * @responsibilities
 * - Authenticate admin session via requireAdminSession().
 * - Resolve requested artifact (`dossier`, `sft`, or `dpo`) from B2 or Neon fallback.
 * - Apply `sanitizeDossierForExternalExport()` on-the-fly when `sanitized=1`.
 * - Stream downloadable attachment with proper Content-Type and Content-Disposition.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - src/server/auth/session: requireAdminSession
 * - src/server/db/prisma: getPrisma
 * - src/server/jarvis/rag/dossier-cache: sanitizeDossierForExternalExport
 * - src/server/jarvis/rag/training-compiler: compileSftAndDpoDatasets, gatherTrainingSources
 * - src/server/jarvis/storage/b2-client: getB2ObjectText
 *
 * @usedBy
 * - src/components/admin/brain/training-vault-card.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { type NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { getPrisma } from "@/server/db/prisma";
import { sanitizeDossierForExternalExport } from "@/server/jarvis/rag/dossier-cache";
import {
  compileSftAndDpoDatasets,
  gatherTrainingSources,
} from "@/server/jarvis/rag/training-compiler";
import { getB2ObjectText } from "@/server/jarvis/storage/b2-client";

export const maxDuration = 60;

type ExportArtifactKind = "dossier" | "sft" | "dpo";

function sanitizeJsonlRecords(rawJsonl: string): string {
  if (!rawJsonl.trim()) return "";
  return rawJsonl
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (Array.isArray(parsed.messages)) {
          return JSON.stringify({
            ...parsed,
            messages: parsed.messages.map((m) => {
              const msg = m as { role?: unknown; content?: unknown };
              return {
                role: msg.role,
                content: sanitizeDossierForExternalExport(
                  String(msg.content ?? ""),
                ),
              };
            }),
          });
        }
        return JSON.stringify({
          ...parsed,
          ...(typeof parsed.prompt === "string"
            ? { prompt: sanitizeDossierForExternalExport(parsed.prompt) }
            : {}),
          ...(typeof parsed.chosen === "string"
            ? { chosen: sanitizeDossierForExternalExport(parsed.chosen) }
            : {}),
          ...(typeof parsed.rejected === "string"
            ? { rejected: sanitizeDossierForExternalExport(parsed.rejected) }
            : {}),
        });
      } catch {
        return sanitizeDossierForExternalExport(line);
      }
    })
    .join("\n");
}

export async function GET(req: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const artifactParam = req.nextUrl.searchParams.get("artifact") ?? "dossier";
  if (
    artifactParam !== "dossier" &&
    artifactParam !== "sft" &&
    artifactParam !== "dpo"
  ) {
    return NextResponse.json(
      { error: "Invalid artifact type. Use dossier, sft, or dpo." },
      { status: 400 },
    );
  }
  const artifact: ExportArtifactKind = artifactParam;
  const sanitizedParam = req.nextUrl.searchParams.get("sanitized");
  const sanitized = sanitizedParam === "1" || sanitizedParam === "true";

  try {
    const prisma = getPrisma();
    const row =
      (await prisma.trainingArtifact.findFirst({
        where: { isLatest: true },
        orderBy: { version: "desc" },
      })) ??
      (await prisma.trainingArtifact.findFirst({
        orderBy: { version: "desc" },
      }));

    if (!row) {
      return NextResponse.json(
        {
          error:
            "No compiled training snapshot found yet. Click Recompile Now first.",
        },
        { status: 404 },
      );
    }

    let content = "";
    let fileName = "";
    let contentType = "text/plain; charset=utf-8";
    const suffix = sanitized ? "-sanitized" : "";

    if (artifact === "dossier") {
      if (row.dossierB2Key) {
        content = await getB2ObjectText(row.dossierB2Key).catch(
          () => row.dossierText,
        );
      } else {
        content = row.dossierText;
      }
      if (sanitized) {
        content = sanitizeDossierForExternalExport(content);
      }
      fileName = `jarvis-master-dossier-v${row.version}${suffix}.md`;
      contentType = "text/markdown; charset=utf-8";
    } else if (artifact === "sft") {
      if (row.sftB2Key) {
        content = await getB2ObjectText(row.sftB2Key).catch(() => "");
      }
      if (!content) {
        const compiled = await compileSftAndDpoDatasets(
          await gatherTrainingSources(),
          row.dossierText,
        );
        content = compiled.sftJsonl;
      }
      if (sanitized) {
        content = sanitizeJsonlRecords(content);
      }
      fileName = `jarvis-sft-dataset-v${row.version}${suffix}.jsonl`;
      contentType = "application/x-ndjson; charset=utf-8";
    } else {
      if (row.dpoB2Key) {
        content = await getB2ObjectText(row.dpoB2Key).catch(() => "");
      }
      if (!content) {
        const compiled = await compileSftAndDpoDatasets(
          await gatherTrainingSources(),
          row.dossierText,
        );
        content = compiled.dpoJsonl;
      }
      if (sanitized) {
        content = sanitizeJsonlRecords(content);
      }
      fileName = `jarvis-dpo-pairs-v${row.version}${suffix}.jsonl`;
      contentType = "application/x-ndjson; charset=utf-8";
    }

    return new NextResponse(content, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("[GET /api/admin/brain/training/download] Failed:", err);
    return NextResponse.json(
      { error: "Failed to stream training vault artifact." },
      { status: 500 },
    );
  }
}
