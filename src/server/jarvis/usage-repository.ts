/**
 * @file usage-repository.ts
 * @description Loads LlmUsageLog rows and builds overview aggregates for the admin dashboard.
 */

import { getPrisma } from "@/server/db/prisma";
import {
  aggregateUsageRows,
  type UsageOverviewResult,
  type UsageRange,
} from "./usage-aggregate";

export type { UsageOverviewResult, UsageRange } from "./usage-aggregate";

function parseUsageRange(value: string | undefined): UsageRange {
  if (value === "today" || value === "all") return value;
  return "7d";
}

export async function getApiUsageOverview(
  rangeInput?: string,
): Promise<UsageOverviewResult> {
  const range = parseUsageRange(rangeInput);
  const prisma = getPrisma();
  const now = new Date();

  const rangeStart =
    range === "today"
      ? null
      : range === "7d"
        ? new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
        : null;

  const where =
    range === "all"
      ? {}
      : range === "7d"
        ? { createdAt: { gte: rangeStart! } }
        : {
            createdAt: {
              gte: (() => {
                const parts = Object.fromEntries(
                  new Intl.DateTimeFormat("en-US", {
                    timeZone: "Asia/Kolkata",
                    year: "numeric",
                    month: "2-digit",
                    day: "2-digit",
                  })
                    .formatToParts(now)
                    .map((p) => [p.type, p.value]),
                );
                return new Date(
                  `${parts.year}-${parts.month}-${parts.day}T00:00:00+05:30`,
                );
              })(),
            },
          };

  const rows = await prisma.llmUsageLog.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: range === "all" ? 5000 : 2000,
  });

  return aggregateUsageRows(rows, range, now);
}
