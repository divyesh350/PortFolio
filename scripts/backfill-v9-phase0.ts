/**
 * @file backfill-v9-phase0.ts
 * @description Idempotent v9 Phase 0 backfill script with mandatory dry-run preview.
 *              Classifies `KnowledgeEmbedding` rows (`kind`, `autoTitle`, `entityKey`,
 *              expiring stale `state` snapshots), populates `Project` and `Experience`
 *              `externalKey` + content/highlights hashes, detects duplicate Project pairs,
 *              and seeds `VoiceTwin` rows from `VOICE_TWIN_CATALOG`.
 *
 * Usage:
 *   pnpm exec tsx scripts/backfill-v9-phase0.ts          # dry-run report only
 *   pnpm exec tsx scripts/backfill-v9-phase0.ts --apply  # apply changes in DB
 *
 * @author Divyesh
 * @created 2026-12-02
 */

import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { Pool } from "pg";
import {
  computeExperienceExternalKey,
  computeExperienceHighlightsHash,
  computeProjectContentHash,
  computeProjectExternalKey,
  findDuplicatePairsInProjects,
} from "../src/server/jarvis/content-integrity";
import { classifyMemoryItem } from "../src/server/jarvis/rag/memory-hygiene";
import { VOICE_TWIN_CATALOG } from "../src/server/jarvis/voice/voice-twins";

