/**
 * @file service-health.ts
 * @description Read-only live probes for admin Overview. Not logged as API usage.
 */

import { Redis } from "@upstash/redis";
import { getModelsProbeUrl } from "./router-config";
import { resolveQStashClient } from "./qstash-client";
import {
  type AiProvider,
  getIntegrationSettingsStatus,
  getProviderKeyStatus,
  getTelegramSettingsStatus,
  getUpstashSettingsStatus,
  resolveIntegrationSecret,
  resolveProviderKey,
  resolveTelegramSecret,
  resolveUpstashRedisRestConfig,
} from "./provider-secret-service";
import {
  buildJarvisCronDestinationUrl,
  JARVIS_QSTASH_CRON,
} from "./qstash-schedule-service";
import {
  buildTelegramWebhookUrl,
  isPublicWebhookBaseUrl,
} from "./telegram-service";

export type ServiceHealthState =
  | "live"
  | "down"
  | "unconfigured"
  | "webhook_off"
  | "local_only"
  | "memory_fallback"
  | "keyless";

export interface ServiceHealthRow {
  id: string;
  name: string;
  state: ServiceHealthState;
  detail: string;
  lastFour?: string | null;
}

export interface ServiceHealthSnapshot {
  checkedAt: Date;
  services: ServiceHealthRow[];
}

const CACHE_TTL_MS = 120_000;
const PROBE_TIMEOUT_MS = 2_500;

let cachedSnapshot: ServiceHealthSnapshot | null = null;
let cachedAt = 0;

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function probeOpenAiCompatibleModels(
  provider: AiProvider,
): Promise<ServiceHealthRow> {
  const statuses = await getProviderKeyStatus();
  const meta = statuses.find((s) => s.provider === provider)!;
  const key = await resolveProviderKey(provider);

  if (!key) {
    return {
      id: provider,
      name: meta.name,
      state: "unconfigured",
      detail: "No API key in database or environment.",
      lastFour: null,
    };
  }

  const modelsUrl = getModelsProbeUrl(provider);

  try {
    const res = await fetchWithTimeout(modelsUrl, {
      headers: { Authorization: `Bearer ${key}` },
    });
    return {
      id: provider,
      name: meta.name,
      state: res.ok ? "live" : "down",
      detail: res.ok
        ? `Models endpoint OK · …${meta.lastFour ?? ""}`
        : `Models probe HTTP ${res.status}`,
      lastFour: meta.lastFour,
    };
  } catch (err) {
    return {
      id: provider,
      name: meta.name,
      state: "down",
      detail:
        err instanceof Error ? err.message.slice(0, 120) : "Probe timed out",
      lastFour: meta.lastFour,
    };
  }
}

async function probeBrowserless(): Promise<ServiceHealthRow> {
  const { getBrowserlessKeyStatus } =
    await import("./browser/browserless-secret-service");
  const { getJarvisSettings } = await import("./voice-settings-repository");
  const status = await getBrowserlessKeyStatus().catch(() => null);
  const settings = await getJarvisSettings().catch(() => null);
  if (!status || status.token.source === "missing") {
    return {
      id: "browserless",
      name: "Browserless",
      state: "unconfigured",
      detail: "Token missing. Health checks do not spend browser units.",
      lastFour: null,
    };
  }
  return {
    id: "browserless",
    name: "Browserless",
    state: "live",
    detail: `Token saved · ${settings?.browserlessRegion ?? "lon"}. Use Test on Connections.`,
    lastFour: status.token.lastFour,
  };
}

