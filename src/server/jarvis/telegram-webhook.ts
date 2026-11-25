/**
 * @file telegram-webhook.ts
 * @description Inbound Telegram Webhook request processor for JARVIS.
 *              Validates X-Telegram-Bot-Api-Secret-Token and chat allowlist using
 *              database-first encrypted secrets (falling back to env).
 *
 * @responsibilities
 * - Verify X-Telegram-Bot-Api-Secret-Token with constant-time comparison against DB -> env secret.
 * - Enforce chat ID isolation against DB -> env allowlist.
 * - Transcribe inbound voice notes via Groq Whisper and dispatch text through handleTestChatSubmission.
 * - Support injectable Prisma client for database-free unit testing.
 *
 * @dependencies
 * - node:crypto: Constant-time secret comparison
 * - next/server: NextResponse
 * - src/server/jarvis/provider-secret-service.ts: Secret resolution
 * - src/server/jarvis/chat-service.ts: Shared tool loop & message persistence
 * - src/server/jarvis/telegram-service.ts: Outbound message & voice helpers
 * - src/server/jarvis/voice-service.ts: Whisper & Edge-TTS
 *
 * @usedBy
 * - src/app/api/telegram/webhook/route.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { handleTestChatSubmission } from "./chat-service";
import {
  type OptionalProviderPrismaClient,
  resolveTelegramSecret,
} from "./provider-secret-service";
import {
  downloadTelegramFile,
  sendTelegramMessage,
  sendTelegramVoice,
} from "./telegram-service";
import { synthesizeSpeech, transcribeAudio } from "./voice-service";

export function isMatchingSecret(
  provided: string | null,
  expected: string | null,
): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function handleTelegramWebhookRequest(
  req: Request,
  options?: {
    prisma?: OptionalProviderPrismaClient;
  },
): Promise<NextResponse> {
  // 1. Guard: Validate Secret Token Header (DB first, then env fallback)
  const secretHeader = req.headers.get("x-telegram-bot-api-secret-token");
  const expectedSecret = await resolveTelegramSecret(
    "telegram_webhook",
    options?.prisma,
  );

  if (!isMatchingSecret(secretHeader, expectedSecret)) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  // 2. Parse Telegram Update Payload
  let update: {
    message?: {
      chat?: { id: number | string };
      from?: { id: number | string; first_name?: string };
      text?: string;
      voice?: { file_id: string; duration?: number };
      audio?: { file_id: string };
    };
  };

  try {
    update = (await req.json()) as typeof update;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON" },
      { status: 400 },
    );
  }

  const message = update.message;
  if (!message || !message.chat) {
    return NextResponse.json({ ok: true, ignored: true });
  }

  const incomingChatId = String(message.chat.id);
  const allowedChatId = await resolveTelegramSecret(
    "telegram_chat",
    options?.prisma,
  );

  // 3. Guard: Verify Chat ID belongs to Divyesh
  if (!allowedChatId || incomingChatId !== allowedChatId) {
    return NextResponse.json({ ok: true, ignored: "unauthorized_chat_id" });
  }

  let userText = (message.text || "").trim();
  let isInboundVoice = false;

  // 4. Voice Note Transcription via Groq Whisper
  if (message.voice?.file_id || message.audio?.file_id) {
    isInboundVoice = true;
    const fileId = message.voice?.file_id || message.audio?.file_id;

    try {
      const audioBuffer = await downloadTelegramFile(fileId!, options?.prisma);
      userText = await transcribeAudio(audioBuffer, "voice_note.oga");
    } catch (err) {
      console.error("[Telegram Webhook] Voice transcription error:", err);
      await sendTelegramMessage(
        incomingChatId,
        "⚠️ Failed to process voice note. Please try again or type your message.",
        options?.prisma,
      );
      return NextResponse.json({ ok: true });
    }
  }

  if (!userText) {
    return NextResponse.json({ ok: true, ignored: "empty_content" });
  }

  const wantsVoiceReply =
    isInboundVoice ||
    /\b(voice reply|speak to me|send voice|voice note|reply with voice|send audio)\b/i.test(
      userText,
    );

  try {
    // 5. Execute Existing Tool Loop & Message Recording (shared with /admin/jarvis)
    const result = await handleTestChatSubmission(userText);
    const replyText = result.reply;

    // 6. Send Text Reply
    await sendTelegramMessage(incomingChatId, replyText, options?.prisma);

    // 7. If Voice Note was received or voice was requested, send Edge-TTS voice message
    if (wantsVoiceReply) {
      try {
        const audioBuffer = await synthesizeSpeech(replyText);
        await sendTelegramVoice(
          incomingChatId,
          audioBuffer,
          undefined,
          options?.prisma,
        );
      } catch (voiceErr) {
        console.warn("[Telegram Webhook] Voice synthesis failed:", voiceErr);
      }
    }

    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    console.error("[Telegram Webhook] Processing error:", err);
    const errorMessage =
      err instanceof Error ? err.message : "Internal system error occurred.";
    await sendTelegramMessage(
      incomingChatId,
      `⚠️ Error executing request: ${errorMessage}`,
      options?.prisma,
    );
    return NextResponse.json({ ok: true });
  }
}
