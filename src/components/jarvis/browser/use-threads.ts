import { useEffect } from "react";
import { BrowserChatDto, WELCOME_MESSAGE } from "./browser-model";

import type { useBrowserData } from "./use-browser-data";
import type { useBrowserState } from "./use-browser-state";
import type { useLiveSession } from "./use-live-session";
export function useThreads({
  copilotEndRef,
  copilotMessages,
  setActiveChatId,
  loadChatMessages,
  setActiveSessionId,
  setLiveStatus,
  setLiveFrameB64,
  setLiveSteps,
  setChats,
  setCopilotMessages,
  setNotice,
  editingTitle,
  setEditingChatId,
  loadChats,
  activeChatId,
  chats,
  fetchData,
  chatSearch,
}: Pick<
  ReturnType<typeof useBrowserState>,
  | "copilotEndRef"
  | "copilotMessages"
  | "setActiveChatId"
  | "setActiveSessionId"
  | "setChats"
  | "setCopilotMessages"
  | "setNotice"
  | "editingTitle"
  | "setEditingChatId"
  | "activeChatId"
  | "chats"
  | "chatSearch"
> &
  Pick<
    ReturnType<typeof useBrowserData>,
    "loadChatMessages" | "loadChats" | "fetchData"
  > &
  Pick<
    ReturnType<typeof useLiveSession>,
    "setLiveStatus" | "setLiveFrameB64" | "setLiveSteps"
  >) {
  useEffect(() => {
    const end = copilotEndRef.current;
    const list = end?.parentElement;
    list?.scrollTo({ top: list.scrollHeight });
  }, [copilotMessages, copilotEndRef]);

  const selectChat = async (chat: BrowserChatDto) => {
    setActiveChatId(chat.id);
    await loadChatMessages(chat.id);
    if (chat.browserSessionId) {
      setActiveSessionId(chat.browserSessionId);
      setLiveStatus(chat.browserSessionStatus || "idle");
    } else {
      setActiveSessionId(null);
      setLiveStatus("idle");
      setLiveFrameB64(null);
      setLiveSteps([]);
    }
  };

  const handleCreateChat = async (): Promise<string | null> => {
    try {
      const res = await fetch("/api/browser/chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "New Browser Chat" }),
      });
      if (!res.ok) return null;
      const created = (await res.json()) as BrowserChatDto;
      setChats((prev) => [created, ...prev]);
      setActiveChatId(created.id);
      setCopilotMessages([WELCOME_MESSAGE]);
      setActiveSessionId(null);
      setLiveStatus("idle");
      setLiveFrameB64(null);
      setLiveSteps([]);
      return created.id;
    } catch {
      setNotice({ tone: "bad", text: "Failed to create browser chat." });
      return null;
    }
  };

  const handleRenameChat = async (chatId: string) => {
    const clean = editingTitle.trim();
    setEditingChatId(null);
    if (!clean) return;
    try {
      const res = await fetch(
        `/api/browser/chats/${encodeURIComponent(chatId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: clean }),
        },
      );
      if (res.ok) {
        const updated = (await res.json()) as BrowserChatDto;
        setChats((prev) =>
          prev.map((c) => (c.id === chatId ? { ...c, ...updated } : c)),
        );
      }
    } catch {
      setNotice({ tone: "bad", text: "Failed to rename browser chat." });
    }
  };

  const handleTogglePinChat = async (chat: BrowserChatDto) => {
    try {
      const res = await fetch(
        `/api/browser/chats/${encodeURIComponent(chat.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pinned: !chat.pinned }),
        },
      );
      if (res.ok) {
        await loadChats(activeChatId);
      }
    } catch {
      setNotice({ tone: "bad", text: "Failed to update browser chat." });
    }
  };

  const handleDeleteChat = async (chatId: string) => {
    try {
      const res = await fetch(
        `/api/browser/chats/${encodeURIComponent(chatId)}`,
        { method: "DELETE" },
      );
      if (res.ok) {
        const remaining = chats.filter((c) => c.id !== chatId);
        setChats(remaining);
        if (activeChatId === chatId) {
          const next = remaining[0] ?? null;
          if (next) {
            await selectChat(next);
          } else {
            setActiveChatId(null);
            setCopilotMessages([WELCOME_MESSAGE]);
            setActiveSessionId(null);
            setLiveStatus("idle");
            setLiveFrameB64(null);
            setLiveSteps([]);
          }
        }
        await fetchData();
      }
    } catch {
      setNotice({ tone: "bad", text: "Failed to delete browser chat." });
    }
  };

  const filteredChats = chatSearch.trim()
    ? chats.filter((c) =>
        c.title.toLowerCase().includes(chatSearch.trim().toLowerCase()),
      )
    : chats;
  return {
    handleCreateChat,
    filteredChats,
    handleRenameChat,
    selectChat,
    handleTogglePinChat,
    handleDeleteChat,
  };
}
