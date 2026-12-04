/**
 * @file worker-client.ts
 * @description HTTP client for the browser worker. The Browserless token stays in
 *              memory for the session and is never written to disk.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

export interface WorkerAssignment {
  id: string;
  provider: string;
  site: string;
  mode: string;
  status: string;
  sourceUrl: string;
  profileName: string | null;
  allowedHosts: string[];
  answers: Record<string, string>;
  unknownQuestions: string[];
  timeoutMs: number;
  resumePath: string;
  commands: string[];
}

export interface WorkerConfig {
  provider: string;
  token: string | null;
  region: string;
  proxy: string | null;
  timeoutMs: number;
}

export class BrowserWorkerClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
  ) {}

  private headers(): HeadersInit {
    return {
      Authorization: `Bearer ${this.token}`,
      "Content-Type": "application/json",
    };
  }

  async poll(): Promise<{ stopAll: boolean; sessions: WorkerAssignment[] }> {
    const res = await fetch(`${this.baseUrl}/api/jarvis/browser/worker/poll`, {
      headers: this.headers(),
    });
    if (!res.ok) throw new Error(`Worker poll failed (${res.status}).`);
    return (await res.json()) as {
      stopAll: boolean;
      sessions: WorkerAssignment[];
    };
  }

  async config(sessionId: string): Promise<WorkerConfig> {
    const url = new URL(`${this.baseUrl}/api/jarvis/browser/worker/config`);
    url.searchParams.set("sessionId", sessionId);
    const res = await fetch(url, { headers: this.headers() });
    if (!res.ok) throw new Error(`Worker config failed (${res.status}).`);
    return (await res.json()) as WorkerConfig;
  }

  async event(sessionId: string, body: object): Promise<void> {
    const res = await fetch(
      `${this.baseUrl}/api/jarvis/browser/worker/events`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ sessionId, ...body }),
      },
    );
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `Worker event failed (${res.status}): ${text.slice(0, 160)}`,
      );
    }
  }

  async downloadResume(resumePath: string): Promise<string | null> {
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const url = resumePath.startsWith("http")
      ? resumePath
      : `${this.baseUrl}${resumePath}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const dir = await mkdtemp(join(tmpdir(), "jarvis-resume-"));
    const filePath = join(dir, "resume.pdf");
    await writeFile(filePath, Buffer.from(await res.arrayBuffer()));
    return filePath;
  }
}
