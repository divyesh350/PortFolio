/**
 * @file route.ts
 * @description Single-deploy Inngest App Router endpoint (`/api/inngest`).
 *              Positioned strictly outside `src/proxy.ts` admin cookie matcher so Inngest Cloud
 *              authenticates natively via `INNGEST_SIGNING_KEY`.
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { serve } from "inngest/next";
import { inngest } from "@/inngest/client";
import { inngestFunctions } from "@/inngest/functions";

export const maxDuration = 60;

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: inngestFunctions,
});
