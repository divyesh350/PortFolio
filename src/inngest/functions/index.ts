/**
 * @file index.ts
 * @description Registry of all Inngest functions served at `/api/inngest`.
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { brainIngestFunction } from "./brain-ingest";
import { browserApplyFunction } from "./browser-apply";
import { browserLoginHealthFunction } from "./browser-login-health";
import { jobScoutFunction } from "./job-scout";
import { memoryCompactorFunction } from "./memory-compactor";
import { selfTrainerFunction } from "./self-trainer";

export const inngestFunctions = [
  jobScoutFunction,
  memoryCompactorFunction,
  brainIngestFunction,
  selfTrainerFunction,
  browserApplyFunction,
  browserLoginHealthFunction,
];
