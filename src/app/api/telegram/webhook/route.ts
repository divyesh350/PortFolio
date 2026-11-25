/**
 * @file route.ts
 * @description Inbound Telegram Webhook route for JARVIS.
 *              Delegates verification, transcription, tool execution, and reply dispatch
 *              to src/server/jarvis/telegram-webhook.ts.
 *
 * @responsibilities
 * - Expose Next.js POST handler for Telegram webhook callbacks.
 *
 * @dependencies
 * - src/server/jarvis/telegram-webhook.ts
 *
 * @usedBy
 * - Telegram Bot webhook triggers
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { NextRequest } from "next/server";
import { handleTelegramWebhookRequest } from "@/server/jarvis/telegram-webhook";

export const maxDuration = 60; // Allow sufficient serverless execution for Whisper + Tool loop + TTS

export async function POST(req: NextRequest) {
  return handleTelegramWebhookRequest(req);
}
