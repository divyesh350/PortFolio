/**
 * @file telegram-service.ts
 * @description Outbound and inbound Telegram Bot API client for JARVIS.
 *              Resolves bot token and webhook secret from encrypted DB rows (falling back to env),
 *              sends text messages (with optional inline keyboard buttons) and voice notes,
 *              answers callback queries, downloads attachments, and registers webhooks.
 *
 * @responsibilities
 * - Resolve bot token from encrypted database storage with environment fallback.
 * - Send markdown / plain-text messages with optional inline_keyboard buttons.
 * - Answer callback_query interactions and clear resolved inline keyboards.
 * - Send synthesized MP3 voice messages via sendVoice.
 * - Download voice audio attachments via getFile and bot file download URL.
 * - Register Telegram webhook (message + callback_query) on public HTTPS deployments.
 *
 * @dependencies
 * - native fetch & FormData
 * - src/server/jarvis/provider-secret-service.ts: Encrypted secret resolution
 *
 * @usedBy
 * - src/server/jarvis/telegram-webhook.ts
 * - src/server/jarvis/briefing-dispatcher.ts
 * - src/server/actions/settings.actions.ts
 * - scripts/set-telegram-webhook.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import {
  formatOutboundMessage,
  stripInternalIds,
  stripMarkupToPlainText,
  stripTelegramHtmlToPlainText,
} from "./formatters/outbound-formatter";
import {
  type OptionalProviderPrismaClient,
  resolveTelegramConfig,
  resolveTelegramSecret,
} from "./provider-secret-service";
import { recordApiUsage } from "./usage-log";

export interface TelegramInlineButton {
  text: string;
  callback_data: string;
}

export interface TelegramUrlButton {
  text: string;
  url: string;
}

export type TelegramKeyboardButton = TelegramInlineButton | TelegramUrlButton;

export interface TelegramReplyMarkup {
  inline_keyboard: TelegramInlineButton[][];
}

export interface TelegramFlexibleReplyMarkup {
  inline_keyboard: TelegramKeyboardButton[][];
}

async function getBotToken(
  client?: OptionalProviderPrismaClient,
): Promise<string | null> {
  return resolveTelegramSecret("telegram_bot", client);
}

/**
 * Returns true only when appUrl is a valid public HTTPS origin (not localhost / loopback).
 */
export function isPublicWebhookBaseUrl(appUrl?: string | null): boolean {
  const trimmed = appUrl?.trim();
  if (!trimmed) return false;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return false;
    }

    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host === "[::1]" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local")
    ) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

/**
 * Builds the canonical Telegram webhook target URL from NEXT_PUBLIC_APP_URL.
 */
export function buildTelegramWebhookUrl(appUrl?: string | null): string | null {
  const trimmed = appUrl?.trim();
  if (!trimmed) return null;

  try {
    new URL(trimmed);
    return `${trimmed.replace(/\/+$/, "")}/api/telegram/webhook`;
  } catch {
    return null;
  }
}

export interface WebhookRegistrationResult {
  attempted: boolean;
  registered: boolean;
  reason?: "localhost" | "missing_pair" | "telegram_error" | "network_error";
  webhookUrl?: string;
  message: string;
}

/**
 * Registers the Telegram bot webhook at `${NEXT_PUBLIC_APP_URL}/api/telegram/webhook`.
 * On localhost or non-HTTPS origins, skips external network calls and reports the reason clearly.
 */
export async function registerTelegramWebhook(options?: {
  appUrl?: string | null;
  botToken?: string | null;
  webhookSecret?: string | null;
  client?: OptionalProviderPrismaClient;
  fetchImpl?: typeof fetch;
}): Promise<WebhookRegistrationResult> {
  const appUrl = options?.appUrl ?? process.env.NEXT_PUBLIC_APP_URL;

  if (!isPublicWebhookBaseUrl(appUrl)) {
    return {
      attempted: false,
      registered: false,
      reason: "localhost",
      message:
        "Credentials saved. Webhook was not registered because NEXT_PUBLIC_APP_URL is localhost or not a public HTTPS URL.",
    };
  }

  let botToken = options?.botToken ?? null;
  let webhookSecret = options?.webhookSecret ?? null;

  if (!botToken || !webhookSecret) {
    const config = await resolveTelegramConfig(options?.client);
    botToken = botToken ?? config.botToken;
    webhookSecret = webhookSecret ?? config.webhookSecret;
  }

  if (!botToken || !webhookSecret) {
    return {
      attempted: false,
      registered: false,
      reason: "missing_pair",
      message:
        "Credentials saved. Add both Bot Token and Webhook Secret to register the Telegram webhook.",
    };
  }

  const webhookUrl = buildTelegramWebhookUrl(appUrl)!;
  const fetchFn = options?.fetchImpl ?? fetch;

  try {
    const res = await fetchFn(
      `https://api.telegram.org/bot${botToken}/setWebhook`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: webhookUrl,
          secret_token: webhookSecret,
          allowed_updates: ["message", "callback_query"],
          drop_pending_updates: false,
        }),
      },
    );

    const data = (await res.json()) as {
      ok: boolean;
      description?: string;
    };

    if (!res.ok || !data.ok) {
      return {
        attempted: true,
        registered: false,
        reason: "telegram_error",
        webhookUrl,
        message: `Credentials saved, but Telegram setWebhook failed: ${data.description || `HTTP ${res.status}`}.`,
      };
    }

    return {
      attempted: true,
      registered: true,
      webhookUrl,
      message: `Credentials saved and Telegram webhook registered at ${webhookUrl}.`,
    };
  } catch (err) {
    return {
      attempted: true,
      registered: false,
      reason: "network_error",
      webhookUrl,
      message: `Credentials saved, but Telegram setWebhook request failed: ${err instanceof Error ? err.message : "Network error"}.`,
    };
  }
}

