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
import { verifyConstantTimeSecret } from "@/server/auth/timing-safe";
import { getPrisma } from "@/server/db/prisma";
import { getUpstashRedisClient } from "./circuit-breaker";
import {
  invalidateProfileHotCache,
  type HotCacheRedisClient,
} from "./hot-cache";
import {
  logHabitEntry,
  resolveDefinedHabitName,
  type HabitPrismaClient,
} from "./habit-repository";
import {
  listHabitDefinitions,
  type ProfilePrismaClient,
} from "./profile-repository";
import { completeTask, type TaskPrismaClient } from "./task-repository";
import {
  updateWorkspaceTask,
  type LifeOsServicePrismaClient,
} from "./life-os/life-os-service";
import { validateCareerPageUrl } from "./jobs/domain-policy";
import { recordTurnFailure } from "./training/failures-service";
import {
  formatOutboundMessage,
  sanitizeActionChipLabel,
  stripInternalIds,
} from "./formatters/outbound-formatter";
import {
  buildActionChipsReplyMarkup,
  buildHabitActionChips,
  buildPendingProposalCard,
  buildProposalActionChips,
  buildTaskActionChips,
  decodeTelegramHabitCallbackData,
} from "./formatters/telegram-templates";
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
import { getJarvisSettings } from "./voice-settings-repository";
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
  readRetryPrompt,
  rememberRetryPrompt,
  toUserFacingError,
} from "./user-facing-error";
import {
  sanitizeForSpeech,
  synthesizeSelectedSpeech,
  transcribeAudio,
} from "./voice-service";

