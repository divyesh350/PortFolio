import { type JarvisBannerNotice } from "@/components/jarvis/jarvis-hud-nav";
import type { BrowserProviderOptionDto } from "@/components/jarvis/types";
import { usePathname, useRouter } from "next/navigation";
import { useRef, useState } from "react";
import {
  BrowserChatDto,
  CopilotMessage,
  ProviderConfig,
  Session,
  SiteConfig,
  SiteConnection,
  VaultEntry,
  WELCOME_MESSAGE,
} from "./browser-model";

export function useBrowserState() {
  const career = usePathname() === "/career";

  const router = useRouter();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [siteConfigs, setSiteConfigs] = useState<SiteConfig[]>([]);
  const [providerConfigs, setProviderConfigs] = useState<ProviderConfig[]>([]);
  const [availableEngines, setAvailableEngines] = useState<
    BrowserProviderOptionDto[]
  >([]);
  const [connections, setConnections] = useState<SiteConnection[]>([]);
  const [vaultEntries, setVaultEntries] = useState<VaultEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [notice, setNotice] = useState<JarvisBannerNotice | null>(null);
  const [activeTab, setActiveTab] = useState<
    "live" | "jobs" | "sessions" | "vault" | "profile" | "sites" | "providers"
  >(career ? "jobs" : "live");

  // Multi-chat sidebar state (mirrors /chat page)
  const [chats, setChats] = useState<BrowserChatDto[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [chatSearch, setChatSearch] = useState("");
  const [editingChatId, setEditingChatId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");

  // Live Dock state
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [videoSession, setVideoSession] = useState<string | null>(null);

  // JARVIS Browser Copilot chat state
  const [copilotMessages, setCopilotMessages] = useState<CopilotMessage[]>([
    WELCOME_MESSAGE,
  ]);
  const [copilotInput, setCopilotInput] = useState("");
  const [copilotBusy, setCopilotBusy] = useState(false);

  const copilotEndRef = useRef<HTMLDivElement | null>(null);

  const copilotAbortRef = useRef<AbortController | null>(null);
  return {
    activeSessionId,
    videoSession,
    setCopilotMessages,
    setNotice,
    setChats,
    setActiveChatId,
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
    copilotEndRef,
    copilotMessages,
    editingTitle,
    setEditingChatId,
    activeChatId,
    chats,
    chatSearch,
    copilotAbortRef,
    setCopilotBusy,
    copilotInput,
    copilotBusy,
    setCopilotInput,
    router,
    sessions,
    vaultEntries,
    availableEngines,
    connections,
    notice,
    activeTab,
    siteConfigs,
    desktopSidebarOpen,
    mobileDrawerOpen,
    setDesktopSidebarOpen,
    setMobileDrawerOpen,
    setChatSearch,
    editingChatId,
    setEditingTitle,
    setVideoSession,
    isLoading,
    providerConfigs,
  };
}
