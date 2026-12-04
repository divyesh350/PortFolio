/**
 * @file usage.ts
 * @description Monthly browser-session totals for the Career usage section.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

export interface BrowserUsageRow {
  site: string;
  status: string;
  unitsEstimate: number | null;
}

export interface BrowserUsageSummary {
  month: string;
  sessions: number;
  submitted: number;
  failed: number;
  units: number;
  bySite: Array<{ site: string; sessions: number; submitted: number }>;
  successRate: number | null;
}

export function summarizeBrowserUsage(
  rows: BrowserUsageRow[],
  month: string,
): BrowserUsageSummary {
  const bySite = new Map<
    string,
    { site: string; sessions: number; submitted: number }
  >();
  let submitted = 0;
  let failed = 0;
  let units = 0;
  for (const row of rows) {
    const bucket = bySite.get(row.site) ?? {
      site: row.site,
      sessions: 0,
      submitted: 0,
    };
    bucket.sessions += 1;
    if (row.status === "submitted") {
      submitted += 1;
      bucket.submitted += 1;
    }
    if (row.status === "failed" || row.status === "expired") failed += 1;
    units += row.unitsEstimate ?? 0;
    bySite.set(row.site, bucket);
  }
  const finished = submitted + failed;
  return {
    month,
    sessions: rows.length,
    submitted,
    failed,
    units,
    bySite: [...bySite.values()],
    successRate: finished === 0 ? null : submitted / finished,
  };
}
