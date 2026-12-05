/**
 * @file worker.ts
 * @description Always-on browser worker for the Ubuntu VM (`pnpm jarvis:worker`).
 *              Playwright stays in this package and is not imported by the Next app.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runAtsPlaybook } from "./playbooks/ats-playbook.js";
import { runHiristPlaybook } from "./playbooks/hirist-playbook.js";
import { runInstahyrePlaybook } from "./playbooks/instahyre-playbook.js";
import type { PlaybookHooks } from "./playbooks/types.js";
import { runLinkedInAssistPlaybook } from "./playbooks/linkedin-assist-playbook.js";
import { runNaukriPlaybook } from "./playbooks/naukri-playbook.js";
import { connectAnchor } from "./providers/anchor-provider.js";
import { connectBrowserless } from "./providers/browserless-provider.js";
import { connectLocalChromium } from "./providers/local-chromium-provider.js";
import { BrowserWorkerClient, type WorkerAssignment } from "./worker-client.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function loadEnvFile(name: string) {
  const path = resolve(REPO_ROOT, name);
  if (!existsSync(path)) return;
  for (const rawLine of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.indexOf("=") <= 0) continue;
    const key = line.slice(0, line.indexOf("=")).trim();
    const value = line
      .slice(line.indexOf("=") + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnvFile(".env");
loadEnvFile(".env.local");

const baseUrl = (
  process.env.PORTFOLIO_APP_URL || "http://localhost:3000"
).replace(/\/+$/, "");
const runnerToken = process.env.JOB_RUNNER_TOKEN || "";
const profileDir = process.env.BROWSER_PROFILE_DIR || "/data/profiles";
const pollMs = Number(process.env.BROWSER_POLL_MS || 4000);

if (!runnerToken) {
  console.error("JOB_RUNNER_TOKEN is required.");
  process.exit(1);
}

const client = new BrowserWorkerClient(baseUrl, runnerToken);
const active = new Map<
  string,
  { commands: string[]; startedAt: number; timeoutMs: number }
>();
let shuttingDown = false;

async function runSession(assignment: WorkerAssignment) {
  const slot = active.get(assignment.id);
  if (!slot) return;
  const config = await client.config(assignment.id);
  const handle =
    assignment.provider === "local"
      ? await connectLocalChromium({
          proxy: config.proxy,
          profileName: assignment.profileName,
          timeoutMs: config.timeoutMs,
          profileDir,
        })
      : assignment.provider === "anchor"
        ? await connectAnchor({
            token: config.token,
            region: config.region,
            proxy: config.proxy,
            profileName: assignment.profileName,
            timeoutMs: config.timeoutMs,
            profileDir,
          })
        : await connectBrowserless({
            token: config.token,
            region: config.region,
            proxy: config.proxy,
            profileName: assignment.profileName,
            timeoutMs: config.timeoutMs,
            profileDir,
          });
  const resumePath = await client.downloadResume(assignment.resumePath);
  const hooks: PlaybookHooks = {
    profileName: assignment.profileName,
    resumePath,
    report: (event) => client.event(assignment.id, { ...event }),
    waitFor: async (commands: string[]) => {
      const deadline = slot.startedAt + slot.timeoutMs;
      while (!shuttingDown && Date.now() < deadline) {
        const next = slot.commands.shift();
        if (next && commands.includes(next)) return next;
        if (next === "stop") return "stop";
        await delay(500);
      }
      await client.event(assignment.id, {
        status: "expired",
        errorKind: "timeout",
        step: "Session reached its time limit.",
      });
      return "stop";
    },
  };
  try {
    await client.event(assignment.id, {
      status: "connecting",
      step: "Browser connected.",
    });
    if (assignment.site === "linkedin") {
      await runLinkedInAssistPlaybook(handle, normalize(assignment), hooks);
    } else if (assignment.site === "naukri") {
      await runNaukriPlaybook(handle, normalize(assignment), hooks);
    } else if (assignment.site === "instahyre") {
      await runInstahyrePlaybook(handle, normalize(assignment), hooks);
    } else if (assignment.site === "hirist") {
      await runHiristPlaybook(handle, normalize(assignment), hooks);
    } else {
      await runAtsPlaybook(handle, normalize(assignment), hooks);
    }
  } catch (err) {
    await client.event(assignment.id, {
      status: "failed",
      errorKind: "connect_failed",
      step:
        err instanceof Error ? err.message.slice(0, 180) : "Browser failed.",
    });
  } finally {
    await handle.close().catch(() => undefined);
    active.delete(assignment.id);
  }
}

function normalize(assignment: WorkerAssignment) {
  return {
    id: assignment.id,
    site: assignment.site,
    sourceUrl: assignment.sourceUrl,
    allowedHosts: assignment.allowedHosts,
    answers: assignment.answers,
    unknownQuestions: assignment.unknownQuestions,
  };
}

async function tick() {
  const polled = await client.poll();
  if (polled.stopAll) {
    for (const slot of active.values()) slot.commands.push("stop");
    return;
  }
  for (const session of polled.sessions) {
    const slot = active.get(session.id);
    if (slot) {
      slot.commands.push(...session.commands);
      continue;
    }
    if (session.status !== "connecting" && session.status !== "queued")
      continue;
    active.set(session.id, {
      commands: [...session.commands],
      startedAt: Date.now(),
      timeoutMs: session.timeoutMs,
    });
    void runSession(session);
  }
}

function delay(ms: number) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

process.on("SIGTERM", () => {
  shuttingDown = true;
  for (const slot of active.values()) slot.commands.push("stop");
});

console.log("JARVIS browser worker polling.");
while (!shuttingDown) {
  try {
    await tick();
  } catch (err) {
    console.error(err instanceof Error ? err.message : "Worker poll error");
  }
  if (active.size === 0 && shuttingDown) break;
  await delay(pollMs);
}
process.exit(0);