/**
 * Sends a text message to a specified Telegram chat, with optional inline keyboard buttons.
 * Scrubs internal IDs and sends Telegram HTML first, falling back to clean plain text if parsing fails.
 */
export async function sendTelegramMessage(
  chatId: string | number,
  text: string,
  client?: OptionalProviderPrismaClient,
  options?: {
    replyMarkup?: TelegramReplyMarkup | TelegramFlexibleReplyMarkup;
    fetchImpl?: typeof fetch;
  },
): Promise<{ ok: boolean; messageId?: number; error?: string }> {
  const startTime = performance.now();

  const formattedHtml = formatOutboundMessage(text, "telegram").trim();
  const scrubbedPlain = stripInternalIds(text).trim();
  const htmlText = formattedHtml || scrubbedPlain;
  const plainFallbackText =
    stripTelegramHtmlToPlainText(htmlText).trim() || scrubbedPlain;

  if (!htmlText || !plainFallbackText) {
    recordApiUsage({
      surface: "telegram",
      operation: "send_message",
      provider: "telegram",
      model: "sendMessage",
      latencyMs: 0,
      statusCode: 400,
      errorMessage: "empty_message_text",
    });
    throw new Error("Telegram sendMessage failed: message text is empty.");
  }

  const token = await getBotToken(client);
  if (!token) {
    console.warn(
      "[TelegramService] Telegram bot token not configured; skipping sendMessage.",
    );
    recordApiUsage({
      surface: "telegram",
      operation: "send_message",
      provider: "telegram",
      model: "sendMessage",
      latencyMs: 0,
      statusCode: 0,
      errorMessage: "missing_token",
    });
    return { ok: false, error: "missing_token" };
  }
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const fetchFn = options?.fetchImpl ?? fetch;

  const extraPayload = options?.replyMarkup
    ? { reply_markup: options.replyMarkup }
    : {};

  // First try with sanitized Telegram HTML
  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: htmlText,
        parse_mode: "HTML",
        ...extraPayload,
      }),
    });

    const data = (await res.json()) as {
      ok: boolean;
      result?: { message_id: number };
    };
    if (data.ok) {
      recordApiUsage({
        surface: "telegram",
        operation: "send_message",
        provider: "telegram",
        model: "sendMessage",
        latencyMs: Math.round(performance.now() - startTime),
        statusCode: 200,
      });
      return { ok: true, messageId: data.result?.message_id };
    }
  } catch {
    // ignore and fallback
  }

  // Fallback to clean plain text without parse_mode or raw **
  const fallbackRes = await fetchFn(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: plainFallbackText,
      ...extraPayload,
    }),
  });

  const fallbackData = (await fallbackRes.json()) as {
    ok: boolean;
    result?: { message_id: number };
    description?: string;
  };

  const latencyMs = Math.round(performance.now() - startTime);

  if (!fallbackData.ok) {
    recordApiUsage({
      surface: "telegram",
      operation: "send_message",
      provider: "telegram",
      model: "sendMessage",
      latencyMs,
      statusCode: fallbackRes.status || 500,
      errorMessage: "SEND_FAILED",
    });
    throw new Error(
      `Telegram sendMessage failed: ${fallbackData.description || "Unknown error"}`,
    );
  }

  recordApiUsage({
    surface: "telegram",
    operation: "send_message",
    provider: "telegram",
    model: "sendMessage",
    latencyMs,
    statusCode: 200,
  });

  return { ok: true, messageId: fallbackData.result?.message_id };
}

/**
 * Answers a Telegram callback_query so the inline button spinner clears immediately.
 */
export async function answerTelegramCallbackQuery(
  callbackQueryId: string,
  text?: string,
  client?: OptionalProviderPrismaClient,
  options?: {
    showAlert?: boolean;
    fetchImpl?: typeof fetch;
  },
): Promise<{ ok: boolean; error?: string }> {
  const token = await getBotToken(client);
  if (!token) {
    return { ok: false, error: "missing_token" };
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const res = await fetchFn(
    `https://api.telegram.org/bot${token}/answerCallbackQuery`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        callback_query_id: callbackQueryId,
        ...(text ? { text: text.slice(0, 200) } : {}),
        ...(options?.showAlert ? { show_alert: true } : {}),
      }),
    },
  );

  const data = (await res.json()) as { ok: boolean; description?: string };
  if (!res.ok || !data.ok) {
    return {
      ok: false,
      error: data.description || `HTTP ${res.status}`,
    };
  }
  return { ok: true };
}