export function isMatchingSecret(
  provided: string | null,
  expected: string | null,
): boolean {
  return verifyConstantTimeSecret(provided, expected);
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
    if (
      /https?:\/\/|proto\s*field|tool_use_failed|api.?key|generativelanguage|langchain/i.test(
        rawError,
      )
    ) {
      return toUserFacingError({
        err: new Error(rawError),
        mutated: false,
        channel: "telegram",
      }).text;
    }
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
  const fallbackProposalChips =
    !result.actionChips?.length && result.createdProposals?.length
      ? result.createdProposals.flatMap((p) =>
          buildProposalActionChips({
            id: p.id,
            approveLabel: "Approve",
            rejectLabel: "Skip",
          }),
        )
      : [];
  const actionChips = result.actionChips ?? [];
  for (const chip of actionChips) {
    if (chip.kind === "retry_turn") {
      const refId = chip.id.startsWith("retry_turn:")
        ? chip.id.slice("retry_turn:".length)
        : chip.id;
      rememberRetryPrompt(refId, chip.retryPrompt);
    }
  }
  const replyMarkup = result.pendingQuestion
    ? buildQuestionReplyMarkup(
        result.pendingQuestion.messageId,
        result.pendingQuestion.options,
      )
    : buildActionChipsReplyMarkup(
        actionChips.length ? actionChips : fallbackProposalChips,
      );

  const replyText = resolveTelegramReplyText(result);

  await sendTelegramMessage(chatId, replyText, options?.prisma, {
    replyMarkup,
    fetchImpl: options?.fetchImpl,
  });

  if (result.createdProposals && result.createdProposals.length > 0) {
    const settingsClient =
      options?.prisma && "jarvisSettings" in options.prisma
        ? (options.prisma as never)
        : undefined;
    const settings =
      !options?.prisma || settingsClient
        ? await getJarvisSettings(settingsClient).catch(() => null)
        : null;
    for (const proposal of result.createdProposals) {
      await sendTelegramMessage(
        chatId,
        buildPendingProposalCard({
          kind: proposal.kind,
          summary: proposal.summary,
          assistantName: settings?.assistantName,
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
  redis?: HotCacheRedisClient | null;
  submitChatFn?: typeof handleTestChatSubmission;
  getMessageByIdFn?: typeof getChatMessageById;
  markAnsweredFn?: typeof markQuestionMessageAnswered;
  approveProposalFn?: typeof approveProposal;
  rejectProposalFn?: typeof rejectProposal;
  completeTaskFn?: typeof completeTask;
  reopenTaskFn?: (
    taskId: string,
    prisma?: TaskPrismaClient,
  ) => Promise<{ id: string; title: string } | null>;
  logHabitFn?: typeof logHabitEntry;
  invalidateCacheFn?: (redis?: HotCacheRedisClient | null) => Promise<void>;
  synthesizeVoiceFn?: typeof synthesizeSelectedSpeech;
  sendVoiceFn?: typeof sendTelegramVoice;
}

const LOCAL_CALLBACK_DEDUPE = new Map<string, number>();

async function claimTelegramCallbackIdempotency(
  cbId: string,
  data: string,
  redisOverride?: HotCacheRedisClient | null,
): Promise<boolean> {
  const hash = crypto
    .createHash("sha256")
    .update(`tg:${cbId}:${data}`)
    .digest("hex");
  const key = `jarvis:idempotency:${hash}`;
  const redis =
    redisOverride !== undefined
      ? redisOverride
      : await getUpstashRedisClient().catch(() => null);

  if (redis) {
    try {
      const [existing] = await redis.mget<[string | null]>(key);
      if (existing) return false;
      await redis.set(key, "1", { ex: 60 });
      return true;
    } catch {
      return true;
    }
  }

  const now = Date.now();
  for (const [k, exp] of LOCAL_CALLBACK_DEDUPE.entries()) {
    if (exp <= now) LOCAL_CALLBACK_DEDUPE.delete(k);
  }
  if (LOCAL_CALLBACK_DEDUPE.has(hash)) {
    return false;
  }
  if (LOCAL_CALLBACK_DEDUPE.size >= 250) {
    const oldest = LOCAL_CALLBACK_DEDUPE.keys().next().value;
    if (oldest) LOCAL_CALLBACK_DEDUPE.delete(oldest);
  }
  LOCAL_CALLBACK_DEDUPE.set(hash, now + 60_000);
  return true;
}

async function reopenTaskDefault(
  taskId: string,
  prisma?: TelegramWebhookOptions["prisma"],
): Promise<{ id: string; title: string } | null> {
  const client = (prisma ??
    getPrisma()) as unknown as Partial<LifeOsServicePrismaClient> &
    Partial<TaskPrismaClient>;
  if (typeof client.jarvisTask?.findUnique === "function") {
    try {
      const updated = await updateWorkspaceTask(
        taskId,
        { status: "todo" },
        prisma as never,
      );
      return { id: updated.id, title: updated.title };
    } catch {
      // Fallback below for partial test doubles
    }
  }
  if (typeof client.jarvisTask?.update === "function") {
    const updated = await client.jarvisTask.update({
      where: { id: taskId },
      data: { status: "todo", completedAt: null },
    });
    return { id: updated.id, title: updated.title };
  }
  return null;
}

async function resolveTelegramHabitName(
  rawName: string,
  prisma?: TelegramWebhookOptions["prisma"],
): Promise<string> {
  const clean = rawName.trim();
  if (!clean) return clean;
  try {
    const exactOrCase = await resolveDefinedHabitName(
      clean,
      prisma as HabitPrismaClient | undefined,
    );
    const defs = await listHabitDefinitions(
      false,
      prisma as ProfilePrismaClient | undefined,
    ).catch(() => []);
    if (defs.some((h) => h.name.toLowerCase() === exactOrCase.toLowerCase())) {
      return exactOrCase;
    }
    const prefixMatch = defs.find((h) =>
      h.name.toLowerCase().startsWith(clean.toLowerCase()),
    );
    return prefixMatch?.name ?? exactOrCase;
  } catch {
    return clean;
  }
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

      if (!messageId || !selectedLabel) {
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

    if (data.startsWith("task:done:") || data.startsWith("task:todo:")) {
      const claimed = await claimTelegramCallbackIdempotency(
        cb.id,
        data,
        options?.redis,
      );
      if (!claimed) {
        await answerTelegramCallbackQuery(
          cb.id,
          "Already processed.",
          options?.prisma,
          { fetchImpl: options?.fetchImpl },
        );
        return NextResponse.json({ ok: true, deduped: true });
      }

      const isDone = data.startsWith("task:done:");
      const taskId = data
        .slice(isDone ? "task:done:".length : "task:todo:".length)
        .trim();
      if (!taskId) {
        await answerTelegramCallbackQuery(
          cb.id,
          "Task reference missing.",
          options?.prisma,
          { fetchImpl: options?.fetchImpl },
        );
        return NextResponse.json({
          ok: true,
          ignored: "invalid_task_callback",
        });
      }

      const invalidateFn =
        options?.invalidateCacheFn ?? invalidateProfileHotCache;

      try {
        const updated = isDone
          ? await (options?.completeTaskFn ?? completeTask)(
              taskId,
              options?.prisma as TaskPrismaClient | undefined,
            )
          : await (options?.reopenTaskFn ?? reopenTaskDefault)(
              taskId,
              options?.prisma as TaskPrismaClient | undefined,
            );

        if (!updated) {
          await answerTelegramCallbackQuery(
            cb.id,
            "Task not found.",
            options?.prisma,
            { fetchImpl: options?.fetchImpl },
          );
          return NextResponse.json({ ok: false, error: "task_not_found" });
        }

        await invalidateFn(options?.redis).catch(() => {});

        const cleanTitle = sanitizeActionChipLabel(updated.title, 32);
        const toast = isDone
          ? `✓ Marked done: ${cleanTitle}`
          : `↩ Reopened: ${cleanTitle}`;
        await answerTelegramCallbackQuery(cb.id, toast, options?.prisma, {
          fetchImpl: options?.fetchImpl,
        });

        if (cb.message?.message_id) {
          const updatedMarkup = buildActionChipsReplyMarkup(
            buildTaskActionChips(
              { id: updated.id, title: updated.title },
              isDone ? "completed" : "open",
            ),
          );
          await editTelegramMessageReplyMarkup(
            cbChatId,
            cb.message.message_id,
            updatedMarkup,
            options?.prisma,
            { fetchImpl: options?.fetchImpl },
          );
        }

        return NextResponse.json({
          ok: true,
          callback: isDone ? "task_done" : "task_todo",
          taskTitle: cleanTitle,
        });
      } catch (err) {
        await answerTelegramCallbackQuery(
          cb.id,
          "Task update failed.",
          options?.prisma,
          { fetchImpl: options?.fetchImpl },
        );
        return NextResponse.json({
          ok: false,
          error: err instanceof Error ? err.message : "task_update_failed",
        });
      }
    }

    if (data.startsWith("habit:mark:") || data.startsWith("habit:unmark:")) {
      const claimed = await claimTelegramCallbackIdempotency(
        cb.id,
        data,
        options?.redis,
      );
      if (!claimed) {
        await answerTelegramCallbackQuery(
          cb.id,
          "Already processed.",
          options?.prisma,
          { fetchImpl: options?.fetchImpl },
        );
        return NextResponse.json({ ok: true, deduped: true });
      }

      const isMark = data.startsWith("habit:mark:");
      const prefix = isMark ? "habit:mark:" : "habit:unmark:";
      const rawName = decodeTelegramHabitCallbackData(prefix, data);
      const habitName = await resolveTelegramHabitName(
        rawName,
        options?.prisma,
      );
      if (!habitName) {
        await answerTelegramCallbackQuery(
          cb.id,
          "Habit reference missing.",
          options?.prisma,
          { fetchImpl: options?.fetchImpl },
        );
        return NextResponse.json({
          ok: true,
          ignored: "invalid_habit_callback",
        });
      }

      const invalidateFn =
        options?.invalidateCacheFn ?? invalidateProfileHotCache;
      const logHabitFn = options?.logHabitFn ?? logHabitEntry;

      try {
        const logged = await logHabitFn(
          { habitName, completed: isMark },
          options?.prisma as HabitPrismaClient | undefined,
        );
        await invalidateFn(options?.redis).catch(() => {});

        const cleanName = sanitizeActionChipLabel(logged.habitName, 32);
        const toast = isMark
          ? `✓ Logged habit: ${cleanName}`
          : `↩ Unmarked habit: ${cleanName}`;
        await answerTelegramCallbackQuery(cb.id, toast, options?.prisma, {
          fetchImpl: options?.fetchImpl,
        });

        if (cb.message?.message_id) {
          const updatedMarkup = buildActionChipsReplyMarkup(
            buildHabitActionChips(
              { name: logged.habitName, completedToday: isMark },
              isMark ? "logged" : "open",
            ),
          );
          await editTelegramMessageReplyMarkup(
            cbChatId,
            cb.message.message_id,
            updatedMarkup,
            options?.prisma,
            { fetchImpl: options?.fetchImpl },
          );
        }

        return NextResponse.json({
          ok: true,
          callback: isMark ? "habit_mark" : "habit_unmark",
          habitName: cleanName,
        });
      } catch (err) {
        await answerTelegramCallbackQuery(
          cb.id,
          "Habit update failed.",
          options?.prisma,
          { fetchImpl: options?.fetchImpl },
        );
        return NextResponse.json({
          ok: false,
          error: err instanceof Error ? err.message : "habit_update_failed",
        });
      }
    }

    if (data.startsWith("retry:")) {
      const refId = data.slice("retry:".length).trim();
      const prompt = refId ? await readRetryPrompt(refId) : null;
      if (!prompt) {
        await answerTelegramCallbackQuery(
          cb.id,
          "Retry expired. Please send your message again.",
          options?.prisma,
          { fetchImpl: options?.fetchImpl },
        );
        return NextResponse.json({ ok: true, callback: "retry_expired" });
      }
      await answerTelegramCallbackQuery(cb.id, "Retrying...", options?.prisma, {
        fetchImpl: options?.fetchImpl,
      });
      if (cb.message?.message_id) {
        await editTelegramMessageReplyMarkup(
          cbChatId,
          cb.message.message_id,
          undefined,
          options?.prisma,
          { fetchImpl: options?.fetchImpl },
        );
      }
      try {
        const result = await submitChatFn(prompt, { channel: "telegram" });
        await dispatchChatResponseToTelegram(cbChatId, result, {
          prisma: options?.prisma,
          fetchImpl: options?.fetchImpl,
        });
      } catch (err) {
        const safeErr = toUserFacingError({
          err,
          mutated: false,
          retryPrompt: prompt,
          channel: "telegram",
        });
        await sendTelegramMessage(cbChatId, safeErr.text, options?.prisma, {
          fetchImpl: options?.fetchImpl,
          replyMarkup: safeErr.retryChip
            ? buildActionChipsReplyMarkup([safeErr.retryChip])
            : undefined,
        });
      }
      return NextResponse.json({ ok: true, callback: "retry" });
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
    const safeErr = toUserFacingError({
      err,
      mutated: false,
      retryPrompt: userText,
      channel: isInboundVoice ? "voice" : "telegram",
    });
    void recordTurnFailure({
      channel: isInboundVoice ? "voice" : "telegram",
      userInput: userText,
      assistantReply: safeErr.text,
      errorKind: safeErr.errorKind,
      errorMessage: err instanceof Error ? err.message : String(err),
      voiceTranscriptMeta: isInboundVoice
        ? { source: "telegram_voice", wantsVoiceReply }
        : null,
    });
    await sendTelegramMessage(incomingChatId, safeErr.text, options?.prisma, {
      fetchImpl: options?.fetchImpl,
      replyMarkup: safeErr.retryChip
        ? buildActionChipsReplyMarkup([safeErr.retryChip])
        : undefined,
    });
    return NextResponse.json({ ok: true });
  }
}
