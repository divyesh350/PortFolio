/**
 * @file page.tsx
 * @description Command Deck v9 Chat screen (`/admin/chat`).
 *              Hydrates recent transcript, pending proposals, Live Call voice stage,
 *              and canonical `StateQueryService` snapshot for the collapsible Context drawer.
 *
 * @author Divyesh
 * @created 2026-12-02
 */

import { connection } from "next/server";
import { CommandChatV9 } from "@/components/admin/chat/CommandChatV9";
import { getJarvisCommandCenterDataAction } from "@/server/actions/jarvis-phase2.actions";
import { getStateSummary } from "@/server/jarvis/state-query-service";

export const metadata = {
  title: "Chat | JARVIS Command Deck",
};

interface AdminChatPageProps {
  searchParams: Promise<{ prompt?: string }>;
}

export default async function AdminChatPage({
  searchParams,
}: AdminChatPageProps) {
  await connection();
  const params = await searchParams;
  const initialPrompt = params.prompt?.trim() ?? "";

  const [cmdResult, summary] = await Promise.all([
    getJarvisCommandCenterDataAction().catch((err) => ({
      success: false as const,
      data: null,
      error: err instanceof Error ? err.message : "Failed loading chat.",
    })),
    getStateSummary({
      includeServiceHealth: false,
      includeSetup: false,
    }).catch(() => null),
  ]);

  if (!cmdResult.success || !cmdResult.data) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="max-w-md rounded-xl border border-[var(--cd-bad,#f87171)]/40 bg-[var(--cd-surface,#111113)] p-6 text-center">
          <h2 className="text-sm font-medium text-[var(--cd-text,#e9e9e7)]">
            Unable to open Chat
          </h2>
          <p className="mt-1 text-xs text-[var(--cd-muted,#9b9ba3)]">
            {cmdResult.error || "Could not load conversation state."}
          </p>
        </div>
      </div>
    );
  }

  return (
    <CommandChatV9
      initialMessages={cmdResult.data.messages}
      initialProposals={cmdResult.data.proposals}
      initialSummary={summary}
      initialPrompt={initialPrompt}
    />
  );
}
