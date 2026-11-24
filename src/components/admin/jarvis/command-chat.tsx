/**
 * @file command-chat.tsx
 * @description Autonomous command center chat panel executing the 4-hop tool loop.
 *              Directs tool invocations (tasks, habits, loan payments, job applications),
 *              renders executed tool badges, and triggers live synchronization across sibling panels.
 *
 * @responsibilities
 * - Render chat messages with timestamp and role styling.
 * - Call sendTestChatMessageAction which runs the bounded tool loop.
 * - Display executed tool badges with arguments.
 * - Emit updates to sibling command center components (Habits, Tasks, Finance).
 *
 * @dependencies
 * - src/components/ui/card.tsx: Container card
 * - src/components/ui/button.tsx: Button UI
 * - src/components/ui/textarea.tsx: Textarea
 * - src/components/ui/badge.tsx: Tool badges
 * - src/server/actions/jarvis.actions.ts: Chat server actions
 * - src/server/actions/jarvis-phase2.actions.ts: Data refresh actions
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
  getTodayHabitsAction,
  getTodayTasksSummaryAction,
} from "@/server/actions/jarvis-phase2.actions";
import type { ChatMessageRecord } from "@/server/jarvis/chat-service";
import type { ExecutedToolRecord } from "@/server/jarvis/tool-orchestrator";
import type { HabitItemStatus } from "@/server/jarvis/habit-repository";
import type { TaskRecord } from "@/server/jarvis/task-repository";
import type { FinanceSummaryData } from "@/server/jarvis/finance-repository";

interface CommandChatProps {
  initialMessages: ChatMessageRecord[];
  onHabitsUpdated?: (habits: HabitItemStatus[]) => void;
  onTasksUpdated?: (tasks: TaskRecord[]) => void;
  onFinanceUpdated?: (finance: FinanceSummaryData) => void;
}

export function CommandChat({
  initialMessages,
  onHabitsUpdated,
  onTasksUpdated,
  onFinanceUpdated,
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

  const handleSend = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!inputText.trim()) return;

    const query = inputText.trim();
    setInputText("");
    setErrorMessage(null);

    const tempUserMsg: ChatMessageRecord = {
      id: `temp_${Date.now()}`,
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

      // If any tools were executed, refresh sibling dashboard panels
      if (executed.length > 0) {
        try {
          const [tasksRes, habitsRes, financeRes] = await Promise.all([
            getTodayTasksSummaryAction(),
            getTodayHabitsAction(),
            getFinanceAndPipelineDataAction(),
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
        } catch {
          // Non-blocking background sync
        }
      }
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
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

  return (
    <Card className="border-line p-0 flex flex-col h-full min-h-[640px]">
      {/* Chat Header */}
      <div className="flex items-center justify-between border-b border-line bg-surface px-4 py-3 shrink-0">
        <div className="flex items-center gap-2">
          <h3 className="font-display text-lg font-bold uppercase text-ink">
            JARVIS Executive Co-Pilot
          </h3>
          <span className="text-[11px] font-mono text-arc font-medium">
            (Autonomous Tools Active)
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
        <div className="bg-red/10 border-b border-red/30 px-4 py-2 text-xs text-red">
          {errorMessage}
        </div>
      )}

      {/* Conversation History */}
      <div
        ref={chatContainerRef}
        className="flex-1 overflow-y-auto p-4 space-y-3 bg-bg/50 min-h-[460px] max-h-[580px]"
      >
        {messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center text-mute text-xs space-y-2">
            <span className="text-2xl">⚡</span>
            <p className="font-bold text-ink">Command Center Co-Pilot Ready</p>
            <p className="max-w-xs text-[11px] leading-relaxed">
              Ask JARVIS to schedule tasks, complete checklist items, log daily
              habits, record loan payments, or summarize cash flow.
            </p>
          </div>
        ) : (
          messages.map((msg) => (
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
            </div>
          ))
        )}

        {isSending && (
          <div className="flex items-center gap-2 text-xs text-mute font-mono py-1">
            <span className="inline-block animate-spin">⟳</span>
            <span>Reasoning and executing tool actions...</span>
          </div>
        )}
      </div>

      {/* Chat Input */}
      <form
        onSubmit={handleSend}
        className="border-t border-line bg-surface p-2.5 flex gap-2 items-end shrink-0"
      >
        <Textarea
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="e.g. 'Logged gym today' or 'Add high priority career task: complete vector migration'..."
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
