import type { BrowserProviderOptionDto } from "@/components/jarvis/types";
import { useCallback, useEffect } from "react";
import {
  ACTIVE_SESSION_STATUSES,
  BrowserChatDto,
  CopilotMessage,
  ProviderConfig,
  Session,
  SiteConfig,
  SiteConnection,
  VaultEntry,
  WELCOME_MESSAGE,
} from "./browser-model";

import type { useBrowserState } from "./use-browser-state";
import type { useLiveSession } from "./use-live-session";
import type { useTrackedJobs } from "./use-tracked-jobs";
export function useBrowserData({
  setCopilotMessages,
  setNotice,
  setChats,
  setActiveChatId,
  fetchJobs,
  setSessions,
  setSiteConfigs,
  setProviderConfigs,
  setConnections,
  setVaultEntries,
  setAvailableEngines,
  setIsLoading,
  setActiveTab,
  career,
  setActiveSessionId,
  setLiveStatus,
}: Pick<
  ReturnType<typeof useBrowserState>,
  | "setCopilotMessages"
  | "setNotice"
  | "setChats"
  | "setActiveChatId"
  | "setSessions"
  | "setSiteConfigs"
  | "setProviderConfigs"
  | "setConnections"
  | "setVaultEntries"
  | "setAvailableEngines"
  | "setIsLoading"
  | "setActiveTab"
  | "career"
  | "setActiveSessionId"
> &
  Pick<ReturnType<typeof useTrackedJobs>, "fetchJobs"> &
  Pick<ReturnType<typeof useLiveSession>, "setLiveStatus">) {
  const loadChatMessages = useCallback(
    async (chatId: string) => {
      try {
        const res = await fetch(
          `/api/browser/chats/${encodeURIComponent(chatId)}/messages`,
          { cache: "no-store" },
        );
        if (!res.ok) return;
        const rows = (await res.json()) as CopilotMessage[];
        setCopilotMessages(rows.length > 0 ? rows : [WELCOME_MESSAGE]);
      } catch {
        setNotice({
          tone: "bad",
          text: "Failed to load browser chat history.",
        });
      }
    },
    [setCopilotMessages, setNotice],
  );

  const loadChats = useCallback(
    async (preferredId?: string | null) => {
      try {
        const res = await fetch("/api/browser/chats", { cache: "no-store" });
        if (!res.ok) return [];
        const list = (await res.json()) as BrowserChatDto[];
        setChats(list);
        if (preferredId && list.some((c) => c.id === preferredId)) {
          setActiveChatId(preferredId);
        }
        return list;
      } catch {
        return [];
      }
    },
    [setActiveChatId, setChats],
  );

  const loadWorkspace = useCallback(
    (signal?: AbortSignal) => {
      return Promise.all([
        fetch("/api/browser/sessions", { signal, cache: "no-store" }),
        fetch("/api/browser/sites", { signal, cache: "no-store" }),
        fetch("/api/browser/providers", { signal, cache: "no-store" }).catch(
          () => null,
        ),
        fetch("/api/browser/connections", { signal, cache: "no-store" }),
        fetch("/api/browser/vault", { signal, cache: "no-store" }),
        fetch("/api/browser/providers/available", {
          signal,
          cache: "no-store",
        }).catch(() => null),
        fetch("/api/browser/chats", { signal, cache: "no-store" }),
      ]).then(async ([sRes, scRes, pRes, cRes, vRes, avRes, chRes]) => {
        if (signal?.aborted) return;
        let sessionList: Session[] = [];
        if (sRes.ok) {
          sessionList = (await sRes.json()) as Session[];
          setSessions(sessionList);
        }
        if (scRes.ok) setSiteConfigs((await scRes.json()) as SiteConfig[]);
        if (pRes?.ok)
          setProviderConfigs((await pRes.json()) as ProviderConfig[]);
        if (cRes.ok) setConnections((await cRes.json()) as SiteConnection[]);
        if (vRes.ok) setVaultEntries((await vRes.json()) as VaultEntry[]);
        if (avRes?.ok) {
          const av = (await avRes.json()) as {
            options?: BrowserProviderOptionDto[];
          };
          if (Array.isArray(av.options)) setAvailableEngines(av.options);
        }

        let chatList: BrowserChatDto[] = [];
        if (chRes.ok) {
          chatList = (await chRes.json()) as BrowserChatDto[];
          setChats(chatList);
        }

        return { sessionList, chatList };
      });
    },
    [
      setSessions,
      setSiteConfigs,
      setProviderConfigs,
      setConnections,
      setVaultEntries,
      setAvailableEngines,
      setChats,
    ],
  );

  const fetchData = useCallback(async () => {
    try {
      await Promise.all([loadWorkspace(), fetchJobs()]);
    } catch {
      setNotice({ tone: "bad", text: "Failed to refresh browser data." });
    } finally {
      setIsLoading(false);
    }
  }, [loadWorkspace, fetchJobs, setNotice, setIsLoading]);

  useEffect(() => {
    let active = true;
    const requestedSession =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("session")
        : null;

    queueMicrotask(() => {
      if (!active) return;
      if (window.location.hash === "#profile") setActiveTab("profile");
      if (window.location.hash === "#jobs") setActiveTab("jobs");
      if (!career && window.location.hash === "#vault") setActiveTab("vault");
      void fetchJobs();
    });
    if (career)
      return () => {
        active = false;
      };
    const controller = new AbortController();
    loadWorkspace(controller.signal)
      .then(async (snapshot) => {
        if (!active || !snapshot) return;
        const { sessionList, chatList } = snapshot;
        if (requestedSession) {
          setActiveSessionId(requestedSession);
          setActiveTab("live");
          setLiveStatus(
            sessionList.find((row) => row.id === requestedSession)?.status ??
              "queued",
          );
          const matchedChat = chatList.find(
            (c) => c.browserSessionId === requestedSession,
          );
          if (matchedChat) {
            setActiveChatId(matchedChat.id);
            await loadChatMessages(matchedChat.id);
          }
        } else if (chatList.length > 0) {
          const firstChat = chatList[0];
          if (firstChat) {
            setActiveChatId(firstChat.id);
            await loadChatMessages(firstChat.id);
            if (
              firstChat.browserSessionId &&
              firstChat.browserSessionStatus &&
              ACTIVE_SESSION_STATUSES.has(firstChat.browserSessionStatus)
            ) {
              setActiveSessionId(firstChat.browserSessionId);
              setLiveStatus(firstChat.browserSessionStatus);
            }
          }
        }
      })
      .catch(() => {
        if (active) {
          setNotice({
            tone: "bad",
            text: "Failed to load browser automation data.",
          });
        }
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    career,
    fetchJobs,
    loadChatMessages,
    loadWorkspace,
    setActiveChatId,
    setActiveSessionId,
    setActiveTab,
    setIsLoading,
    setLiveStatus,
    setNotice,
  ]);
  return { loadChatMessages, loadChats, fetchData };
}
