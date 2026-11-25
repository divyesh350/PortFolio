/**
 * @file qstash-client.ts
 * @description Resolves regional QStash base URL and constructs @upstash/qstash Client instances.
 */

import { Client } from "@upstash/qstash";
import {
  type OptionalProviderPrismaClient,
  resolveUpstashSecret,
} from "./provider-secret-service";

export async function resolveQStashBaseUrl(
  client?: OptionalProviderPrismaClient,
): Promise<string | null> {
  return resolveUpstashSecret("qstash_url", client);
}

export async function resolveQStashToken(
  client?: OptionalProviderPrismaClient,
): Promise<string | null> {
  return resolveUpstashSecret("qstash_token", client);
}

export type QStashClientResolution =
  | { ok: true; client: Client; baseUrl: string; token: string }
  | { ok: false; reason: "missing_token" | "missing_url" };

/**
 * Builds a QStash client only when both regional URL and token are configured.
 * Never falls back to the EU default endpoint (avoids US-token / EU-region mismatch).
 */
export async function resolveQStashClient(options?: {
  client?: OptionalProviderPrismaClient;
  qstashToken?: string | null;
  qstashUrl?: string | null;
}): Promise<QStashClientResolution> {
  const token =
    options?.qstashToken?.trim() ??
    (await resolveUpstashSecret("qstash_token", options?.client));
  if (!token) {
    return { ok: false, reason: "missing_token" };
  }

  const baseUrl =
    options?.qstashUrl?.trim() ?? (await resolveQStashBaseUrl(options?.client));
  if (!baseUrl) {
    return { ok: false, reason: "missing_url" };
  }

  return {
    ok: true,
    client: new Client({ token, baseUrl }),
    baseUrl,
    token,
  };
}
