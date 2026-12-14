/**
 * @file page.tsx
 * @description Command Deck v10 Chat screen (`/admin/chat`).
 *              Hydrates recent transcript, pending proposals, Live Call voice stage,
 *              and canonical `StateQueryService` snapshot for the collapsible Context drawer.
 *              Updated to match JARVIS Chat screens reference design (monochrome command-deck).
 *
 * @author Divyesh
 * @created 2026-12-14
 */

import { connection } from "next/server";
import { CommandChatV10 } from "@/components/admin/chat/CommandChatV10";
import { fetchFastApiJson, getFastApiBaseUrl } from "@/lib/fastapi-bridge";
import { getJarvisCommandCenterDataAction } from "@/server/actions/jarvis-phase2.actions";
import { getSessionForAppRender } from "@/server/auth/session";
import type { ChatMessageRecord } from "@/server/jarvis/chat-service";
import type { JarvisProposalRecord } from "@/server/jarvis/proposal-repository";
import {
  getStateSummary,
  type StateSummaryPayload,
} from "@/server/jarvis/state-query-service";
import { getJarvisSettings } from "@/server/jarvis/voice-settings-repository";

export const metadata = {
  title: "Chat | JARVIS Command Deck",
};

interface AdminChatPageProps {
  searchParams: Promise<{ prompt?: string; welcome?: string }>;
}

export default async function AdminChatPage({
  searchParams,
}: AdminChatPageProps) {
  await connection();
  const params = await searchParams;
  const initialPrompt = params.prompt?.trim() ?? "";
  const welcomeMode = params.welcome === "1";

  const useFastApi = Boolean(getFastApiBaseUrl());
  const [cmdResult, summary, session, settings] = await Promise.all([
    useFastApi
      ? fetchFastApiJson<{
          messages: ChatMessageRecord[];
          proposals: JarvisProposalRecord[];
        }>("/api/jarvis/chat")
          .then((data) => ({ success: true as const, data, error: null }))
          .catch((err) => ({
            success: false as const,
            data: null,
            error: err instanceof Error ? err.message : "Failed loading chat.",
          }))
      : getJarvisCommandCenterDataAction().catch((err) => ({
          success: false as const,
          data: null,
          error: err instanceof Error ? err.message : "Failed loading chat.",
        })),
    useFastApi
      ? fetchFastApiJson<StateSummaryPayload>(
          "/api/admin/state/summary?includeHealth=false&includeSetup=false",
        ).catch(() => null)
      : getStateSummary({
          includeServiceHealth: false,
          includeSetup: false,
        }).catch(() => null),
    welcomeMode
      ? getSessionForAppRender().catch(() => null)
      : Promise.resolve(null),
    welcomeMode ? getJarvisSettings().catch(() => null) : Promise.resolve(null),
  ]);

  const preferredAddress =
    settings?.preferredAddress?.trim() ||
    summary?.salutation?.trim() ||
    session?.name?.split(" ")[0] ||
    "Boss";

  if (!cmdResult.success || !cmdResult.data) {
    return (
      <div
        className="flex h-full items-center justify-center p-6"
        style={{ background: "var(--chat-bg)" }}
      >
        <div
          className="max-w-md rounded-xl border p-6 text-center"
          style={{
            borderColor: "var(--chat-line)",
            background: "var(--chat-pan)",
          }}
        >
          <h2
            className="text-sm font-medium"
            style={{ color: "var(--chat-fg)" }}
          >
            Unable to open Chat
          </h2>
          <p className="mt-1 text-xs" style={{ color: "var(--chat-mut)" }}>
            {cmdResult.error || "Could not load conversation state."}
          </p>
        </div>
      </div>
    );
  }

  return (
    <CommandChatV10
      initialMessages={cmdResult.data.messages}
      initialProposals={cmdResult.data.proposals}
      initialPrompt={initialPrompt}
      welcomeMode={welcomeMode}
      preferredAddress={preferredAddress}
    />
  );
}
