/**
 * @file persona-rules-repository.ts
 * @description Persistence layer for dynamic `PersonaRule` behavioral preferences learned
 *              from conversations or managed on `/admin/brain`.
 *
 * @responsibilities
 * - List active and historical `PersonaRule` rows cleanly.
 * - Create a new rule while optionally superseding conflicting rules in the same scope inside a transaction.
 * - Toggle (`isActive`) or delete/revoke rules with safe fallback when mock Prisma omits `personaRule`.
 *
 * @dependencies
 * - node:crypto: randomUUID
 * - @/server/db/prisma: getPrisma
 *
 * @usedBy
 * - src/server/jarvis/hot-cache.ts
 * - src/server/jarvis/rag/rule-detector.ts
 * - src/app/api/admin/brain/ingest/route.ts
 * - src/app/admin/(dashboard)/brain/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { randomUUID } from "node:crypto";
import { getPrisma } from "@/server/db/prisma";

export const PERSONA_RULE_SCOPES = [
  "global",
  "ops",
  "finance",
  "voice",
  "briefing",
  "jobs",
] as const;

export type PersonaRuleScope = (typeof PERSONA_RULE_SCOPES)[number];

export interface PersonaRuleRecord {
  id: string;
  ruleText: string;
  scope: string;
  sourceMessageId: string | null;
  isActive: boolean;
  supersededById: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export async function listPersonaRules(
  options?: { activeOnly?: boolean },
  prismaOverride?: unknown,
): Promise<PersonaRuleRecord[]> {
  const prisma = (prismaOverride ?? getPrisma()) as {
    personaRule?: {
      findMany(args: unknown): Promise<PersonaRuleRecord[]>;
    };
  };

  if (!prisma?.personaRule?.findMany) {
    return [];
  }

  return prisma.personaRule.findMany({
    ...(options?.activeOnly ? { where: { isActive: true } } : {}),
    orderBy: [{ createdAt: "desc" }],
    take: 80,
  });
}

export async function createPersonaRuleWithSupersede(
  input: {
    ruleText: string;
    scope?: PersonaRuleScope;
    sourceMessageId?: string | null;
    supersededRuleIds?: string[];
  },
  prismaOverride?: unknown,
): Promise<PersonaRuleRecord> {
  const prisma = (prismaOverride ?? getPrisma()) as ReturnType<
    typeof getPrisma
  >;
  const scope = input.scope ?? "global";
  const newId = randomUUID();
  const supersededIds = (input.supersededRuleIds ?? []).filter(Boolean);

  return prisma.$transaction(async (tx) => {
    const created = await tx.personaRule.create({
      data: {
        id: newId,
        ruleText: input.ruleText.trim(),
        scope,
        sourceMessageId: input.sourceMessageId ?? null,
        isActive: true,
      },
    });

    if (supersededIds.length > 0) {
      await tx.personaRule.updateMany({
        where: {
          id: { in: supersededIds },
          isActive: true,
        },
        data: {
          isActive: false,
          supersededById: created.id,
        },
      });
    }

    return created;
  });
}

export async function setPersonaRuleActiveState(
  id: string,
  isActive: boolean,
  prismaOverride?: unknown,
): Promise<PersonaRuleRecord> {
  const prisma = (prismaOverride ?? getPrisma()) as ReturnType<
    typeof getPrisma
  >;
  return prisma.personaRule.update({
    where: { id },
    data: { isActive },
  });
}
