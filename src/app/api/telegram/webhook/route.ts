/**
 * @file route.ts
 * @description Inbound Telegram Webhook handler for JARVIS.
 *              Validates X-Telegram-Bot-Api-Secret-Token, enforces MY_TELEGRAM_CHAT_ID isolation,
 *              transcribes incoming voice notes with Groq Whisper, routes user queries
 *              through the existing bounded tool loop, and replies with text and Edge-TTS audio.
 *
 * @responsibilities
 * - Verify X-Telegram-Bot-Api-Secret-Token against TELEGRAM_WEBHOOK_SECRET.
 * - Authorize only MY_TELEGRAM_CHAT_ID (ignoring other users with 200 OK).
 * - Download and transcribe audio voice notes using Groq Whisper.
 * - Execute conversational tool loop via handleTestChatSubmission (shared with command center).
 * - Return text reply and optional Edge-TTS voice note.
 *
 * @dependencies
 * - src/server/jarvis/chat-service.ts: Shared tool loop & message persistence
 * - src/server/jarvis/telegram-service.ts: Bot communication
 * - src/server/jarvis/voice-service.ts: Whisper & Edge-TTS
 *
 * @usedBy
 * - Telegram Bot webhook triggers
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { NextRequest, NextResponse } from "next/server";
import { handleTestChatSubmission } from "@/server/jarvis/chat-service";
import {
  downloadTelegramFile,
  sendTelegramMessage,
  sendTelegramVoice,
} from "@/server/jarvis/telegram-service";
import {
  synthesizeSpeech,
  transcribeAudio,
} from "@/server/jarvis/voice-service";

export const maxDuration = 60; // Allow sufficient serverless execution for Whisper + Tool loop + TTS

export async function POST(req: NextRequest) {
  // 1. Guard: Validate Secret Token Header
  const secretHeader = req.headers.get("x-telegram-bot-api-secret-token");
  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;

  if (!expectedSecret || secretHeader !== expectedSecret) {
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
    update = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON" },
      { status: 400 },
    );
  }

  const message = update.message;
  if (!message || !message.chat) {
    // Non-message updates (e.g. edited message, channel post, callback query)
    return NextResponse.json({ ok: true, ignored: true });
  }

  const incomingChatId = String(message.chat.id);
  const allowedChatId = process.env.MY_TELEGRAM_CHAT_ID?.trim();

  // 3. Guard: Verify Chat ID belongs to Divyesh
  if (!allowedChatId || incomingChatId !== allowedChatId) {
    // Return 200 and silently ignore unauthorized senders
    return NextResponse.json({ ok: true, ignored: "unauthorized_chat_id" });
  }

  let userText = (message.text || "").trim();
  let isInboundVoice = false;

  // 4. Voice Note Transcription via Groq Whisper
  if (message.voice?.file_id || message.audio?.file_id) {
    isInboundVoice = true;
    const fileId = message.voice?.file_id || message.audio?.file_id;

    try {
      const audioBuffer = await downloadTelegramFile(fileId!);
      userText = await transcribeAudio(audioBuffer, "voice_note.oga");
    } catch (err) {
      console.error("[Telegram Webhook] Voice transcription error:", err);
      await sendTelegramMessage(
        incomingChatId,
        "⚠️ Failed to process voice note. Please try again or type your message.",
      );
      return NextResponse.json({ ok: true });
    }
  }

  if (!userText) {
    return NextResponse.json({ ok: true, ignored: "empty_content" });
  }

  // Check if user explicitly asked for a voice reply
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
    await sendTelegramMessage(incomingChatId, replyText);

    // 7. If Voice Note was received or voice was requested, send Edge-TTS voice message
    if (wantsVoiceReply) {
      try {
        const audioBuffer = await synthesizeSpeech(replyText);
        await sendTelegramVoice(incomingChatId, audioBuffer);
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
    );
    return NextResponse.json({ ok: true });
  }
}
