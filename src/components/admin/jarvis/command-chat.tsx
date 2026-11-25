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
import type { JarvisProposalRecord } from "@/server/jarvis/proposal-repository";
import type { TaskRecord } from "@/server/jarvis/task-repository";
import type { ExecutedToolRecord } from "@/server/jarvis/tool-orchestrator";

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

      if (executed.length > 0) {
        try {
          const [tasksRes, habitsRes, financeRes, profileRes] =
            await Promise.all([
              getTodayTasksSummaryAction(),
              getTodayHabitsAction(),
              getFinanceAndPipelineDataAction(),
              getProfileSnapshotAction(),
            ]);

          if (tasksRes.success && tasksRes.tasksSummary) {
            onTasksUpdated?.(tasksRes.tasksSummary.tasks);
          }
          if (habitsRes.success && habitsRes.habits) {
            onHabitsUpdated?.(habitsRes.habits);
          }
          if (financeRes.success && financeRes.data) {
            onFinanceUpdated?.(financeRes.data.finance);
          }
          if (
            profileRes.success &&
            profileRes.goals &&
            profileRes.scheduleWindows
          ) {
            onProfileUpdated?.(profileRes.goals, profileRes.scheduleWindows);
          }
        } catch {
          // Non-blocking background sync
        }
      }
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

  return (
    <Card className="border-line p-0 flex flex-col h-full min-h-[540px]">
      {/* Chat Header */}
      <div className="flex items-center justify-between border-b border-line bg-surface px-4 py-3 shrink-0">
        <div className="flex items-center gap-2">
          <h3 className="font-display text-lg font-bold uppercase text-ink">
            JARVIS Executive Co-Pilot
          </h3>
          <span className="text-[11px] font-mono text-arc font-medium">
            (Operator Mode)
          </span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={handleClear}
          disabled={isClearing || messages.length === 0}
          className="text-xs text-mute hover:text-red h-7 px-2.5"
        >
          {isClearing ? "Clearing..." : "Clear History"}
        </Button>
      </div>

      {/* Tool Execution Notification Pill */}
      {lastExecutedTools.length > 0 && (
        <div className="bg-arc/10 border-b border-arc/30 px-4 py-2 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-arc font-bold font-mono">
            ⚡ EXECUTED TOOLS:
          </span>
          {lastExecutedTools.map((t, idx) => (
            <Badge
              key={idx}
              className="border-arc/50 bg-arc/20 text-ink text-[11px] font-mono"
            >
              {t.name}()
            </Badge>
          ))}
        </div>
      )}

      {/* Error alert */}
      {errorMessage && (
        <div
          role="alert"
          className="bg-red/10 border-b border-red/30 px-4 py-2 text-xs text-red"
        >
          {errorMessage}
        </div>
      )}

      {/* Conversation History */}
      <div
        ref={chatContainerRef}
        className="flex-1 overflow-y-auto p-4 space-y-3 bg-bg/50 min-h-[380px] max-h-[520px]"
      >
        {messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center text-mute text-xs space-y-2">
            <span className="text-2xl">⚡</span>
            <p className="font-bold text-ink">Command Center Co-Pilot Ready</p>
            <p className="max-w-xs text-[11px] leading-relaxed">
              Share your targets, habits, or schedule, create tasks, or propose
              expenses and loan payments for approval.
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
                  className={`rounded-lg px-3.5 py-2 max-w-xl text-xs leading-relaxed ${
                    msg.role === "user"
                      ? "bg-surface border border-line text-ink"
                      : "bg-surface/90 border border-arc/20 text-ink shadow-sm"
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
            <span>Reasoning and executing tool actions...</span>
          </div>
        )}
      </div>

      {/* Chat Input */}
      <form
        onSubmit={handleSend}
        className="border-t border-line bg-surface p-2.5 flex gap-2 items-end shrink-0"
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
          placeholder="Reply to JARVIS or type an expense, loan payment, task, or goal..."
          rows={2}
          className="text-xs resize-none min-h-14"
          disabled={isSending}
        />
        <Button
          type="submit"
          disabled={isSending || !inputText.trim()}
          className="bg-gold text-bg font-bold hover:bg-gold/90 shrink-0 h-10 px-4 text-xs"
        >
          {isSending ? "Executing..." : "Send"}
        </Button>
      </form>
    </Card>
  );
}
