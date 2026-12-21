import { BrowserChoiceOption, CopilotMessage } from "./browser-model";

import type { useBrowserData } from "./use-browser-data";
import type { useBrowserState } from "./use-browser-state";
import type { useLiveSession } from "./use-live-session";
import type { useThreads } from "./use-threads";
export function useCopilot({
  copilotAbortRef,
  setCopilotBusy,
  setCopilotMessages,
  copilotInput,
  copilotBusy,
  setCopilotInput,
  activeChatId,
  handleCreateChat,
  copilotMessages,
  activeSessionId,
  setActiveSessionId,
  setLiveStatus,
  setLiveFrameB64,
  setLiveSteps,
  setActiveTab,
  fetchData,
}: Pick<
  ReturnType<typeof useBrowserState>,
  | "copilotAbortRef"
  | "setCopilotBusy"
  | "setCopilotMessages"
  | "copilotInput"
  | "copilotBusy"
  | "setCopilotInput"
  | "activeChatId"
  | "copilotMessages"
  | "activeSessionId"
  | "setActiveSessionId"
  | "setActiveTab"
> &
  Pick<ReturnType<typeof useThreads>, "handleCreateChat"> &
  Pick<
    ReturnType<typeof useLiveSession>,
    "setLiveStatus" | "setLiveFrameB64" | "setLiveSteps"
  > &
  Pick<ReturnType<typeof useBrowserData>, "fetchData">) {
  const handleCopilotStop = () => {
    copilotAbortRef.current?.abort();
    copilotAbortRef.current = null;
    setCopilotBusy(false);
    setCopilotMessages((prev) => [
      ...prev,
      {
        id: `s-${Date.now()}`,
        role: "assistant",
        content: "Stopped by user.",
      },
    ]);
  };

  const handleCopilotSend = async (
    rawText?: string,
    opts?: {
      provider?: string;
      pendingUrl?: string | null;
      pendingInstruction?: string | null;
    },
  ) => {
    const msg = (rawText ?? copilotInput).trim();
    if (!msg || copilotBusy) return;
    if (!rawText) setCopilotInput("");

    let cid = activeChatId;
    if (!cid) {
      cid = await handleCreateChat();
    }

    const lastPending = opts?.provider ? copilotMessages.at(-1) : undefined;

    const userMsg: CopilotMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: msg,
    };
    const nextHistory = [...copilotMessages, userMsg].slice(-10).map((m) => ({
      role: m.role,
      content: m.content,
    }));
    setCopilotMessages((prev) => [...prev, userMsg]);
    setCopilotBusy(true);

    copilotAbortRef.current?.abort();
    const ctrl = new AbortController();
    copilotAbortRef.current = ctrl;

    try {
      const res = await fetch("/api/browser/copilot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: msg,
          chatId: cid,
          sessionId: activeSessionId,
          provider: opts?.provider ?? null,
          pendingUrl: opts?.pendingUrl ?? lastPending?.pendingUrl ?? null,
          pendingInstruction:
            opts?.pendingInstruction ?? lastPending?.pendingInstruction ?? null,
          history: nextHistory,
        }),
        signal: ctrl.signal,
      });
      if (res.ok) {
        const data = (await res.json()) as {
          reply: string;
          chatId?: string;
          chatTitle?: string;
          sessionId?: string | null;
          stoppedSessionId?: string | null;
          sessionStatus?: string;
          needsInput?: boolean;
          missingFields?: string[];
          actionExecuted?: string | null;
          launched?: boolean;
          pendingUrl?: string | null;
          pendingInstruction?: string | null;
          browserOptions?: BrowserChoiceOption[];
        };
        if (
          data.actionExecuted === "kill" ||
          data.sessionStatus === "stopped" ||
          data.sessionStatus === "idle"
        ) {
          if (
            !data.stoppedSessionId ||
            data.stoppedSessionId === activeSessionId ||
            !data.sessionId
          ) {
            setActiveSessionId(null);
            setLiveStatus(data.sessionStatus || "stopped");
            setLiveFrameB64(null);
            setLiveSteps([]);
          }
        } else if (data.sessionId && data.sessionId !== activeSessionId) {
          setActiveSessionId(data.sessionId);
          setActiveTab("live");
        }
        if (data.sessionStatus) {
          setLiveStatus(data.sessionStatus);
        }
        setCopilotMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: "assistant",
            content: data.reply,
            needsInput: data.needsInput,
            missingFields: data.missingFields,
            actionExecuted: data.actionExecuted,
            pendingUrl: data.pendingUrl ?? null,
            pendingInstruction: data.pendingInstruction ?? null,
            browserOptions: data.browserOptions,
          },
        ]);
        await fetchData();
      } else {
        const err = (await res.json().catch(() => ({}))) as {
          detail?: string;
          error?: string;
        };
        const msgText = (err.detail || err.error || "").trim();
        setCopilotMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: "assistant",
            content: msgText || `Browser copilot error (${res.status}).`,
            needsInput: true,
          },
        ]);
      }
    } catch (err) {
      if (
        ctrl.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      setCopilotMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: "assistant",
          content:
            err instanceof Error
              ? err.message
              : "Failed to reach JARVIS Browser Copilot.",
          needsInput: true,
        },
      ]);
    } finally {
      setCopilotBusy(false);
    }
  };
  return { handleCopilotSend, handleCopilotStop };
}
