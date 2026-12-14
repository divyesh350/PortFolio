/**
 * @file PromptDock.tsx
 * @description Bottom prompt dock for Neural Core Today: live status chip,
 *              streaming reply strip with Open in Chat, live-state prompt chips,
 *              New Task (`n`) trigger, and `/` focused prompt input.
 *
 * @responsibilities
 * - Build prompt chips dynamically from live `todayPulse` and `routines` (no canned prompts).
 * - Render streaming/completed reply strip above the dock with Open in Chat link.
 * - Display stream status chip (`Idle`, current step title, `Speaking`).
 * - Focus input on `ADMIN_FOCUS_COMMAND_EVENT` (`/`).
 *
 * @author Divyesh
 * @created 2026-12-14
 */

"use client";

import { useMemo, type FormEvent, type RefObject } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { Plus, Send } from "lucide-react";
import type { RoutineCard } from "@/components/admin/command-center/types";
import { AssistantMarkdown } from "@/components/admin/jarvis/assistant-markdown";
import type { StateSummaryPayload } from "@/server/jarvis/state-query-service";

interface PromptDockProps {
  inputRef: RefObject<HTMLInputElement | null>;
  prompt: string;
  onPromptChange: (value: string) => void;
  onSubmitPrompt: (text: string) => void;
  onOpenNewTask: () => void;
  statusText: string;
  streaming: boolean;
  replyText: string;
  replyThreadId?: string | null;
  pulse?: StateSummaryPayload;
  routines: RoutineCard[];
}

interface LivePromptChip {
  id: string;
  label: string;
  prompt: string;
}

export function PromptDock({
  inputRef,
  prompt,
  onPromptChange,
  onSubmitPrompt,
  onOpenNewTask,
  statusText,
  streaming,
  replyText,
  replyThreadId,
  pulse,
  routines,
}: PromptDockProps) {
  const chips = useMemo<LivePromptChip[]>(() => {
    const out: LivePromptChip[] = [];

    const nextTask = pulse?.tasks?.open?.[0];
    if (nextTask) {
      out.push({
        id: `task-${nextTask.id}`,
        label: `Task: ${nextTask.title}`,
        prompt: `Help me plan and complete my task: "${nextTask.title}"`,
      });
    }

    const pendingHabit = pulse?.habits?.items?.find((h) => !h.completedToday);
    if (pendingHabit) {
      out.push({
        id: `habit-${pendingHabit.name}`,
        label: `Habit: ${pendingHabit.name}`,
        prompt: `Check in on my habit "${pendingHabit.name}" for today`,
      });
    }

    const nextRoutine = routines.find((r) => !r.isPaused);
    if (nextRoutine) {
      out.push({
        id: `routine-${nextRoutine.id}`,
        label: `Routine: ${nextRoutine.name}`,
        prompt: nextRoutine.skillSlug
          ? `Run or summarize routine "${nextRoutine.name}" (/${nextRoutine.skillSlug})`
          : `Summarize my "${nextRoutine.name}" routine scheduled at ${nextRoutine.startTime} IST`,
      });
    }

    const pendingApprovals =
      (pulse as { approvals?: { pending?: number } } | undefined)?.approvals
        ?.pending ?? 0;
    if (pendingApprovals > 0) {
      out.push({
        id: "approvals-pending",
        label: `Approvals (${pendingApprovals})`,
        prompt: "Show my pending approvals and summarize what needs review",
      });
    }

    return out;
  }, [pulse, routines]);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const clean = prompt.trim();
    if (!clean || streaming) return;
    onSubmitPrompt(clean);
  }

  const chatHref = replyThreadId
    ? `/admin/chat?threadId=${encodeURIComponent(replyThreadId)}`
    : "/admin/chat";

  return (
    <footer className="shrink-0 border-t border-line bg-surface/90 px-3 py-2.5">
      {/* Streaming / Completed Reply Strip */}
      <AnimatePresence initial={false}>
        {replyText ? (
          <motion.div
            key="reply-strip"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className="mb-2 rounded-sm border border-line bg-bg p-2.5"
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="font-mono text-3xs tracking-widest text-ink-soft uppercase">
                {streaming ? "Speaking" : "Reply"}
              </span>
              <Link
                href={chatHref}
                className="font-mono text-3xs text-ink-soft uppercase hover:text-ink"
              >
                Open in Chat →
              </Link>
            </div>
            <div className="max-h-32 overflow-y-auto text-xs text-ink">
              <AssistantMarkdown content={replyText} />
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* Live state prompt chips + Status chip */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {chips.map((c) => (
            <button
              key={c.id}
              type="button"
              disabled={streaming}
              onClick={() => onSubmitPrompt(c.prompt)}
              className="max-w-52 truncate rounded-sm border border-line bg-bg px-2 py-0.5 font-mono text-3xs text-ink-soft transition-colors hover:border-line-strong hover:text-ink disabled:opacity-50"
              title={c.prompt}
            >
              {c.label}
            </button>
          ))}
        </div>
        <motion.span
          key={statusText}
          initial={{ opacity: 0.6, y: -2 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.15 }}
          aria-live="polite"
          className="shrink-0 rounded-sm border border-line bg-bg px-2 py-0.5 font-mono text-3xs tracking-wider text-ink uppercase"
        >
          {statusText}
        </motion.span>
      </div>

      {/* Input form */}
      <form onSubmit={handleSubmit} className="flex items-center gap-2">
        <button
          type="button"
          onClick={onOpenNewTask}
          className="flex shrink-0 items-center gap-1 rounded-sm border border-line bg-bg px-2.5 py-1.5 font-mono text-3xs text-ink-soft uppercase hover:border-line-strong hover:text-ink"
          title="New task (n)"
        >
          <Plus className="size-3" />
          Task
        </button>
        <input
          ref={inputRef}
          value={prompt}
          onChange={(e) => onPromptChange(e.target.value)}
          placeholder="Ask JARVIS… (/ to focus, n for task)"
          className="min-w-0 flex-1 rounded-sm border border-line bg-bg px-3 py-1.5 font-mono text-xs text-ink placeholder:text-faint focus:border-line-strong focus:outline-none"
        />
        <button
          type="submit"
          disabled={streaming || !prompt.trim()}
          aria-label="Send prompt"
          className="flex shrink-0 items-center gap-1 rounded-sm border border-line bg-ink px-3 py-1.5 font-mono text-3xs font-medium text-bg uppercase transition-opacity disabled:opacity-40"
        >
          <Send className="size-3" />
          Send
        </button>
      </form>
    </footer>
  );
}
