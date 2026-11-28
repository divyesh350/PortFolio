/**
 * @file route.ts
 * @description Single-deploy Inngest App Router endpoint (`/api/inngest`).
 *              Positioned strictly outside `src/proxy.ts` admin cookie matcher so Inngest Cloud
 *              authenticates natively via `INNGEST_SIGNING_KEY`.
 *
 *              DB-stored keys are loaded via the shared 60s cache (`resolveInngestConfigCached`),
 *              applied onto the singleton `inngest` client (including `options` so `initRequest()`
 *              env refreshes never overwrite DB keys), and bound to a fingerprint-cached `serve()`
 *              handler so `/fn/register` and signing verification stay in sync cleanly.
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { serve } from "inngest/next";
import { inngest } from "@/inngest/client";
import { inngestFunctions } from "@/inngest/functions";
import {
  applyInngestConfigToClient,
  getInngestConfigFingerprint,
  resolveInngestConfigCached,
} from "@/server/jarvis/jobs/inngest-secret-service";

export const maxDuration = 60;

type ServeHandlers = ReturnType<typeof serve>;

const defaultServeHandlers = serve({
  client: inngest,
  functions: inngestFunctions,
});

let cachedServe: { fingerprint: string; handlers: ServeHandlers } | null = null;

async function getActiveServeHandlers(): Promise<ServeHandlers> {
  try {
    const cfg = await resolveInngestConfigCached();
    applyInngestConfigToClient(inngest, cfg);
    const fingerprint = getInngestConfigFingerprint(cfg);
    if (!cachedServe || cachedServe.fingerprint !== fingerprint) {
      cachedServe = {
        fingerprint,
        handlers: serve({
          client: inngest,
          functions: inngestFunctions,
        }),
      };
    }
    return cachedServe.handlers;
  } catch {
    return defaultServeHandlers;
  }
}

export async function GET(req: Request, ctx: unknown) {
  const { GET: serveGET } = await getActiveServeHandlers();
  return serveGET(req as never, ctx);
}

export async function POST(req: Request, ctx: unknown) {
  const { POST: servePOST } = await getActiveServeHandlers();
  return servePOST(req as never, ctx);
}

export async function PUT(req: Request, ctx: unknown) {
  const { PUT: servePUT } = await getActiveServeHandlers();
  return servePUT(req as never, ctx);
}
