/**
 * @file telegram-webhook.ts
 * @description Inbound Telegram Webhook request processor for JARVIS.
 *              Validates X-Telegram-Bot-Api-Secret-Token and chat allowlist using
 *              database-first encrypted secrets (falling back to env).
 *              Handles text messages, voice notes, and callback_query button presses
 *              for proposals (Approve/Skip) and askUser choices.
 *
 * @responsibilities
 * - Verify X-Telegram-Bot-Api-Secret-Token with constant-time comparison against DB -> env secret.
 * - Enforce chat ID isolation against DB -> env allowlist for both messages and callback_query.
 * - Handle callback_query for prop:approve:<id>, prop:reject:<id>, and opt:<messageId>:<idx>.
 * - Send askUser option buttons and createdProposals Approve/Skip buttons to Telegram.
 * - Transcribe inbound voice notes via Groq Whisper and dispatch text through chat-service.
 * - Support injectable dependencies for database-free unit testing.
 *
 * @dependencies
 * - node:crypto: Constant-time secret comparison
 * - next/server: NextResponse
 * - src/server/jarvis/provider-secret-service.ts: Secret resolution
 * - src/server/jarvis/chat-service.ts: Shared tool loop & message persistence
 * - src/server/jarvis/proposal-repository.ts: Proposal approve/reject
 * - src/server/jarvis/telegram-service.ts: Outbound messages, inline buttons & callbacks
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
import { getPrisma } from "@/server/db/prisma";
import { validateCareerPageUrl } from "./jobs/domain-policy";
import {
  formatOutboundMessage,
  stripInternalIds,
} from "./formatters/outbound-formatter";
import { buildPendingProposalCard } from "./formatters/telegram-templates";
import {
  type ChatCompletionResponse,
  getChatMessageById,
  handleTestChatSubmission,
  markQuestionMessageAnswered,
} from "./chat-service";
import {
  approveProposal,
  type ProposalPrismaClient,
  rejectProposal,
} from "./proposal-repository";
import {
  type OptionalProviderPrismaClient,
  resolveTelegramSecret,
} from "./provider-secret-service";
import {
  answerTelegramCallbackQuery,
  downloadTelegramFile,
  editTelegramMessageReplyMarkup,
  sendTelegramMessage,
  sendTelegramVoice,
  type TelegramReplyMarkup,
} from "./telegram-service";
import {
  sanitizeForSpeech,
  synthesizeSelectedSpeech,
  transcribeAudio,
} from "./voice-service";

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

export function buildQuestionReplyMarkup(
  messageId: string,
  options: string[],
): TelegramReplyMarkup {
  return {
    inline_keyboard: options.map((label, idx) => [
      {
        text: label,
        callback_data: `opt:${messageId}:${idx}`,
      },
    ]),
  };
}

export function buildProposalReplyMarkup(
  proposalId: string,
  labels: { approve?: string; skip?: string } = {},
): TelegramReplyMarkup {
  return {
    inline_keyboard: [
      [
        {
          text: labels.approve ?? "Approve",
          callback_data: `prop:approve:${proposalId}`,
        },
        {
          text: labels.skip ?? "Skip",
          callback_data: `prop:reject:${proposalId}`,
        },
      ],
    ],
  };
}

/**
 * Builds a non-empty plain fallback sentence when the model reply is blank.
 */
export function resolveTelegramReplyText(
  result: ChatCompletionResponse,
): string {
  const formatted = formatOutboundMessage(
    result.reply ?? "",
    "telegram",
  ).trim();
  if (formatted) {
    return result.reply;
  }

  const failedTool = [...(result.executedTools ?? [])]
    .reverse()
    .find(
      (t) =>
        t.result &&
        typeof t.result === "object" &&
        typeof (t.result as { error?: unknown }).error === "string" &&
        (t.result as { error: string }).error.trim().length > 0,
    );

  if (failedTool) {
    const rawError = (failedTool.result as { error: string }).error;
    const cleanError = stripInternalIds(rawError).replace(/\s+/g, " ").trim();
    if (cleanError) {
      return /[.!?]$/.test(cleanError) ? cleanError : `${cleanError}.`;
    }
  }

  return "I did not save that task.";
}

