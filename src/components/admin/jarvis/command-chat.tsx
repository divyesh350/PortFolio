/**
 * @file command-chat.tsx
 * @description Autonomous command center chat panel executing the bounded tool loop.
 *              Renders structured askUser option buttons directly below the latest question bubble,
 *              keeps the text field open below the buttons for custom answers or rupee amounts,
 *              and syncs sibling panels and the pending approval queue.
 *
 * @responsibilities
 * - Render chat messages with timestamp and role styling.
 * - Render the latest structured askUser question options as clickable buttons below the bubble.
 * - Handle IME-safe Enter-to-submit while preserving a standard submit button.
 * - Sync tasks, habits, finance, profile goals/schedules, and pending proposals on update.
 *
 * @dependencies
 * - src/components/ui/card.tsx
 * - src/components/ui/button.tsx
 * - src/components/ui/textarea.tsx
 * - src/components/ui/badge.tsx
 * - src/server/actions/jarvis.actions.ts
 * - src/server/actions/jarvis-phase2.actions.ts
 *
 * @usedBy
 * - src/components/admin/jarvis/command-center.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { useRef, useState, useTransition } from "react";
import dynamic from "next/dynamic";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import {
  clearTestChatAction,
  sendTestChatMessageAction,
} from "@/server/actions/jarvis.actions";
import {
  getFinanceAndPipelineDataAction,
  getPendingProposalsAction,
  getProfileSnapshotAction,
  getTodayHabitsAction,
  getTodayTasksSummaryAction,
} from "@/server/actions/jarvis-phase2.actions";
import type { ChatMessageRecord } from "@/server/jarvis/chat-service";
import type { FinanceSummaryData } from "@/server/jarvis/finance-repository";
import type { HabitItemStatus } from "@/server/jarvis/habit-repository";
import type {
  LifeGoalRecord,
  ScheduleWindowRecord,
} from "@/server/jarvis/profile-repository";
import type {
  JarvisProposalRecord,
  MutatedDomain,
} from "@/server/jarvis/proposal-repository";
import type { TaskRecord } from "@/server/jarvis/task-repository";
import type { ExecutedToolRecord } from "@/server/jarvis/tool-orchestrator";
import type { VoiceTurnCompletedPayload } from "./voice-orb";

const VoiceOrb = dynamic(() => import("./voice-orb").then((m) => m.VoiceOrb), {
  ssr: false,
});

interface CommandChatProps {
  initialMessages: ChatMessageRecord[];
  onHabitsUpdated?: (habits: HabitItemStatus[]) => void;
  onTasksUpdated?: (tasks: TaskRecord[]) => void;
  onFinanceUpdated?: (finance: FinanceSummaryData) => void;
  onProposalsUpdated?: (proposals: JarvisProposalRecord[]) => void;
  onProfileUpdated?: (
    goals: LifeGoalRecord[],
    scheduleWindows: ScheduleWindowRecord[],
  ) => void;
}

export function CommandChat({
  initialMessages,
  onHabitsUpdated,
  onTasksUpdated,
  onFinanceUpdated,
  onProposalsUpdated,
  onProfileUpdated,
}: CommandChatProps) {
  const [messages, setMessages] =
    useState<ChatMessageRecord[]>(initialMessages);
  const [inputText, setInputText] = useState("");
  const [lastExecutedTools, setLastExecutedTools] = useState<
    ExecutedToolRecord[]
  >([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [isSending, startSending] = useTransition();
  const [isClearing, startClearing] = useTransition();

  const chatContainerRef = useRef<HTMLDivElement>(null);
  const tempMsgSeqRef = useRef(0);

  const syncDomains = (
    mutatedDomains: MutatedDomain[],
    returnedFinance?: FinanceSummaryData,
  ) => {
    if (mutatedDomains.length === 0) return;

    if (mutatedDomains.includes("finance")) {
      if (returnedFinance) {
        onFinanceUpdated?.(returnedFinance);
      } else {
        getFinanceAndPipelineDataAction()
          .then((financeRes) => {
            if (financeRes.success && financeRes.data) {
              onFinanceUpdated?.(financeRes.data.finance);
            }
          })
          .catch(() => {});
      }
    }

    const otherRefreshes: Promise<void>[] = [];
    if (mutatedDomains.includes("tasks")) {
      otherRefreshes.push(
        getTodayTasksSummaryAction().then((tasksRes) => {
          if (tasksRes.success && tasksRes.tasksSummary) {
            onTasksUpdated?.(tasksRes.tasksSummary.tasks);
          }
        }),
      );
    }
    if (mutatedDomains.includes("habits")) {
      otherRefreshes.push(
        getTodayHabitsAction().then((habitsRes) => {
          if (habitsRes.success && habitsRes.habits) {
            onHabitsUpdated?.(habitsRes.habits);
          }
        }),
      );
    }
    if (mutatedDomains.includes("goals")) {
      otherRefreshes.push(
        getProfileSnapshotAction().then((profileRes) => {
          if (
            profileRes.success &&
            profileRes.goals &&
            profileRes.scheduleWindows
          ) {
            onProfileUpdated?.(profileRes.goals, profileRes.scheduleWindows);
          }
        }),
      );
    }

    if (otherRefreshes.length > 0) {
      Promise.all(otherRefreshes).catch(() => {
        // Non-blocking background sync
      });
    }
  };

  const handleVoiceTurnComplete = (payload: VoiceTurnCompletedPayload) => {
    const now = new Date();
    tempMsgSeqRef.current += 1;
    const seq = tempMsgSeqRef.current;

    setMessages((prev) => [
      ...prev,
      ...(payload.userTranscript
        ? [
            {
              id: `voice_u_${seq}`,
              role: "user",
              content: payload.userTranscript,
              createdAt: now,
            },
          ]
        : []),
      ...(payload.assistantReply
        ? [
            {
              id: payload.assistantMessageId,
              role: "assistant",
              content: payload.assistantReply,
              createdAt: now,
            },
          ]
        : []),
    ]);

    if (payload.hasProposals) {
      getPendingProposalsAction()
        .then((res) => {
          if (res.success && res.proposals) {
            onProposalsUpdated?.(res.proposals);
          }
        })
        .catch(() => {});
    }

    syncDomains(payload.mutatedDomains);
  };

  const submitMessage = (rawQuery: string) => {
    const query = rawQuery.trim();
    if (!query || isSending) return;

    setInputText("");
    setErrorMessage(null);

    tempMsgSeqRef.current += 1;
    const tempUserMsg: ChatMessageRecord = {
      id: `temp_${tempMsgSeqRef.current}`,
      role: "user",
      content: query,
      createdAt: new Date(),
    };
    setMessages((prev) => [...prev, tempUserMsg]);

    startSending(async () => {
      const res = await sendTestChatMessageAction({ message: query });

      if (!res.success || !res.result) {
        setErrorMessage(
          res.error ||
            "Tool execution encountered an error. Check server logs or provider credentials.",
        );
        setMessages((prev) => prev.filter((m) => m.id !== tempUserMsg.id));
        return;
      }

      setMessages(res.messages || []);
      const executed = res.result.executedTools || [];
      setLastExecutedTools(executed);

      if (res.proposals) {
        onProposalsUpdated?.(res.proposals);
      }

      syncDomains(res.result.mutatedDomains ?? [], res.result.financeSummary);
    });
  };

  const handleSend = (e?: React.FormEvent) => {
    e?.preventDefault();
    submitMessage(inputText);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (e.nativeEvent.isComposing || e.keyCode === 229) {
        return;
      }
      submitMessage(inputText);
    }
  };

  const handleClear = () => {
    setErrorMessage(null);
    startClearing(async () => {
      const res = await clearTestChatAction();
      if (res.success) {
        setMessages([]);
        setLastExecutedTools([]);
      } else {
        setErrorMessage(res.error || "Failed to clear history.");
      }
    });
  };

  const latestMessage =
    messages.length > 0 ? messages[messages.length - 1] : null;
  const activeQuestion =
    !isSending &&
    latestMessage?.role === "assistant" &&
    latestMessage.metadata?.question &&
    !latestMessage.metadata.question.answeredAt
      ? latestMessage.metadata.question
      : null;

  const latestAssistantReply =
    [...messages].reverse().find((m) => m.role === "assistant")?.content ?? "";

  return (
    <Card className="relative rounded-xl border-line bg-surface/80 p-0 flex flex-col h-full min-h-[560px] overflow-hidden">
      {/* Minimal Transcript Header */}
      <div className="flex items-center justify-between border-b border-line/70 px-4 py-2.5 shrink-0">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-mono uppercase tracking-widest text-ink-soft">
            Transcript
          </h2>
          {lastExecutedTools.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {lastExecutedTools.map((t, idx) => (
                <Badge
                  key={idx}
                  className="border-arc/40 bg-arc/10 text-arc text-[10px] font-mono px-1.5 py-0"
                >
                  {t.name}()
                </Badge>
              ))}
            </div>
          )}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={handleClear}
          disabled={isClearing || messages.length === 0}
          className="text-[11px] font-mono text-mute hover:text-red h-7 px-2"
        >
          {isClearing ? "Clearing..." : "Clear"}
        </Button>
      </div>

      {/* Error alert */}
      {errorMessage && (
        <div
          role="alert"
          className="bg-red/10 border-b border-red/30 px-4 py-2 text-xs text-red"
        >
          {errorMessage}
        </div>
      )}

      {/* Conversation Stage + Docked Bottom-Right Voice Orb */}
      <div className="relative flex-1 flex flex-col min-h-[380px]">
        <div
          ref={chatContainerRef}
          className="flex-1 overflow-y-auto p-4 sm:pb-32 space-y-3 bg-bg/40 max-h-[520px]"
        >
          {messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center text-mute text-xs space-y-2">
              <p className="font-display text-lg font-bold uppercase text-ink">
                Ready for commands
              </p>
              <p className="max-w-xs text-[11px] leading-relaxed font-mono">
                Set targets, log tasks or habits, search the web, or tap the
                voice orb to speak.
              </p>
            </div>
          ) : (
            messages.map((msg, idx) => {
              const isLatestBubble = idx === messages.length - 1;
              const showOptions =
                isLatestBubble &&
                activeQuestion !== null &&
                activeQuestion.options.length > 0;

              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${
                    msg.role === "user" ? "items-end" : "items-start"
                  }`}
                >
                  <div className="flex items-center gap-2 mb-0.5 px-1">
                    <span
                      className={`text-[10px] font-mono font-bold uppercase ${
                        msg.role === "user" ? "text-gold" : "text-arc"
                      }`}
                    >
                      {msg.role === "user" ? "Divyesh" : "JARVIS"}
                    </span>
                    <span className="text-[9px] text-mute font-mono">
                      {new Date(msg.createdAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>

                  <div
                    className={`rounded-xl px-3.5 py-2.5 max-w-xl text-xs leading-relaxed ${
                      msg.role === "user"
                        ? "bg-surface border border-line text-ink"
                        : "bg-bg/85 border border-arc/25 text-ink"
                    }`}
                  >
                    <p className="whitespace-pre-wrap">{msg.content}</p>
                  </div>

                  {showOptions && (
                    <div
                      role="group"
                      aria-label="Question choices"
                      data-testid="chat-choice-options"
                      className="flex flex-wrap gap-2 mt-2 max-w-xl"
                    >
                      {activeQuestion.options.map((optionLabel) => (
                        <Button
                          key={optionLabel}
                          type="button"
                          size="sm"
                          disabled={isSending}
                          onClick={() => submitMessage(optionLabel)}
                          className="border-gold/50 bg-gold/10 text-gold hover:bg-gold hover:text-bg font-mono text-xs h-8 px-3 transition-colors"
                        >
                          {optionLabel}
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}

          {isSending && (
            <div
              role="status"
              className="flex items-center gap-2 text-xs text-mute font-mono py-1"
            >
              <span className="inline-block animate-spin" aria-hidden="true">
                ⟳
              </span>
              <span>Reasoning and executing tools...</span>
            </div>
          )}
        </div>

        {/* Docked Particle Voice Orb (bottom-right of Center chat) */}
        <div className="px-4 pb-3 sm:p-0 sm:absolute sm:bottom-3 sm:right-3 z-20 flex justify-end">
          <VoiceOrb
            compact
            latestAssistantReply={latestAssistantReply}
            onVoiceTurnComplete={handleVoiceTurnComplete}
          />
        </div>
      </div>

      {/* Chat Input */}
      <form
        onSubmit={handleSend}
        className="border-t border-line/70 bg-surface/90 p-3 flex gap-2 items-end shrink-0"
      >
        <label htmlFor="center-chat-input" className="sr-only">
          Message JARVIS
        </label>
        <Textarea
          id="center-chat-input"
          name="message"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Message JARVIS or type yes to approve a single pending proposal..."
          rows={2}
          className="text-xs resize-none min-h-13 rounded-lg"
          disabled={isSending}
        />
        <Button
          type="submit"
          disabled={isSending || !inputText.trim()}
          className="rounded-lg bg-gold text-bg font-mono font-bold hover:bg-gold/90 shrink-0 h-10 px-4 text-xs"
        >
          {isSending ? "Running..." : "Send"}
        </Button>
      </form>
    </Card>
  );
}
