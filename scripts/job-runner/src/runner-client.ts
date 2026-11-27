/**
 * @file runner-client.ts
 * @description HTTP client for communicating between the isolated local MacBook runner
 *              and Divyesh's Vercel-hosted Portfolio + JARVIS API using Bearer auth.
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface RunnerApprovedJob {
  id: string;
  company: string;
  role: string;
  sourceUrl: string;
  atsPlatform: string | null;
  location: string | null;
  matchScore: number | null;
  jdSummary: string | null;
  draftAnswersJson: Record<string, string> | null;
}

export interface RunnerQueueResponse {
  jobs: RunnerApprovedJob[];
  rejectedByPolicy: Array<{ id: string; reason: string }>;
  resume: {
    version: number;
    fileName: string;
    downloadPath: string;
    summaryText: string;
    parsedJson: Record<string, unknown>;
  } | null;
}

export class RunnerApiClient {
  private readonly baseUrl: string;
  private readonly token: string;

  constructor(baseUrl: string, token: string) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.token = token.trim();
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      "Content-Type": "application/json",
    };
  }

  async fetchApprovedQueue(): Promise<RunnerQueueResponse> {
    const res = await fetch(`${this.baseUrl}/api/jarvis/jobs/runner/queue`, {
      method: "GET",
      headers: { Authorization: `Bearer ${this.token}` },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(
        `Failed to fetch approved queue (HTTP ${res.status}): ${body.slice(0, 200)}`,
      );
    }
    return (await res.json()) as RunnerQueueResponse;
  }

  async downloadResumePdfToTemp(downloadPath: string): Promise<string | null> {
    const url = downloadPath.startsWith("http")
      ? downloadPath
      : `${this.baseUrl}${downloadPath}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const arrayBuf = await res.arrayBuffer();
    const dir = await mkdtemp(join(tmpdir(), "jarvis-resume-"));
    const filePath = join(dir, "Divyesh-Bakaraniya-Resume.pdf");
    await writeFile(filePath, Buffer.from(arrayBuf));
    return filePath;
  }

  async reportStatus(
    jobId: string,
    payload: {
      applyStatus: "applying" | "applied_auto" | "needs_attention" | "failed";
      applyNotes?: string;
      confirmationId?: string;
      proofScreenshotBase64?: string;
    },
  ): Promise<void> {
    const res = await fetch(
      `${this.baseUrl}/api/jarvis/jobs/runner/${encodeURIComponent(jobId)}/report`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(payload),
      },
    );
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.warn(
        `[RunnerClient] Failed reporting job ${jobId} (HTTP ${res.status}): ${body.slice(0, 160)}`,
      );
    }
  }
}