/**
 * Updates or clears inline keyboard markup on an existing Telegram message.
 */
export async function editTelegramMessageReplyMarkup(
  chatId: string | number,
  messageId: number,
  replyMarkup?: TelegramReplyMarkup | TelegramFlexibleReplyMarkup,
  client?: OptionalProviderPrismaClient,
  options?: {
    fetchImpl?: typeof fetch;
  },
): Promise<{ ok: boolean }> {
  const token = await getBotToken(client);
  if (!token) return { ok: false };

  const fetchFn = options?.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(
      `https://api.telegram.org/bot${token}/editMessageReplyMarkup`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          message_id: messageId,
          reply_markup: replyMarkup ?? { inline_keyboard: [] },
        }),
      },
    );
    const data = (await res.json()) as { ok: boolean };
    return { ok: Boolean(res.ok && data.ok) };
  } catch {
    return { ok: false };
  }
}

/**
 * Sends an audio voice note to a specified Telegram chat.
 */
export async function sendTelegramVoice(
  chatId: string | number,
  audioBuffer: Buffer,
  caption?: string,
  client?: OptionalProviderPrismaClient,
  options?: {
    fetchImpl?: typeof fetch;
  },
): Promise<{ ok: boolean; messageId?: number; error?: string }> {
  const startTime = performance.now();
  const token = await getBotToken(client);
  if (!token) {
    console.warn(
      "[TelegramService] Telegram bot token not configured; skipping sendVoice.",
    );
    recordApiUsage({
      surface: "telegram",
      operation: "send_voice",
      provider: "telegram",
      model: "sendVoice",
      latencyMs: 0,
      statusCode: 0,
      errorMessage: "missing_token",
    });
    return { ok: false, error: "missing_token" };
  }
  const url = `https://api.telegram.org/bot${token}/sendVoice`;
  const fetchFn = options?.fetchImpl ?? fetch;

  const formData = new FormData();
  formData.append("chat_id", String(chatId));

  const audioBlob = new Blob([new Uint8Array(audioBuffer)], {
    type: "audio/mpeg",
  });
  formData.append("voice", audioBlob, "jarvis_voice.mp3");

  if (caption) {
    const cleanCaption = stripMarkupToPlainText(caption, {
      preserveNewlines: true,
    }).slice(0, 1024);
    if (cleanCaption) {
      formData.append("caption", cleanCaption);
    }
  }

  const res = await fetchFn(url, {
    method: "POST",
    body: formData,
  });

  const data = (await res.json()) as {
    ok: boolean;
    result?: { message_id: number };
    description?: string;
  };

  const latencyMs = Math.round(performance.now() - startTime);

  if (!data.ok) {
    recordApiUsage({
      surface: "telegram",
      operation: "send_voice",
      provider: "telegram",
      model: "sendVoice",
      latencyMs,
      statusCode: res.status || 500,
      errorMessage: "SEND_FAILED",
    });
    throw new Error(
      `Telegram sendVoice failed: ${data.description || "Unknown error"}`,
    );
  }

  recordApiUsage({
    surface: "telegram",
    operation: "send_voice",
    provider: "telegram",
    model: "sendVoice",
    latencyMs,
    statusCode: 200,
  });

  return { ok: true, messageId: data.result?.message_id };
}

/**
 * Downloads a file attachment (such as an audio voice note) from Telegram servers.
 */
export async function downloadTelegramFile(
  fileId: string,
  client?: OptionalProviderPrismaClient,
): Promise<Buffer> {
  const token = await getBotToken(client);
  if (!token) {
    throw new Error(
      "Telegram bot token is not configured in database or environment.",
    );
  }

  // 1. Resolve file path from fileId
  const getFileUrl = `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`;
  const getFileRes = await fetch(getFileUrl);
  const getFileData = (await getFileRes.json()) as {
    ok: boolean;
    result?: { file_path: string };
    description?: string;
  };

  if (!getFileData.ok || !getFileData.result?.file_path) {
    throw new Error(
      `Failed to resolve Telegram file path: ${getFileData.description || "Missing file_path"}`,
    );
  }

  const filePath = getFileData.result.file_path;

  // 2. Download the binary stream
  const downloadUrl = `https://api.telegram.org/file/bot${token}/${filePath}`;
  const downloadRes = await fetch(downloadUrl);

  if (!downloadRes.ok) {
    throw new Error(
      `Failed to download file from Telegram (${downloadRes.status}): ${downloadUrl}`,
    );
  }

  const arrayBuffer = await downloadRes.arrayBuffer();
  return Buffer.from(arrayBuffer);
}