async function probePlaces(): Promise<ServiceHealthRow> {
  const { getPlacesKeyStatus } = await import("./places/places-secret-service");
  const { getJarvisSettings } = await import("./voice-settings-repository");
  const status = await getPlacesKeyStatus().catch(() => null);
  const settings = await getJarvisSettings().catch(() => null);
  const mode = settings?.placesAuthMode ?? "api_key";
  if (mode !== "oauth" && (!status || status.source === "missing")) {
    return {
      id: "places",
      name: "Google Places",
      state: "unconfigured",
      detail: "API key missing.",
      lastFour: null,
    };
  }
  return {
    id: "places",
    name: "Google Places",
    state: status?.source === "missing" ? "local_only" : "live",
    detail: `Auth mode ${mode}. Test on Connections does not run from this probe.`,
    lastFour: status?.lastFour ?? null,
  };
}

async function probeTelegram(): Promise<ServiceHealthRow> {
  const telegram = await getTelegramSettingsStatus();
  const botToken = await resolveTelegramSecret("telegram_bot");
  const chat = telegram.chatId;

  if (!botToken) {
    return {
      id: "telegram",
      name: "Telegram",
      state: "unconfigured",
      detail: "Bot token missing.",
      lastFour: telegram.botToken.lastFour,
    };
  }

  if (!chat.chatId) {
    return {
      id: "telegram",
      name: "Telegram",
      state: "unconfigured",
      detail: "Allowed chat id not set.",
      lastFour: telegram.botToken.lastFour,
    };
  }

  try {
    const meRes = await fetchWithTimeout(
      `https://api.telegram.org/bot${botToken}/getMe`,
      {},
    );
    const meData = (await meRes.json()) as { ok: boolean };
    if (!meRes.ok || !meData.ok) {
      return {
        id: "telegram",
        name: "Telegram",
        state: "down",
        detail: "getMe failed.",
        lastFour: telegram.botToken.lastFour,
      };
    }

    const appUrl = process.env.NEXT_PUBLIC_APP_URL;
    if (!isPublicWebhookBaseUrl(appUrl)) {
      return {
        id: "telegram",
        name: "Telegram",
        state: "local_only",
        detail: "Token OK; webhook needs public HTTPS NEXT_PUBLIC_APP_URL.",
        lastFour: telegram.botToken.lastFour,
      };
    }

    const expectedWebhook = buildTelegramWebhookUrl(appUrl);
    const infoRes = await fetchWithTimeout(
      `https://api.telegram.org/bot${botToken}/getWebhookInfo`,
      {},
    );
    const infoData = (await infoRes.json()) as {
      ok: boolean;
      result?: { url?: string };
    };

    const registeredUrl = infoData.result?.url?.trim() ?? "";
    if (!infoData.ok || !expectedWebhook || registeredUrl !== expectedWebhook) {
      const expectedHint = expectedWebhook
        ? ` Expected ${expectedWebhook}.`
        : "";
      return {
        id: "telegram",
        name: "Telegram",
        state: "webhook_off",
        detail: registeredUrl
          ? `Webhook URL does not match this deployment.${expectedHint}`
          : `Webhook not registered with Telegram.${expectedHint}`,
        lastFour: telegram.botToken.lastFour,
      };
    }

    return {
      id: "telegram",
      name: "Telegram",
      state: "live",
      detail: `Bot live · webhook verified · chat …${chat.lastFour ?? ""}`,
      lastFour: telegram.botToken.lastFour,
    };
  } catch (err) {
    return {
      id: "telegram",
      name: "Telegram",
      state: "down",
      detail: err instanceof Error ? err.message.slice(0, 120) : "Probe failed",
      lastFour: telegram.botToken.lastFour,
    };
  }
}