export async function dispatchChatResponseToTelegram(
  chatId: string,
  result: ChatCompletionResponse,
  options?: {
    prisma?: OptionalProviderPrismaClient;
    fetchImpl?: typeof fetch;
    wantsVoiceReply?: boolean;
    synthesizeVoiceFn?: typeof synthesizeSelectedSpeech;
    sendVoiceFn?: typeof sendTelegramVoice;
  },
): Promise<void> {
  const replyMarkup = result.pendingQuestion
    ? buildQuestionReplyMarkup(
        result.pendingQuestion.messageId,
        result.pendingQuestion.options,
      )
    : undefined;

  const replyText = resolveTelegramReplyText(result);

  await sendTelegramMessage(chatId, replyText, options?.prisma, {
    replyMarkup,
    fetchImpl: options?.fetchImpl,
  });

  if (result.createdProposals && result.createdProposals.length > 0) {
    for (const proposal of result.createdProposals) {
      await sendTelegramMessage(
        chatId,
        buildPendingProposalCard({
          kind: proposal.kind,
          summary: proposal.summary,
        }),
        options?.prisma,
        {
          replyMarkup: buildProposalReplyMarkup(proposal.id),
          fetchImpl: options?.fetchImpl,
        },
      );
    }
  }

  if (options?.wantsVoiceReply) {
    try {
      const synthesizeFn =
        options.synthesizeVoiceFn ?? synthesizeSelectedSpeech;
      const sendVoiceFn = options.sendVoiceFn ?? sendTelegramVoice;
      const synthesized = await synthesizeFn(replyText, {
        prisma: options.prisma,
        fetchImpl: options.fetchImpl,
        channel: "telegram",
      });
      const caption = sanitizeForSpeech(replyText, 180) || undefined;
      await sendVoiceFn(chatId, synthesized.buffer, caption, options?.prisma);
    } catch (voiceErr) {
      console.warn("[Telegram Webhook] Voice synthesis failed:", voiceErr);
    }
  }
}

export interface TelegramWebhookOptions {
  prisma?: OptionalProviderPrismaClient & Partial<ProposalPrismaClient>;
  fetchImpl?: typeof fetch;
  submitChatFn?: typeof handleTestChatSubmission;
  getMessageByIdFn?: typeof getChatMessageById;
  markAnsweredFn?: typeof markQuestionMessageAnswered;
  approveProposalFn?: typeof approveProposal;
  rejectProposalFn?: typeof rejectProposal;
  synthesizeVoiceFn?: typeof synthesizeSelectedSpeech;
  sendVoiceFn?: typeof sendTelegramVoice;
}

