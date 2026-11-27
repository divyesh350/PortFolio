/**
 * @file client.ts
 * @description Singleton Inngest client (`jarvis-command-deck`) for single-deploy
 *              step-memoized background pipelines inside Next.js App Router.
 *
 * @responsibilities
 * - Instantiate and export the shared `inngest` client instance.
 *
 * @dependencies
 * - inngest: Inngest
 *
 * @usedBy
 * - src/app/api/inngest/route.ts
 * - src/inngest/functions/*
 * - src/server/jarvis/jobs/execution-router.ts
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { Inngest } from "inngest";

export const inngest = new Inngest({
  id: "jarvis-command-deck",
});