async function probeQStash(): Promise<ServiceHealthRow> {
  const upstash = await getUpstashSettingsStatus();
  const appUrl = process.env.NEXT_PUBLIC_APP_URL;

  if (!isPublicWebhookBaseUrl(appUrl)) {
    const hasToken = upstash.qstash_token.source !== "missing";
    return {
      id: "qstash",
      name: "QStash",
      state: hasToken ? "local_only" : "unconfigured",
      detail: hasToken
        ? "Token saved; 15m schedule requires production HTTPS URL."
        : "QStash token not configured.",
      lastFour: upstash.qstash_token.lastFour,
    };
  }

  const resolved = await resolveQStashClient();
  if (!resolved.ok) {
    const hasToken = upstash.qstash_token.source !== "missing";
    return {
      id: "qstash",
      name: "QStash",
      state: "unconfigured",
      detail:
        resolved.reason === "missing_url"
          ? hasToken
            ? "Add regional QStash API URL in Settings → Upstash (token alone hits EU and fails for US tokens)."
            : "Add QStash API URL and token in Settings → Upstash."
          : "Add QStash token in Settings → Upstash.",
      lastFour: upstash.qstash_token.lastFour,
    };
  }

  const destination = buildJarvisCronDestinationUrl(appUrl);
  if (!destination) {
    return {
      id: "qstash",
      name: "QStash",
      state: "down",
      detail: "Invalid NEXT_PUBLIC_APP_URL for cron destination.",
      lastFour: upstash.qstash_token.lastFour,
    };
  }

  const destinationKey = destination.replace(/\/+$/, "");

  try {
    const schedules = await resolved.client.schedules.list();
    const match = schedules.find(
      (row) =>
        row.destination.replace(/\/+$/, "") === destinationKey &&
        row.cron === JARVIS_QSTASH_CRON &&
        !row.isPaused,
    );

    return {
      id: "qstash",
      name: "QStash",
      state: match ? "live" : "down",
      detail: match
        ? `Schedule active every 15m · …${upstash.qstash_token.lastFour ?? ""}`
        : "No active */15 schedule for /api/cron/jarvis.",
      lastFour: upstash.qstash_token.lastFour,
    };
  } catch (err) {
    return {
      id: "qstash",
      name: "QStash",
      state: "down",
      detail:
        err instanceof Error
          ? err.message.slice(0, 120)
          : "Schedule list failed",
      lastFour: upstash.qstash_token.lastFour,
    };
  }
}

async function probeRedis(): Promise<ServiceHealthRow> {
  const upstash = await getUpstashSettingsStatus();
  const { url, token } = await resolveUpstashRedisRestConfig();

  if (!url || !token) {
    return {
      id: "redis",
      name: "Upstash Redis",
      state: "memory_fallback",
      detail: "Using in-memory cooldown map (isolates do not share state).",
      lastFour: upstash.upstash_redis_token.lastFour,
    };
  }

  try {
    const redis = new Redis({ url, token });
    const start = performance.now();
    const pong = await redis.ping();
    const ms = Math.round(performance.now() - start);
    const ok = pong === "PONG" || pong === "pong";
    return {
      id: "redis",
      name: "Upstash Redis",
      state: ok ? "live" : "down",
      detail: ok
        ? `PING ${ms}ms · …${upstash.upstash_redis_token.lastFour ?? ""}`
        : "Unexpected PING response.",
      lastFour: upstash.upstash_redis_token.lastFour,
    };
  } catch (err) {
    return {
      id: "redis",
      name: "Upstash Redis",
      state: "down",
      detail:
        err instanceof Error ? err.message.slice(0, 120) : "Redis probe failed",
      lastFour: upstash.upstash_redis_token.lastFour,
    };
  }
}

function edgeTtsRow(): ServiceHealthRow {
  return {
    id: "edge-tts",
    name: "Edge-TTS",
    state: "keyless",
    detail: "Microsoft Edge speech · no API key required.",
    lastFour: null,
  };
}