async function main() {
  const apply = process.argv.includes("--apply");
  const connectionString =
    process.env.DIRECT_DATABASE_URL ??
    process.env.DATABASE_URL_UNPOOLED ??
    process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error("No database URL configured for v9 Phase 0 backfill.");
  }

  const pool = new Pool({ connectionString });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  try {
    const [memories, projects, experiences, existingTwins] = await Promise.all([
      prisma.knowledgeEmbedding.findMany({
        select: {
          id: true,
          title: true,
          autoTitle: true,
          content: true,
          category: true,
          kind: true,
          expiresAt: true,
          entityKey: true,
          isActive: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.project.findMany({
        select: {
          id: true,
          slug: true,
          externalKey: true,
          contentHash: true,
          title: true,
          summary: true,
          techStack: true,
        },
        orderBy: { sortOrder: "asc" },
      }),
      prisma.experience.findMany({
        select: {
          id: true,
          externalKey: true,
          highlightsHash: true,
          company: true,
          role: true,
          period: true,
          highlights: true,
        },
        orderBy: { sortOrder: "asc" },
      }),
      prisma.voiceTwin.findMany({
        select: { murfVoiceId: true },
      }),
    ]);

    const memoryKindCounts = { fact: 0, preference: 0, goal: 0, state: 0 };
    const memoryUpdates: Array<{
      id: string;
      kind: "fact" | "preference" | "goal" | "state";
      autoTitle: string;
      entityKey: string | null;
      expiresAt: Date | null;
      deactivateStaleState: boolean;
      preview: string;
    }> = [];

    const now = new Date();
    for (const row of memories) {
      const classified = classifyMemoryItem(row.content, row.category, {
        explicitEntityKey: row.entityKey,
        explicitTitle: row.title,
        now: row.createdAt,
      });
      memoryKindCounts[classified.kind] += 1;

      const isStaleState =
        classified.kind === "state" &&
        row.isActive &&
        (classified.expiresAt?.getTime() ?? 0) <= now.getTime();

      const needsUpdate =
        row.kind !== classified.kind ||
        row.autoTitle !== classified.autoTitle ||
        row.entityKey !== classified.entityKey ||
        (classified.kind === "state" && row.expiresAt === null) ||
        isStaleState;

      if (needsUpdate) {
        memoryUpdates.push({
          id: row.id,
          kind: classified.kind,
          autoTitle: classified.autoTitle,
          entityKey: classified.entityKey,
          expiresAt: classified.expiresAt,
          deactivateStaleState: isStaleState,
          preview: row.content.slice(0, 72),
        });
      }
    }

    const usedProjKeys = new Set(
      projects.map((p) => p.externalKey).filter((k): k is string => Boolean(k)),
    );
    const projectUpdates = projects.map((p) => {
      let externalKey =
        p.externalKey ?? computeProjectExternalKey(p.title, p.slug);
      if (!p.externalKey && usedProjKeys.has(externalKey)) {
        externalKey = `${externalKey}-${p.id.slice(-6)}`;
      }
      usedProjKeys.add(externalKey);
      const contentHash = computeProjectContentHash({
        title: p.title,
        summary: p.summary,
        techStack: p.techStack,
      });
      return {
        id: p.id,
        title: p.title,
        externalKey,
        contentHash,
        changed: p.externalKey !== externalKey || p.contentHash !== contentHash,
      };
    });

    const usedExpKeys = new Set(
      experiences
        .map((e) => e.externalKey)
        .filter((k): k is string => Boolean(k)),
    );
    const experienceUpdates = experiences.map((e) => {
      let externalKey =
        e.externalKey ??
        computeExperienceExternalKey(e.company, e.role, e.period);
      if (!e.externalKey && usedExpKeys.has(externalKey)) {
        externalKey = `${externalKey}-${e.id.slice(-6)}`;
      }
      usedExpKeys.add(externalKey);
      const highlightsHash = computeExperienceHighlightsHash(e.highlights);
      return {
        id: e.id,
        company: e.company,
        role: e.role,
        externalKey,
        highlightsHash,
        changed:
          e.externalKey !== externalKey || e.highlightsHash !== highlightsHash,
      };
    });

    const duplicateProjectPairs = findDuplicatePairsInProjects(projects, 0.55);

    console.log("=== JARVIS v9 Phase 0 Backfill Report ===");
    console.log(`Mode: ${apply ? "APPLY" : "DRY-RUN (no writes)"}`);
    console.log(
      `KnowledgeEmbedding (${memories.length} rows):`,
      memoryKindCounts,
      `| updates queued: ${memoryUpdates.length}`,
      `| stale state chunks to expire: ${memoryUpdates.filter((m) => m.deactivateStaleState).length}`,
    );
    if (memoryUpdates.length > 0) {
      console.log(
        "  Sample memory classifications:",
        memoryUpdates.slice(0, 5).map((m) => ({
          kind: m.kind,
          autoTitle: m.autoTitle,
          entityKey: m.entityKey,
          deactivateStaleState: m.deactivateStaleState,
          preview: m.preview,
        })),
      );
    }
    console.log(
      `Projects (${projects.length} rows): updates queued = ${projectUpdates.filter((p) => p.changed).length}, duplicate pairs flagged = ${duplicateProjectPairs.length}`,
    );
    for (const pair of duplicateProjectPairs) {
      console.log(
        `  Duplicate pair [${pair.score}]: "${pair.a.title}" <-> "${pair.b.title}" (${pair.reason})`,
      );
    }
    console.log(
      `Experience (${experiences.length} rows): updates queued = ${experienceUpdates.filter((e) => e.changed).length}`,
    );
    console.log(
      `VoiceTwin: existing=${existingTwins.length}, catalog=${VOICE_TWIN_CATALOG.length}`,
    );

    if (!apply) {
      console.log("Dry-run complete. Re-run with --apply to commit changes.");
      return;
    }

    for (const m of memoryUpdates) {
      await prisma.knowledgeEmbedding.update({
        where: { id: m.id },
        data: {
          kind: m.kind,
          autoTitle: m.autoTitle,
          entityKey: m.entityKey,
          expiresAt: m.expiresAt,
          ...(m.deactivateStaleState ? { isActive: false } : {}),
        },
      });
    }

    for (const p of projectUpdates) {
      if (!p.changed) continue;
      await prisma.project.update({
        where: { id: p.id },
        data: {
          externalKey: p.externalKey,
          contentHash: p.contentHash,
        },
      });
    }

    for (const e of experienceUpdates) {
      if (!e.changed) continue;
      await prisma.experience.update({
        where: { id: e.id },
        data: {
          externalKey: e.externalKey,
          highlightsHash: e.highlightsHash,
        },
      });
    }

    for (const twin of VOICE_TWIN_CATALOG) {
      await prisma.voiceTwin.upsert({
        where: { murfVoiceId: twin.murfVoiceId },
        update: {
          edgeVoiceId: twin.edgeVoiceId,
          gender: twin.gender,
          locale: twin.locale,
        },
        create: {
          murfVoiceId: twin.murfVoiceId,
          edgeVoiceId: twin.edgeVoiceId,
          gender: twin.gender,
          locale: twin.locale,
        },
      });
    }

    console.log("Backfill applied successfully.");
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[backfill-v9-phase0] Failed:", err);
  process.exit(1);
});
