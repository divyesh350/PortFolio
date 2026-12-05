/**
 * @file types.ts
 * @description Unified `BrowserProvider` adapter contract supporting serverless `remote_exec`
 *              (Kernel primary) and CDP worker fallback (Anchor, Browserless, local Chromium).
 *
 * @responsibilities
 * - Define strongly typed capabilities, strategy modes, session create/exec/stop payloads.
 *
 * @dependencies
 * - none
 *
 * @usedBy
 * - src/server/jarvis/browser/providers/*
 * - src/server/jarvis/browser/provider-router.ts
 * - src/inngest/functions/browser-apply.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

export const BROWSER_PROVIDER_IDS = [
  "kernel",
  "anchor",
  "browserless",
  "local",
] as const;
export type BrowserProviderId = (typeof BROWSER_PROVIDER_IDS)[number];

export type BrowserExecutionMode = "remote_exec" | "cdp";

export const BROWSER_PROVIDER_STRATEGIES = [
  "smart",
  "kernel_first",
  "anchor_first",
  "browserless_first",
  "local_only",
] as const;
export type BrowserProviderStrategy =
  (typeof BROWSER_PROVIDER_STRATEGIES)[number];

export interface BrowserProviderCapabilities {
  id: BrowserProviderId;
  label: string;
  supportedModes: readonly BrowserExecutionMode[];
  defaultMode: BrowserExecutionMode;
  serverlessCapable: boolean;
  indianIpCapable: boolean;
  estimatedCostPerMinuteMicros: number;
}

export interface BrowserSessionCreateInput {
  site: string;
  profileName?: string | null;
  timeoutSeconds?: number;
  proxy?: string | null;
}

export interface BrowserSessionCreateOutput {
  externalSessionId: string;
  provider: BrowserProviderId;
  executionMode: BrowserExecutionMode;
  liveViewUrl?: string | null;
  cdpWsUrl?: string | null;
}

export interface BrowserRemoteExecInput {
  externalSessionId: string;
  code: string;
  timeoutSec?: number;
}

export interface BrowserRemoteExecOutput {
  success: boolean;
  result?: unknown;
  stdout?: string;
  stderr?: string;
  error?: string;
  screenshotBase64?: string | null;
}

export interface BrowserProviderAdapter {
  capabilities: BrowserProviderCapabilities;
  isConfigured(): Promise<boolean>;
  createSession?(
    input: BrowserSessionCreateInput,
  ): Promise<BrowserSessionCreateOutput>;
  remoteExec?(input: BrowserRemoteExecInput): Promise<BrowserRemoteExecOutput>;
  stopSession?(externalSessionId: string): Promise<void>;
}