async function probeMurf(): Promise<ServiceHealthRow> {
  const integrations = await getIntegrationSettingsStatus();
  const meta = integrations.murf;
  const key = await resolveIntegrationSecret("murf");

  if (!key) {
    return {
      id: "murf",
      name: "Murf Falcon 2.1",
      state: "unconfigured",
      detail: "No API key (using Edge-TTS fallback).",
      lastFour: null,
    };
  }

  try {
    const res = await fetchWithTimeout(
      "https://api.murf.ai/v1/speech/voices?model=falcon-2.1",
      {
        headers: { "api-key": key },
      },
    );
    return {
      id: "murf",
      name: "Murf Falcon 2.1",
      state: res.ok ? "live" : "down",
      detail: res.ok
        ? `Voices endpoint OK · …${meta.lastFour ?? ""}`
        : `Murf probe HTTP ${res.status}`,
      lastFour: meta.lastFour,
    };
  } catch (err) {
    return {
      id: "murf",
      name: "Murf Falcon 2.1",
      state: "down",
      detail:
        err instanceof Error ? err.message.slice(0, 120) : "Probe timed out",
      lastFour: meta.lastFour,
    };
  }
}

async function probeFirecrawl(): Promise<ServiceHealthRow> {
  const integrations = await getIntegrationSettingsStatus();
  const meta = integrations.firecrawl;
  const key = await resolveIntegrationSecret("firecrawl");

  return {
    id: "firecrawl",
    name: "Firecrawl MCP",
    state: key ? "live" : "keyless",
    detail: key
      ? `API key configured · …${meta.lastFour ?? ""}`
      : "Keyless MCP mode (rate-limited without key).",
    lastFour: meta.lastFour,
  };
}

export async function getServiceHealth(options?: {
  force?: boolean;
}): Promise<ServiceHealthSnapshot> {
  const now = Date.now();
  if (!options?.force && cachedSnapshot && now - cachedAt < CACHE_TTL_MS) {
    return cachedSnapshot;
  }

  const [
    groq,
    gemini,
    mistral,
    openrouter,
    telegram,
    qstash,
    redis,
    murf,
    firecrawl,
    browserless,
    places,
  ] = await Promise.all([
    probeOpenAiCompatibleModels("groq"),
    probeOpenAiCompatibleModels("gemini"),
    probeOpenAiCompatibleModels("mistral"),
    probeOpenAiCompatibleModels("openrouter"),
    probeTelegram(),
    probeQStash(),
    probeRedis(),
    probeMurf(),
    probeFirecrawl(),
    probeBrowserless(),
    probePlaces(),
  ]);

  const snapshot: ServiceHealthSnapshot = {
    checkedAt: new Date(),
    services: [
      groq,
      gemini,
      mistral,
      openrouter,
      telegram,
      qstash,
      redis,
      murf,
      firecrawl,
      browserless,
      places,
      edgeTtsRow(),
    ],
  };

  cachedSnapshot = snapshot;
  cachedAt = now;
  return snapshot;
}

/** Clears cached Overview health probes (e.g. after webhook registration). */
export function clearServiceHealthCache(): void {
  cachedSnapshot = null;
  cachedAt = 0;
}

/** @internal test hook */
export function clearServiceHealthCacheForTests(): void {
  clearServiceHealthCache();
}

/** @internal pure classification helpers for unit tests */
export function classifyTelegramProbeResult(input: {
  hasToken: boolean;
  hasChatId: boolean;
  getMeOk: boolean;
  isPublicUrl: boolean;
  webhookMatches: boolean;
}): ServiceHealthState {
  if (!input.hasToken || !input.hasChatId) return "unconfigured";
  if (!input.getMeOk) return "down";
  if (!input.isPublicUrl) return "local_only";
  if (!input.webhookMatches) return "webhook_off";
  return "live";
}

export function classifyQStashProbeResult(input: {
  hasToken: boolean;
  isPublicUrl: boolean;
  scheduleActive: boolean;
}): ServiceHealthState {
  if (!input.isPublicUrl) {
    return input.hasToken ? "local_only" : "unconfigured";
  }
  if (!input.hasToken) return "unconfigured";
  return input.scheduleActive ? "live" : "down";
}

export function classifyRedisProbeResult(input: {
  hasCredentials: boolean;
  pingOk: boolean;
}): ServiceHealthState {
  if (!input.hasCredentials) return "memory_fallback";
  return input.pingOk ? "live" : "down";
}