export async function handleTelegramWebhookRequest(
  req: Request,
  options?: TelegramWebhookOptions,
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
      voice?: { file_id: string; duration?: number; mime_type?: string };
      audio?: { file_id: string; mime_type?: string; file_name?: string };
    };
    callback_query?: {
      id: string;
      from?: { id: number | string; first_name?: string };
      message?: {
        message_id?: number;
        chat?: { id: number | string };
      };
      data?: string;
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

  const allowedChatId = await resolveTelegramSecret(
    "telegram_chat",
    options?.prisma,
  );

  // 3. Handle callback_query (Approve / Skip proposals & askUser option taps)
  if (update.callback_query) {
    const cb = update.callback_query;
    const cbChatId =
      cb.message?.chat?.id != null ? String(cb.message.chat.id) : null;

    if (!allowedChatId || !cbChatId || cbChatId !== allowedChatId) {
      return NextResponse.json({ ok: true, ignored: "unauthorized_chat_id" });
    }

    const proposalClient =
      options?.prisma && "jarvisProposal" in options.prisma
        ? (options.prisma as ProposalPrismaClient)
        : undefined;
    const approveFn = options?.approveProposalFn ?? approveProposal;
    const rejectFn = options?.rejectProposalFn ?? rejectProposal;
    const getMsgFn = options?.getMessageByIdFn ?? getChatMessageById;
    const markAnsweredFn =
      options?.markAnsweredFn ?? markQuestionMessageAnswered;
    const submitChatFn = options?.submitChatFn ?? handleTestChatSubmission;

    const data = (cb.data || "").trim();

    if (data.startsWith("prop:approve:")) {
      const proposalId = data.slice("prop:approve:".length).trim();
      const res = await approveFn(proposalId, { prisma: proposalClient });
      await answerTelegramCallbackQuery(
        cb.id,
        res.ok ? "Approved" : res.message,
        options?.prisma,
        { fetchImpl: options?.fetchImpl },
      );

      if (cb.message?.message_id) {
        await editTelegramMessageReplyMarkup(
          cbChatId,
          cb.message.message_id,
          undefined,
          options?.prisma,
          { fetchImpl: options?.fetchImpl },
        );
      }

      if (res.ok) {
        await sendTelegramMessage(
          cbChatId,
          `✅ ${res.message}`,
          options?.prisma,
          { fetchImpl: options?.fetchImpl },
        );
      }

      return NextResponse.json({
        ok: true,
        callback: "approve",
        status: res.status,
      });
    }

    if (data.startsWith("prop:reject:")) {
      const proposalId = data.slice("prop:reject:".length).trim();
      const res = await rejectFn(proposalId, { prisma: proposalClient });
      await answerTelegramCallbackQuery(
        cb.id,
        res.ok ? "Skipped" : res.message,
        options?.prisma,
        { fetchImpl: options?.fetchImpl },
      );

      if (cb.message?.message_id) {
        await editTelegramMessageReplyMarkup(
          cbChatId,
          cb.message.message_id,
          undefined,
          options?.prisma,
          { fetchImpl: options?.fetchImpl },
        );
      }

      if (res.ok) {
        await sendTelegramMessage(
          cbChatId,
          `⏭️ ${res.message}`,
          options?.prisma,
          { fetchImpl: options?.fetchImpl },
        );
      }

      return NextResponse.json({
        ok: true,
        callback: "reject",
        status: res.status,
      });
    }

    if (data.startsWith("job:approve:") || data.startsWith("job:skip:")) {
      const isApprove = data.startsWith("job:approve:");
      const jobId = data
        .slice(isApprove ? "job:approve:".length : "job:skip:".length)
        .trim();

      try {
        const prisma = (options?.prisma ?? getPrisma()) as ReturnType<
          typeof getPrisma
        >;
        const job = await prisma.jobApplication.findUnique({
          where: { id: jobId },
        });
        if (!job) {
          await answerTelegramCallbackQuery(
            cb.id,
            "Job application not found.",
            options?.prisma,
            { fetchImpl: options?.fetchImpl },
          );
          return NextResponse.json({ ok: true, callback: "job_not_found" });
        }

        if (isApprove) {
          const check = job.sourceUrl
            ? validateCareerPageUrl(job.sourceUrl)
            : { allowed: false, reason: "Missing career URL" };
          if (!check.allowed) {
            await answerTelegramCallbackQuery(
              cb.id,
              `Blocked URL: ${check.reason ?? "Invalid"}`,
              options?.prisma,
              { fetchImpl: options?.fetchImpl },
            );
            return NextResponse.json({ ok: true, callback: "job_blocked" });
          }

          await prisma.jobApplication.update({
            where: { id: jobId },
            data: { applyStatus: "approved_to_apply" },
          });
          await answerTelegramCallbackQuery(
            cb.id,
            `Queued ${job.company} for MacBook Auto-Apply Runner`,
            options?.prisma,
            { fetchImpl: options?.fetchImpl },
          );
        } else {
          await prisma.jobApplication.update({
            where: { id: jobId },
            data: { status: "rejected", applyStatus: "manual" },
          });
          await answerTelegramCallbackQuery(
            cb.id,
            `Skipped ${job.company}`,
            options?.prisma,
            { fetchImpl: options?.fetchImpl },
          );
        }

        if (cb.message?.message_id) {
          await editTelegramMessageReplyMarkup(
            cbChatId,
            cb.message.message_id,
            undefined,
            options?.prisma,
            { fetchImpl: options?.fetchImpl },
          );
        }
        return NextResponse.json({
          ok: true,
          callback: isApprove ? "job_approve" : "job_skip",
          jobId,
        });
      } catch (err) {
        console.warn("[Telegram Webhook] Job callback failed:", err);
      }
    }

    if (data.startsWith("opt:")) {
      const parts = data.split(":");
      const messageId = parts[1];
      const optionIdx = Number.parseInt(parts[2] ?? "", 10);

      const msg = messageId ? await getMsgFn(messageId) : null;
      const question = msg?.metadata?.question;
      const selectedLabel =
        question &&
        !question.answeredAt &&
        Number.isInteger(optionIdx) &&
        optionIdx >= 0 &&
        optionIdx < question.options.length
          ? question.options[optionIdx]
          : null;

      if (!selectedLabel) {
        await answerTelegramCallbackQuery(
          cb.id,
          "This question was already answered or expired.",
          options?.prisma,
          { fetchImpl: options?.fetchImpl },
        );
        return NextResponse.json({
          ok: true,
          ignored: "stale_question_callback",
        });
      }

      await markAnsweredFn(messageId);
      await answerTelegramCallbackQuery(
        cb.id,
        `Selected: ${selectedLabel}`,
        options?.prisma,
        { fetchImpl: options?.fetchImpl },
      );

      if (cb.message?.message_id) {
        await editTelegramMessageReplyMarkup(
          cbChatId,
          cb.message.message_id,
          undefined,
          options?.prisma,
          { fetchImpl: options?.fetchImpl },
        );
      }

      const result = await submitChatFn(selectedLabel);
      await dispatchChatResponseToTelegram(cbChatId, result, {
        prisma: options?.prisma,
        fetchImpl: options?.fetchImpl,
      });

      return NextResponse.json({
        ok: true,
        callback: "option",
        selected: selectedLabel,
      });
    }

    await answerTelegramCallbackQuery(
      cb.id,
      "Unknown action",
      options?.prisma,
      {
        fetchImpl: options?.fetchImpl,
      },
    );
    return NextResponse.json({ ok: true, ignored: "unknown_callback_data" });
  }

  // 4. Handle regular message update
  const message = update.message;
  if (!message || !message.chat) {
    return NextResponse.json({ ok: true, ignored: true });
  }

  const incomingChatId = String(message.chat.id);

  // Guard: Verify Chat ID belongs to allowlisted user
  if (!allowedChatId || incomingChatId !== allowedChatId) {
    return NextResponse.json({ ok: true, ignored: "unauthorized_chat_id" });
  }

  let userText = (message.text || "").trim();
  let isInboundVoice = false;

  // 5. Voice Note Transcription via Groq Whisper
  if (message.voice?.file_id || message.audio?.file_id) {
    isInboundVoice = true;
    const fileId = message.voice?.file_id || message.audio?.file_id;

    try {
      const audioBuffer = await downloadTelegramFile(fileId!, options?.prisma);
      const sourceName = message.voice
        ? "voice_note.ogg"
        : (message.audio?.file_name ?? "audio_note.mp3");
      const mimeType = message.voice?.mime_type ?? message.audio?.mime_type;
      userText = await transcribeAudio(audioBuffer, sourceName, mimeType);
    } catch (err) {
      console.error("[Telegram Webhook] Voice transcription error:", err);
      await sendTelegramMessage(
        incomingChatId,
        "⚠️ Failed to process voice note. Please try again or type your message.",
        options?.prisma,
        { fetchImpl: options?.fetchImpl },
      );
      return NextResponse.json({ ok: true });
    }
  }

  if (!userText) {
    return NextResponse.json({ ok: true, ignored: "empty_content" });
  }

  const wantsVoiceReply =
    isInboundVoice ||
    /\b(voice reply|speak to me|send voice|voice note|reply (?:with|in) voice|send audio)\b/i.test(
      userText,
    );

  try {
    const submitChatFn = options?.submitChatFn ?? handleTestChatSubmission;
    const result = await submitChatFn(userText, {
      channel: isInboundVoice ? "voice" : "telegram",
      voiceMode: isInboundVoice,
    });
    await dispatchChatResponseToTelegram(incomingChatId, result, {
      prisma: options?.prisma,
      fetchImpl: options?.fetchImpl,
      wantsVoiceReply,
      synthesizeVoiceFn: options?.synthesizeVoiceFn,
      sendVoiceFn: options?.sendVoiceFn,
    });

    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    console.error("[Telegram Webhook] Processing error:", err);
    const errorMessage =
      err instanceof Error ? err.message : "Internal system error occurred.";
    await sendTelegramMessage(
      incomingChatId,
      `⚠️ Error executing request: ${errorMessage}`,
      options?.prisma,
      { fetchImpl: options?.fetchImpl },
    );
    return NextResponse.json({ ok: true });
  }
}
