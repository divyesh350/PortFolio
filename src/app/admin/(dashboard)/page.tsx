/**
 * @file page.tsx
 * @description Command Deck v9 Today landing route (`/admin`).
 *              Renders canonical state summary via `StateQueryService` with zero telemetry
 *              noise, matching live chat counts 1:1.
 *
 * @dependencies
 * - next/server: connection
 * - src/server/jarvis/state-query-service: getStateSummary
 * - src/components/admin/today/TodayClient
 *
 * @usedBy
 * - Next.js App Router (/admin)
 *
 * @author Divyesh
 * @created 2026-12-02
 */

import { connection } from "next/server";
import { TodayClient } from "@/components/admin/today/TodayClient";
import { fetchFastApiJson, getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import {
  getStateSummary,
  type StateSummaryPayload,
} from "@/server/jarvis/state-query-service";

export const metadata = {
  title: "Today | JARVIS Command Deck",
};

export default async function AdminTodayPage() {
  await connection();

  let summary = null;
  let initialError: string | null = null;
  try {
    summary = getFastApiBaseUrl()
      ? await fetchFastApiJson<StateSummaryPayload>(
          "/api/admin/state/summary?includeHealth=false&includeSetup=true",
        )
      : await getStateSummary({
          includeServiceHealth: false,
          includeSetup: true,
        });
  } catch (err) {
    initialError =
      err instanceof Error ? err.message : "Unable to query Today state.";
  }

  return <TodayClient initialSummary={summary} initialError={initialError} />;
}
