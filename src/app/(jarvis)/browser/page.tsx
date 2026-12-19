/**
 * @file page.tsx
 * @description JARVIS Browser Automation Control — Live CDP Screencast Dock with
 *              Multi-Chat Copilot threads, user-command Start/Stop sessions, dynamic URL
 *              resolution, Take Over login, Connected Sites, and Job Applier Profile.
 */

"use client";
import { usePathname, useRouter } from "next/navigation";
import { LiveBrowser } from "@/components/jarvis/live-browser";
import { RequestActions } from "@/components/jarvis/request-actions";

import { useState, useEffect, useCallback, useRef } from "react";
import {
  Bot,
  Briefcase,
  Check,
  ExternalLink,
  Globe,
  Hand,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  ShieldCheck,
  Square,
  Trash2,
  UserCheck,
  X,
} from "lucide-react";
import {
  JarvisPageShell,
  JarvisStatusBanner,
  type JarvisBannerNotice,
} from "@/components/jarvis/jarvis-hud-nav";
import { PageHeader } from "@/components/admin/page-header";
import type {
  BrowserProviderOptionDto,
  JobApplicationDto,
} from "@/components/jarvis/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { StatStrip, type StatStripItem } from "@/components/ui/stat-strip";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { cn } from "@/lib/cn";
import { formatIstDateTime, formatIstTime } from "@/lib/ist-format";

interface Session {
  id: string;
  provider: string;
  providerUsed?: string | null;
  site: string;
  sourceUrl?: string | null;
  targetUrl?: string | null;
  sessionKind?: string;
  status: string;
  stage?: string | null;
  stepLogJson?: { steps?: Array<{ ts: string; message: string }> } | null;
  startedAt: string;
  endedAt: string | null;
}

interface SiteConfig {
  site: string;
  mode: string;
  dailyCap: number;
  provider: string;
}

interface ProviderConfig {
  id: string;
  provider: string;
  enabled: boolean;
  priority: number;
  monthlyBudgetMicros: number;
  spentMicros: number;
}

interface SiteConnection {
  id: string;
  site: string;
  loginState: string;
  authMode: string;
  accountLabel: string | null;
  providerName?: string | null;
}

interface VaultEntry {
  id: string;
  site: string;
  domainFilter: string;
  cookieCount: number;
  expiresAt: string;
  revokedAt: string | null;
}

type ResumeReview = {
  fields: Partial<CandidateProfile>;
  roles: { title: string; reason: string; gap: string }[];
  summary: string;
};

function localSite(raw: string) {
  const value = raw.trim();
  if (!value) return null;
  try {
    const url = new URL(value.includes("://") ? value : "https://" + value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      !url.hostname.includes(".")
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

interface CandidateProfile {
  fullName: string;
  email: string;
  phone: string;
  location: string;
  linkedinUrl: string;
  githubUrl: string;
  portfolioUrl: string;
  yearsExperience: string;
  currentTitle: string;
  noticePeriod: string;
  expectedSalary: string;
  workAuthorization: string;
  targetRoles: string;
  preferredLocations: string;
  workModes: string;
  skills: string;
  targetSalaryMin: string;
  targetSalaryCurrency: string;
}

interface JobReadiness {
  readyForDiscovery: boolean;
  readyForDrafting: boolean;
  missingCoreFields: string[];
  missingPreferenceFields: string[];
  resumeVersion: number | null;
  skills: string[];
}

interface BrowserChoiceOption {
  id: string;
  name: string;
  kind: "local" | "cloud";
  configured: boolean;
  cost?: string | null;
  recommended?: boolean;
  missingKey?: string | null;
}

interface CopilotMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  needsInput?: boolean;
  missingFields?: string[];
  actionExecuted?: string | null;
  pendingUrl?: string | null;
  pendingInstruction?: string | null;
  browserOptions?: BrowserChoiceOption[];
}

interface BrowserChatDto {
  id: string;
  title: string;
  pinned: boolean;
  archived: boolean;
  messageCount?: number;
  browserSessionId?: string | null;
  browserSessionStatus?: string | null;
  lastMessageAt: string;
  createdAt: string;
}

const ACTIVE_SESSION_STATUSES = new Set([
  "queued",
  "running",
  "paused",
  "takeover",
  "review",
]);

const TERMINAL_SESSION_STATUSES = new Set([
  "stopped",
  "completed",
  "submitted",
  "failed",
  "idle_expired",
]);

const WELCOME_MESSAGE: CopilotMessage = {
  id: "welcome",
  role: "assistant",
  content:
    'Tell me what to open or do in the browser. Say "start <site or url>" to launch a session and "stop" anytime to close it.',
};

export default function BrowserPage() {
  const career = usePathname() === "/career";
  const router = useRouter();
  const [scout, setScout] = useState<{
    enabled: boolean;
    last: string | null;
  } | null>(null);
  const [scoutBusy, setScoutBusy] = useState(false);
  const [scoutError, setScoutError] = useState(false);
  const syncScout = useCallback(async (enabled?: boolean) => {
    setScoutBusy(true);
    try {
      const res = await fetch(
        "/api/browser/jobs/scout" +
          (enabled === undefined ? "" : "?enabled=" + enabled),
        { method: enabled === undefined ? "GET" : "PUT", cache: "no-store" },
      );
      if (!res.ok) throw new Error();
      const state = await res.json();
      if (typeof state.enabled !== "boolean") throw new Error();
      setScout(state);
      setScoutError(false);
    } catch {
      setScoutError(true);
      setScout(null);
    } finally {
      setScoutBusy(false);
    }
  }, []);
  useEffect(() => {
    void syncScout();
  }, [syncScout]);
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
  const [jobsError, setJobsError] = useState("");
  const [jobsLoaded, setJobsLoaded] = useState(false);
  const jobsRequest = useRef(0);
  const [jobs, setJobs] = useState<JobApplicationDto[]>([]);
  const [jobReadiness, setJobReadiness] = useState<JobReadiness | null>(null);
  const [jobStatusFilter, setJobStatusFilter] = useState<string>("all");
  const [jobSearch, setJobSearch] = useState("");
  const [jobRoleQuery, setJobRoleQuery] = useState("");
  const [jobLocQuery, setJobLocQuery] = useState("");
  const [jobDraftUrl, setJobDraftUrl] = useState("");
  const [jobsBusy, setJobsBusy] = useState(false);
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [jobCoverDraft, setJobCoverDraft] = useState("");
  const [jobNotesDraft, setJobNotesDraft] = useState("");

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
  const [liveFrameB64, setLiveFrameB64] = useState<string | null>(null);
  const [review, setReview] = useState<{
    sessionId: string;
    id?: string;
    stage: string;
    site: string;
    answers: Record<string, string>;
    missing: string[];
  } | null>(null);
  const [deciding, setDeciding] = useState(false);
  const [resolved, setResolved] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState<string>("idle");
  const livePageSessionId =
    liveStatus !== "queued" && ACTIVE_SESSION_STATUSES.has(liveStatus)
      ? activeSessionId
      : null;
  const [liveSteps, setLiveSteps] = useState<
    Array<{ ts: string; message: string }>
  >([]);
  const imgRef = useRef<HTMLImageElement | null>(null);

  // JARVIS Browser Copilot chat state
  const [copilotMessages, setCopilotMessages] = useState<CopilotMessage[]>([
    WELCOME_MESSAGE,
  ]);
  const [copilotInput, setCopilotInput] = useState("");
  const [copilotBusy, setCopilotBusy] = useState(false);
  const copilotEndRef = useRef<HTMLDivElement | null>(null);
  const copilotAbortRef = useRef<AbortController | null>(null);

  // Managed sign-in
  const [signInUrl, setSignInUrl] = useState("");
  const [cookieActionBusy, setCookieActionBusy] = useState(false);
  const [profileMessage, setProfileMessage] =
    useState<JarvisBannerNotice | null>(null);
  const [profileAttempt, setProfileAttempt] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [now, setNow] = useState(0);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 30000);
    return () => window.clearInterval(timer);
  }, []);
  const usable = (v: VaultEntry) =>
    !v.revokedAt && v.cookieCount > 0 && Date.parse(v.expiresAt) > now;

  // Candidate Profile
  const [profileSaving, setProfileSaving] = useState(false);
  const [savedProfile, setSavedProfile] = useState<{ version: number } | null>(
    null,
  );
  const [profileLoadError, setProfileLoadError] = useState("");
  const [profile, setProfile] = useState<CandidateProfile>({
    fullName: "",
    email: "",
    phone: "",
    location: "",
    linkedinUrl: "",
    githubUrl: "",
    portfolioUrl: "",
    yearsExperience: "",
    currentTitle: "",
    noticePeriod: "",
    expectedSalary: "",
    workAuthorization: "",
    targetRoles: "",
    preferredLocations: "",
    workModes: "remote, hybrid, onsite",
    skills: "",
    targetSalaryMin: "",
    targetSalaryCurrency: "INR",
  });

  useEffect(() => {
    const controller = new AbortController();
    const loadProfile = async () => {
      try {
        const res = await fetch("/api/browser/candidate-profile", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(
            res.status === 401 || res.status === 403
              ? "Sign in again to load your candidate profile."
              : res.status === 503
                ? "Profile unavailable. Check database migrations on the active server."
                : "Could not load your candidate profile. Retry to reconnect.",
          );
        }
        const cp = (await res.json()) as Record<string, unknown>;
        if (controller.signal.aborted) return;
        if (typeof cp.version !== "number")
          throw new Error("Invalid profile version.");
        setSavedProfile({ version: cp.version });
        setProfile({
          fullName: String(cp.fullName ?? ""),
          email: String(cp.email ?? ""),
          phone: String(cp.phone ?? ""),
          location: String(cp.location ?? ""),
          linkedinUrl: String(cp.linkedinUrl ?? ""),
          githubUrl: String(cp.githubUrl ?? ""),
          portfolioUrl: String(cp.portfolioUrl ?? ""),
          yearsExperience:
            cp.yearsExperience != null ? String(cp.yearsExperience) : "",
          currentTitle: String(cp.currentTitle ?? ""),
          noticePeriod: String(cp.noticePeriod ?? ""),
          expectedSalary: String(cp.expectedSalary ?? ""),
          workAuthorization: String(cp.workAuthorization ?? ""),
          targetRoles: Array.isArray(cp.targetRoles)
            ? cp.targetRoles.join(", ")
            : String(cp.targetRoles ?? ""),
          preferredLocations: Array.isArray(cp.preferredLocations)
            ? cp.preferredLocations.join(", ")
            : String(cp.preferredLocations ?? ""),
          workModes: Array.isArray(cp.workModes)
            ? cp.workModes.join(", ")
            : String(cp.workModes ?? "remote, hybrid, onsite"),
          skills: Array.isArray(cp.skills)
            ? cp.skills.join(", ")
            : String(cp.skills ?? ""),
          targetSalaryMin:
            cp.targetSalaryMin != null ? String(cp.targetSalaryMin) : "",
          targetSalaryCurrency: String(cp.targetSalaryCurrency ?? "INR"),
        });
      } catch (error) {
        if (!controller.signal.aborted) {
          setProfileLoadError(
            error instanceof Error
              ? error.message
              : "Could not load your candidate profile.",
          );
        }
      }
    };
    setProfileLoadError("");
    void loadProfile();
    return () => controller.abort();
  }, [profileAttempt]);

  const loadChatMessages = useCallback(async (chatId: string) => {
    try {
      const res = await fetch(
        `/api/browser/chats/${encodeURIComponent(chatId)}/messages`,
        { cache: "no-store" },
      );
      if (!res.ok) return;
      const rows = (await res.json()) as CopilotMessage[];
      setCopilotMessages(rows.length > 0 ? rows : [WELCOME_MESSAGE]);
    } catch {
      setNotice({ tone: "bad", text: "Failed to load browser chat history." });
    }
  }, []);

  const loadChats = useCallback(async (preferredId?: string | null) => {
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
  }, []);

  const fetchJobs = useCallback(async () => {
    const request = ++jobsRequest.current;
    try {
      const res = await fetch("/api/browser/jobs", { cache: "no-store" });
      if (!res.ok) throw new Error();
      const data = (await res.json()) as {
        jobs?: JobApplicationDto[];
        readiness?: JobReadiness | null;
        readinessError?: string;
      };
      if (request !== jobsRequest.current) return;
      if (!Array.isArray(data.jobs)) throw new Error();
      setJobs(data.jobs);
      setJobsLoaded(true);
      setJobReadiness(data.readiness ?? null);
      setJobsError(data.readinessError ?? "");
    } catch {
      if (request !== jobsRequest.current) return;
      setJobReadiness(null);
      setJobsError(
        "Could not refresh tracked jobs. Any visible results may be outdated.",
      );
    }
  }, []);

  const fetchData = useCallback(async () => {
    try {
      const [sRes, scRes, pRes, cRes, vRes, avRes, chRes] = await Promise.all([
        fetch("/api/browser/sessions", { cache: "no-store" }),
        fetch("/api/browser/sites", { cache: "no-store" }),
        fetch("/api/browser/providers", { cache: "no-store" }).catch(
          () => null,
        ),
        fetch("/api/browser/connections", { cache: "no-store" }),
        fetch("/api/browser/vault", { cache: "no-store" }),
        fetch("/api/browser/providers/available", {
          cache: "no-store",
        }).catch(() => null),
        fetch("/api/browser/chats", { cache: "no-store" }),
        fetchJobs(),
      ]);
      if (sRes.ok) {
        setSessions((await sRes.json()) as Session[]);
      }
      if (scRes.ok) setSiteConfigs((await scRes.json()) as SiteConfig[]);
      if (pRes?.ok) setProviderConfigs((await pRes.json()) as ProviderConfig[]);
      if (cRes.ok) setConnections((await cRes.json()) as SiteConnection[]);
      if (vRes.ok) setVaultEntries((await vRes.json()) as VaultEntry[]);
      if (avRes?.ok) {
        const av = (await avRes.json()) as {
          options?: BrowserProviderOptionDto[];
          recommended?: string;
        };
        if (Array.isArray(av.options)) setAvailableEngines(av.options);
      }
      if (chRes.ok) {
        setChats((await chRes.json()) as BrowserChatDto[]);
      }
    } catch {
      setNotice({
        tone: "bad",
        text: "Failed to load browser automation data.",
      });
    } finally {
      setIsLoading(false);
    }
  }, [fetchJobs]);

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
    Promise.all([
      fetch("/api/browser/sessions", { cache: "no-store" }),
      fetch("/api/browser/sites", { cache: "no-store" }),
      fetch("/api/browser/providers", { cache: "no-store" }).catch(() => null),
      fetch("/api/browser/connections", { cache: "no-store" }),
      fetch("/api/browser/vault", { cache: "no-store" }),
      fetch("/api/browser/providers/available", { cache: "no-store" }).catch(
        () => null,
      ),
      fetch("/api/browser/chats", { cache: "no-store" }),
    ])
      .then(async ([sRes, scRes, pRes, cRes, vRes, avRes, chRes]) => {
        if (!active) return;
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
    };
  }, [career, fetchJobs, loadChatMessages]);

  // Subscribe to SSE screencast frames + resilient frame polling fallback for activeSessionId
  useEffect(() => {
    if (!activeSessionId) {
      setLiveFrameB64(null);
      setLiveStatus("idle");
      setLiveSteps([]);
      return;
    }
    let cancelled = false;
    let pollTimer: number | null = null;
    const videoActive = videoSession === activeSessionId;
    let es: EventSource | null = null;
    setLiveFrameB64(null);

    const stopStreaming = () => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
      if (es !== null) {
        es.close();
        es = null;
      }
    };

    const fetchLatestFrame = async () => {
      try {
        const res = await fetch(
          `/api/browser/sessions/${activeSessionId}/frame${videoActive ? "?metadata=1" : ""}`,
          { cache: "no-store" },
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          imageBase64?: string | null;
          stage?: string;
          targetUrl?: string;
          submitProposalId?: string;
          applicationReview?: {
            answers?: Record<string, string>;
            unknownQuestions?: string[];
          };
          status?: string;
          stepLogJson?: { steps?: Array<{ ts: string; message: string }> };
        };
        if (cancelled) return;
        setReview(
          data.applicationReview
            ? {
                sessionId: activeSessionId,
                id:
                  data.status === "review" ? data.submitProposalId : undefined,
                stage: data.stage ?? "",
                site: data.targetUrl ?? "",
                answers: data.applicationReview.answers ?? {},
                missing: data.applicationReview.unknownQuestions ?? [],
              }
            : null,
        );
        if (data.imageBase64) setLiveFrameB64(data.imageBase64);
        if (data.status) {
          setLiveStatus(data.status);
          if (TERMINAL_SESSION_STATUSES.has(data.status)) {
            stopStreaming();
          }
        }
        if (data.stepLogJson?.steps) setLiveSteps(data.stepLogJson.steps);
      } catch {
        // ignore transient polling errors
      }
    };

    void fetchLatestFrame();
    pollTimer = window.setInterval(() => {
      void fetchLatestFrame();
    }, 2000);

    if (videoActive)
      return () => {
        cancelled = true;
        stopStreaming();
      };
    es = new EventSource(`/api/browser/sessions/${activeSessionId}/stream`);
    es.addEventListener("snapshot", (ev) => {
      try {
        const data = JSON.parse(ev.data) as {
          session?: Session;
          imageBase64?: string | null;
        };
        if (data.imageBase64) setLiveFrameB64(data.imageBase64);
        if (data.session) {
          setLiveStatus(data.session.status);
          setLiveSteps(data.session.stepLogJson?.steps ?? []);
          if (TERMINAL_SESSION_STATUSES.has(data.session.status)) {
            stopStreaming();
          }
        }
      } catch {
        // ignore
      }
    });
    es.addEventListener("frame", (ev) => {
      try {
        const data = JSON.parse(ev.data) as {
          type?: string;
          imageBase64?: string;
          status?: string;
          stepLogJson?: { steps?: Array<{ ts: string; message: string }> };
        };
        if (data.imageBase64) setLiveFrameB64(data.imageBase64);
        if (data.status) {
          setLiveStatus(data.status);
          if (TERMINAL_SESSION_STATUSES.has(data.status)) {
            stopStreaming();
          }
        }
        if (data.stepLogJson?.steps) setLiveSteps(data.stepLogJson.steps);
      } catch {
        // ignore
      }
    });
    return () => {
      cancelled = true;
      stopStreaming();
    };
  }, [activeSessionId, videoSession]);

  useEffect(() => {
    copilotEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [copilotMessages]);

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

  const sendControl = async (
    action: string,
    extra: Record<string, unknown> = {},
    targetSessionId?: string,
  ) => {
    const sid = targetSessionId ?? activeSessionId;
    if (!sid) return;
    await fetch(`/api/browser/sessions/${sid}/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...extra }),
    });
    if ((action === "kill" || action === "stop") && sid === activeSessionId) {
      setLiveStatus("stopped");
      setActiveSessionId(null);
      setLiveFrameB64(null);
      setLiveSteps([]);
    }
    if (action !== "input") {
      await fetchData();
    }
  };

  async function decideApplication(action: "approve" | "reject") {
    if (!review?.id || review.sessionId !== activeSessionId || deciding) return;
    setDeciding(true);
    try {
      const res = await fetch(
        "/api/jarvis/proposals/" + encodeURIComponent(review.id) + "/decide",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        },
      );
      if (!res.ok) throw new Error();
      setResolved(review.id);
      setNotice({
        tone: "ok",
        text:
          action === "reject"
            ? "Application rejected."
            : "Approved. Wait for submission confirmation in the activity log.",
      });
    } catch {
      setNotice({
        tone: "bad",
        text: "Could not confirm the decision. Check session status before retrying.",
      });
    } finally {
      setDeciding(false);
    }
  }

  const handleDeleteSession = async (sessionId: string) => {
    const res = await fetch(`/api/browser/sessions/${sessionId}`, {
      method: "DELETE",
    });
    if (res.ok) {
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
        setLiveStatus("idle");
        setLiveFrameB64(null);
        setLiveSteps([]);
      }
      await fetchData();
    }
  };

  const openCookieSignIn = async (url: string) => {
    if (!url.trim() || cookieActionBusy) return;
    try {
      const target = new URL(
        url.includes("://") ? url.trim() : "https://" + url.trim(),
      );
      if (
        target.protocol !== "https:" ||
        target.username ||
        target.password ||
        !target.hostname.includes(".")
      )
        throw new Error();
      url = target.href;
    } catch {
      setNotice({
        tone: "bad",
        text: "Enter a public HTTPS site without embedded credentials.",
      });
      return;
    }
    setCookieActionBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/browser/launch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: url.trim(),
          sessionKind: "cookie_capture",
        }),
      });
      const data = (await res.json()) as {
        sessionId?: string;
        detail?: string;
      };
      if (!res.ok || !data.sessionId) {
        throw new Error(data.detail || "Could not open the sign-in browser.");
      }
      setLiveFrameB64(null);
      setLiveSteps([]);
      setLiveStatus("queued");
      setActiveSessionId(data.sessionId);
      setActiveTab("live");
      setNotice({
        tone: "ok",
        text: "Sign in inside the live browser, then select Save session.",
      });
    } catch (error) {
      setNotice({
        tone: "bad",
        text:
          error instanceof Error ? error.message : "Could not open sign-in.",
      });
    } finally {
      setCookieActionBusy(false);
    }
  };

  const handleCaptureCookies = async () => {
    if (!activeSessionId || cookieActionBusy) return;
    setCookieActionBusy(true);
    try {
      const res = await fetch(
        `/api/browser/sessions/${activeSessionId}/capture-cookies`,
        { method: "POST" },
      );
      const data = (await res.json()) as {
        ok: boolean;
        cookieCount?: number;
        site?: string;
        error?: string;
        detail?: string;
      };
      if (res.ok && data.ok && data.site && (data.cookieCount ?? 0) > 0) {
        setNotice({
          tone: "ok",
          text: `Session saved for ${data.site}. Reopen the site to check sign-in.`,
        });
        await fetchData();
      } else {
        setNotice({
          tone: "bad",
          text:
            data.error ||
            data.detail ||
            "No session saved. Complete sign-in first and try again.",
        });
      }
    } catch {
      setNotice({
        tone: "bad",
        text: "Could not reach the browser to save this session.",
      });
    } finally {
      setCookieActionBusy(false);
    }
  };

  const reloadLivePage = async () => {
    if (!activeSessionId) return;
    try {
      const res = await fetch(
        `/api/browser/sessions/${activeSessionId}/control`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "reload", waitForAck: true }),
        },
      );
      const result = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !result.ok) {
        setNotice({ tone: "bad", text: result.error || "Page reload failed." });
      }
    } catch {
      setNotice({
        tone: "bad",
        text: "Could not reach the browser to reload.",
      });
    }
  };

  const handleRevokeVault = async (id: string) => {
    try {
      const res = await fetch("/api/browser/vault/" + encodeURIComponent(id), {
        method: "DELETE",
      });
      if (!res.ok) throw new Error();
      setVaultEntries((rows) => rows.filter((row) => row.id !== id));
      setNotice({
        tone: "ok",
        text: "Saved session disconnected. Close any open tabs separately.",
      });
      await fetchData();
    } catch {
      setNotice({
        tone: "bad",
        text: "Could not confirm disconnection. Refresh and try again.",
      });
    }
  };

  const [resumeReview, setResumeReview] = useState<ResumeReview | null>(null);
  const [resumeBusy, setResumeBusy] = useState(false);
  const [resumeError, setResumeError] = useState("");
  const [showDetails, setShowDetails] = useState(false);
  const required = {
    fullName: "What name should applications use?",
    email: "Which email should employers use?",
    phone: "Which phone number should employers use?",
    location: "What city are you based in?",
    currentTitle: "What is your current or most recent role?",
    skills: "Which skills should I match?",
    workModes: "Which work modes do you prefer?",
  };
  const gaps = (Object.keys(required) as (keyof typeof required)[]).filter(
    (key) => {
      const value = profile[key].trim();
      if (key === "email") return !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value);
      if (key === "phone")
        return (
          !/^\+?[0-9 ()-]+$/.test(value) ||
          !/^[0-9]{7,15}$/.test(value.replace(/\D/g, ""))
        );
      return !value;
    },
  );
  const siteHref = localSite(signInUrl);
  async function analyzeResume(file: File) {
    setResumeError("");
    setResumeReview(null);
    if (file.size > 8 * 1024 * 1024) {
      setResumeError("Choose a PDF up to 8 MB.");
      return;
    }
    setResumeBusy(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await fetch("/api/browser/candidate-profile/resume", {
        method: "POST",
        body,
        signal: AbortSignal.timeout(90000),
      });
      const data = await res.json();
      if (!res.ok || !data.fields || !Array.isArray(data.roles))
        throw new Error(
          typeof data.detail === "string"
            ? data.detail
            : "Could not read this resume.",
        );
      setResumeReview(data);
      setProfile((prev) => {
        const next = { ...prev };
        for (const key of Object.keys(prev) as (keyof CandidateProfile)[]) {
          if (!prev[key].trim() && typeof data.fields[key] === "string")
            next[key] = data.fields[key];
        }
        return next;
      });
      setDirty(true);
      setProfileMessage(null);
    } catch (error) {
      setResumeError(
        error instanceof Error ? error.message : "Could not analyze this PDF.",
      );
    } finally {
      setResumeBusy(false);
    }
  }

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (profileSaving || !savedProfile) return;
    setProfileSaving(true);
    setProfileMessage(null);
    try {
      const res = await fetch("/api/browser/candidate-profile", {
        method: "PUT",
        signal: AbortSignal.timeout(20_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...profile, version: savedProfile.version }),
      });
      if (res.ok) {
        const data = await res.json();
        const check = await fetch("/api/browser/candidate-profile", {
          cache: "no-store",
          signal: AbortSignal.timeout(10000),
        });
        const actual = check.ok ? await check.json() : null;
        const normalize = (key: string, value: unknown) => {
          if (
            [
              "targetRoles",
              "preferredLocations",
              "skills",
              "workModes",
            ].includes(key)
          ) {
            return JSON.stringify(
              Array.isArray(value)
                ? value
                : String(value ?? "")
                    .split(",")
                    .map((x) => x.trim())
                    .filter(Boolean),
            );
          }
          if (key === "targetSalaryMin" || key === "yearsExperience") {
            const raw = String(value ?? "")
              .trim()
              .replaceAll(",", "");
            return raw ? String(Number(raw)) : "";
          }
          return String(value ?? "");
        };
        if (
          !actual ||
          data.version !== savedProfile.version + 1 ||
          actual.version !== data.version ||
          Object.entries(profile).some(
            ([key, val]) => normalize(key, val) !== normalize(key, actual[key]),
          )
        ) {
          setProfileMessage({
            tone: "bad",
            text: "Could not verify the saved profile. Your draft is intact. Check your connection and reload before retrying.",
          });
          return;
        }
        setSavedProfile({ version: actual.version });
        if (resumeReview) setJobRoleQuery(actual.targetRoles?.[0] ?? "");
        setDirty(false);
        setProfileMessage({
          tone: "ok",
          text: "Candidate profile saved.",
        });
        void fetchJobs().catch(() =>
          setNotice({
            tone: "bad",
            text: "Refresh Jobs to see updated readiness.",
          }),
        );
      } else {
        const body = (await res.json().catch(() => ({}))) as {
          detail?: string | Array<{ loc?: string[] }>;
        };
        const fields = Array.isArray(body.detail)
          ? body.detail.map((issue) => issue.loc?.[1])
          : [];
        const invalidNumbers = [
          fields.includes("yearsExperience") && "Years of Experience",
          fields.includes("targetSalaryMin") && "Minimum Target Salary",
        ].filter(Boolean);
        setProfileMessage({
          tone: "bad",
          text: invalidNumbers.length
            ? `Enter a non-negative whole number for ${invalidNumbers.join(" and ")}.`
            : res.status === 401 || res.status === 403
              ? "Sign in again to save your candidate profile."
              : res.status === 409
                ? "Another session saved a newer profile. Copy your edits before reloading."
                : "Profile save failed. Your edits are still here.",
        });
      }
    } catch (error) {
      setProfileMessage({
        tone: "bad",
        text:
          error instanceof DOMException && error.name === "TimeoutError"
            ? "Save timed out. Your edits are still here. The server may have saved them."
            : "Could not reach the server. Your edits are still here.",
      });
    } finally {
      setProfileSaving(false);
    }
  };

  const handleDiscoverJobs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (dirty || profileSaving || resumeBusy) {
      setNotice({
        tone: "bad",
        text: "Review and save your profile before searching with the new details.",
      });
      setActiveTab("profile");
      return;
    }
    setJobsBusy(true);
    try {
      const res = await fetch("/api/browser/jobs/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: jobRoleQuery.trim() || null,
          location: jobLocQuery.trim() || null,
          limit: 8,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        reply?: string;
        needsInput?: boolean;
        jobs?: JobApplicationDto[];
      };
      if (!res.ok || !data.ok || data.needsInput) {
        setNotice({
          tone: "bad",
          text:
            data.reply ||
            "Job search failed. Check your connection and sign-in.",
        });
      } else {
        setNotice({
          tone: "ok",
          text:
            data.reply || `Discovered ${data.jobs?.length ?? 0} matching jobs.`,
        });
      }
      await fetchJobs();
    } catch {
      setNotice({ tone: "bad", text: "Job discovery request failed." });
    } finally {
      setJobsBusy(false);
    }
  };

  const handleDraftFromUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!jobDraftUrl.trim()) return;
    setJobsBusy(true);
    try {
      const res = await fetch("/api/browser/jobs/draft-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobUrl: jobDraftUrl.trim() }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        reply?: string;
        needsInput?: boolean;
      };
      if (!res.ok || !data.ok || data.needsInput) {
        setNotice({
          tone: "bad",
          text:
            data.reply ||
            "Could not prepare this draft. Check the posting URL and profile.",
        });
        return;
      }
      setNotice({
        tone: "ok",
        text: data.reply || "Application draft prepared.",
      });
      setJobDraftUrl("");
      await fetchJobs();
    } catch {
      setNotice({
        tone: "bad",
        text: "Could not confirm draft creation. Check the tracker before retrying.",
      });
    } finally {
      setJobsBusy(false);
    }
  };

  const handlePrepareJobDraft = async (jobId: string, launch = false) => {
    if (jobsBusy) return;
    if (dirty || profileSaving || !savedProfile) {
      setNotice({
        tone: "bad",
        text: "Load and save your candidate profile before preparing an application.",
      });
      setActiveTab("profile");
      return;
    }
    setNotice(null);
    setJobsBusy(true);
    try {
      const res = await fetch(
        `/api/browser/jobs/${encodeURIComponent(jobId)}/draft`,
        { method: "POST" },
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setNotice({
          tone: "bad",
          text: data.reply || "Could not prepare this application.",
        });
        return;
      }
      void fetchJobs().catch(() => undefined);
      if (!launch) {
        setNotice({ tone: "ok", text: data.reply });
        return;
      }
      const url = new URL(data.job.canonicalUrl || data.job.jobUrl);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        ![
          "jobs.lever.co",
          "boards.greenhouse.io",
          "job-boards.greenhouse.io",
          "jobs.ashbyhq.com",
        ].includes(url.host)
      ) {
        setNotice({
          tone: "bad",
          text: "Draft ready. Open this posting manually to continue.",
        });
        return;
      }
      if (
        !window.confirm(
          "Start assisted fill at " +
            url.host +
            " for " +
            data.job.role +
            " at " +
            data.job.company +
            "? The site may save profile details and resume data before submission. Final submission requires separate approval.",
        )
      )
        return;
      const response = await fetch("/api/browser/launch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: url.href,
          mode: "job_apply",
          sessionKind: "job_apply",
        }),
      });
      const session = await response.json();
      if (!response.ok || !session.sessionId) {
        setNotice({
          tone: "bad",
          text:
            typeof session.detail === "string"
              ? session.detail
              : "Draft ready. Could not start the browser.",
        });
        return;
      }
      if (career) {
        router.push(
          "/browser?session=" + encodeURIComponent(session.sessionId),
        );
        return;
      }
      setLiveFrameB64(null);
      setLiveSteps([]);
      setLiveStatus("queued");
      setActiveSessionId(session.sessionId);
      setActiveTab("live");
      setNotice({
        tone: "ok",
        text: "Assisted fill queued. Review the application before submission.",
      });
    } catch {
      setNotice({
        tone: "bad",
        text: "Could not confirm the operation. Check Jobs and Sessions before retrying.",
      });
    } finally {
      setJobsBusy(false);
    }
  };

  const handleUpdateJob = async (
    jobId: string,
    patch: {
      status?: string;
      notes?: string;
      coverNote?: string;
      followUpDays?: number;
    },
  ) => {
    const res = await fetch(`/api/browser/jobs/${encodeURIComponent(jobId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Application tracker updated." });
      setEditingJobId(null);
      await fetchJobs();
    } else {
      setNotice({ tone: "bad", text: "Could not update job record." });
    }
  };

  const toggleProvider = async (provider: ProviderConfig) => {
    const res = await fetch(`/api/browser/providers/${provider.provider}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !provider.enabled }),
    });
    if (res.ok) {
      setNotice({
        tone: "ok",
        text: `Provider '${provider.provider}' ${!provider.enabled ? "enabled" : "disabled"}.`,
      });
      await fetchData();
    }
  };

  const toggleSiteMode = async (cfg: SiteConfig) => {
    const nextMode = cfg.mode === "off" ? "assist" : "off";
    const res = await fetch(
      `/api/browser/sites/${encodeURIComponent(cfg.site)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: nextMode }),
      },
    );
    if (res.ok) {
      setNotice({ tone: "ok", text: `Site '${cfg.site}' set to ${nextMode}.` });
      await fetchData();
    }
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!imgRef.current || !activeSessionId) return;
    const rect = imgRef.current.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 1280;
    const y = ((e.clientY - rect.top) / rect.height) * 720;
    void sendControl("input", { input: { type: "click", x, y } });
  };

  const runningCount = sessions.filter((s) =>
    ["running", "takeover", "paused", "review"].includes(s.status),
  ).length;
  const activeVaultCount = now ? vaultEntries.filter(usable).length : 0;

  const filteredChats = chatSearch.trim()
    ? chats.filter((c) =>
        c.title.toLowerCase().includes(chatSearch.trim().toLowerCase()),
      )
    : chats;

  const stats: StatStripItem[] = [
    {
      id: "sessions",
      label: "Sessions",
      value: sessions.length,
      sublabel: `${runningCount} active now`,
      tone: runningCount > 0 ? "ok" : "default",
    },
    {
      id: "engines",
      label: "Browser Engines",
      value: `${availableEngines.filter((e) => e.configured).length}/4`,
      sublabel: "Docker, Browserless, Anchor, Kernel",
    },
    {
      id: "vault",
      label: "Saved sessions",
      value: activeVaultCount,
      sublabel: "Within retention period",
      tone: activeVaultCount > 0 ? "ok" : "default",
    },
    {
      id: "connections",
      label: "Site Auth",
      value: connections.length,
      sublabel: "Verified logins",
    },
  ];

  const statusTone = (status: string) => {
    if (
      status === "completed" ||
      status === "running" ||
      status === "submitted" ||
      status === "interview" ||
      status === "offer"
    )
      return "ok";
    if (status === "failed" || status === "rejected") return "bad";
    if (
      status === "takeover" ||
      status === "review" ||
      status === "pending" ||
      status === "awaiting_approval" ||
      status === "drafting"
    )
      return "signal";
    return "default";
  };

  return (
    <JarvisPageShell>
      <PageHeader
        eyebrow={
          career ? "JARVIS · Job search" : "JARVIS · Execution & Job Applier"
        }
        title={career ? "Career" : "Browser & Career"}
        description={
          career
            ? "Find openings, review your profile and track applications."
            : "Connect sites, manage live sessions and prepare job applications for review."
        }
      />

      <JarvisStatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      {!career && <StatStrip items={stats} className="mb-6" />}
      {career && jobsLoaded && (
        <StatStrip
          className="mb-6"
          items={[
            {
              id: "tracked",
              label: "Recent applications",
              value: jobs.length,
              sublabel: "Latest 40 records",
            },
            {
              id: "review",
              label: "Awaiting review",
              value: jobs.filter((j) => j.status === "awaiting_approval")
                .length,
            },
            {
              id: "submitted",
              label: "Submitted",
              value: jobs.filter((j) => j.status === "submitted").length,
            },
            {
              id: "interviews",
              label: "Interviews & offers",
              value: jobs.filter((j) =>
                ["interview", "offer"].includes(j.status),
              ).length,
            },
          ]}
        />
      )}

      <Tabs
        value={activeTab}
        onValueChange={(v) =>
          setActiveTab(
            v as
              | "live"
              | "jobs"
              | "sessions"
              | "vault"
              | "profile"
              | "sites"
              | "providers",
          )
        }
      >
        <TabsList className="mb-6 h-auto flex-wrap">
          {!career && <TabsTrigger value="live">Live Dock</TabsTrigger>}
          <TabsTrigger value="jobs">
            Jobs &amp; Tracker {jobsLoaded ? `(${jobs.length})` : ""}
          </TabsTrigger>
          <TabsTrigger value="profile">Job Applier Profile</TabsTrigger>
          {!career && (
            <>
              {" "}
              <TabsTrigger value="sessions">
                Sessions ({sessions.length})
              </TabsTrigger>
              <TabsTrigger value="vault">
                Connected Sites ({activeVaultCount})
              </TabsTrigger>
              <TabsTrigger value="sites">
                Site Rules ({siteConfigs.length})
              </TabsTrigger>
              <TabsTrigger value="providers">Providers</TabsTrigger>
            </>
          )}
        </TabsList>

        <TabsContent value="live">
          <div className="flex gap-4">
            {/* Multi-Chat Sidebar (same pattern as /chat) */}
            {desktopSidebarOpen || mobileDrawerOpen ? (
              <aside
                className={cn(
                  "h-[560px] w-60 shrink-0 flex-col rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md",
                  desktopSidebarOpen ? "md:flex" : "md:hidden",
                  mobileDrawerOpen
                    ? "max-md:fixed max-md:inset-y-16 max-md:left-3 max-md:z-40 max-md:flex max-md:h-auto max-md:shadow-2xl"
                    : "max-md:hidden",
                )}
              >
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <span className="font-mono text-3xs font-bold tracking-eyebrow text-cd-muted uppercase">
                    Browser Chats
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleCreateChat()}
                      title="New Browser Chat"
                      className="inline-flex items-center gap-1 rounded-lg bg-cd-btn-bg px-2 py-1 font-mono text-3xs font-semibold text-cd-btn-ink uppercase"
                    >
                      <Plus className="size-3" aria-hidden="true" />
                      <span>New</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDesktopSidebarOpen(false);
                        setMobileDrawerOpen(false);
                      }}
                      aria-label="Hide browser chats sidebar"
                      className="rounded-lg p-1 text-cd-muted hover:text-cd-text"
                    >
                      <PanelLeftClose className="size-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="relative mb-2.5">
                  <Search
                    className="pointer-events-none absolute top-2.5 left-2.5 size-3 text-cd-muted"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={chatSearch}
                    onChange={(e) => setChatSearch(e.target.value)}
                    placeholder="Search chats…"
                    className="w-full rounded-lg border border-cd-line bg-cd-bg/80 py-1.5 pr-2.5 pl-7 font-mono text-3xs text-cd-text placeholder:text-cd-faint focus:border-cd-text focus:outline-none"
                  />
                </div>

                <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
                  {filteredChats.length === 0 ? (
                    <p className="px-2 py-6 text-center font-mono text-3xs text-cd-muted">
                      No browser chats yet. Click &ldquo;New&rdquo; or run a
                      command.
                    </p>
                  ) : (
                    filteredChats.map((c) => {
                      const isActive = c.id === activeChatId;
                      const isEditing = editingChatId === c.id;
                      const hasLive =
                        c.browserSessionStatus &&
                        ACTIVE_SESSION_STATUSES.has(c.browserSessionStatus);
                      return (
                        <div
                          key={c.id}
                          className={cn(
                            "group flex items-center justify-between gap-1.5 rounded-xl border px-2.5 py-2 transition-colors",
                            isActive
                              ? "border-cd-text bg-cd-bg/90 text-cd-text"
                              : "border-transparent text-cd-muted hover:border-cd-line hover:bg-cd-bg/50 hover:text-cd-text",
                          )}
                        >
                          {isEditing ? (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                void handleRenameChat(c.id);
                              }}
                              className="flex flex-1 items-center gap-1"
                            >
                              <input
                                type="text"
                                value={editingTitle}
                                onChange={(e) =>
                                  setEditingTitle(e.target.value)
                                }
                                autoFocus
                                className="min-w-0 flex-1 rounded-sm border border-cd-line bg-cd-surface px-1.5 py-0.5 text-xs text-cd-text focus:border-cd-text focus:outline-none"
                              />
                              <button
                                type="submit"
                                aria-label="Save title"
                                className="p-0.5 text-cd-ok"
                              >
                                <Check className="size-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingChatId(null)}
                                aria-label="Cancel rename"
                                className="p-0.5 text-cd-muted"
                              >
                                <X className="size-3" />
                              </button>
                            </form>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => void selectChat(c)}
                                className="min-w-0 flex-1 text-left"
                              >
                                <div className="flex items-center gap-1.5">
                                  {c.pinned ? (
                                    <Pin
                                      className="size-2.5 shrink-0 text-cd-text"
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                  {hasLive ? (
                                    <span
                                      className="size-1.5 shrink-0 rounded-full bg-cd-ok"
                                      title={`Session ${c.browserSessionStatus}`}
                                    />
                                  ) : null}
                                  <span className="truncate text-xs font-medium">
                                    {c.title}
                                  </span>
                                </div>
                                <div className="mt-0.5 flex items-center gap-1.5 font-mono text-3xs text-cd-faint">
                                  <span>{c.messageCount ?? 0} msgs</span>
                                  <span>·</span>
                                  <span>
                                    {formatIstTime(c.lastMessageAt) || "recent"}
                                  </span>
                                </div>
                              </button>
                              <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                                <button
                                  type="button"
                                  onClick={() => void handleTogglePinChat(c)}
                                  title={c.pinned ? "Unpin" : "Pin"}
                                  aria-label={c.pinned ? "Unpin" : "Pin"}
                                  className="rounded-sm p-1 text-cd-muted hover:text-cd-text"
                                >
                                  <Pin className="size-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingChatId(c.id);
                                    setEditingTitle(c.title);
                                  }}
                                  title="Rename"
                                  aria-label="Rename"
                                  className="rounded-sm p-1 text-cd-muted hover:text-cd-text"
                                >
                                  <Pencil className="size-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteChat(c.id)}
                                  title="Delete"
                                  aria-label="Delete"
                                  className="rounded-sm p-1 text-cd-muted hover:text-cd-bad"
                                >
                                  <Trash2 className="size-3" />
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </aside>
            ) : null}

            <div className="grid min-w-0 flex-1 grid-cols-1 gap-5 lg:grid-cols-12">
              <div className="flex flex-col gap-4 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md lg:col-span-7">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-mono text-3xs text-cd-muted uppercase">
                    <button
                      type="button"
                      onClick={() => {
                        setDesktopSidebarOpen(true);
                        setMobileDrawerOpen(true);
                      }}
                      aria-label="Open browser chats sidebar"
                      className={cn(
                        "rounded-lg border border-cd-line bg-cd-bg p-1 text-cd-text hover:border-cd-text",
                        desktopSidebarOpen ? "md:hidden" : "inline-flex",
                        mobileDrawerOpen && "max-md:hidden",
                      )}
                    >
                      <PanelLeftOpen className="size-3.5" aria-hidden="true" />
                    </button>
                    <span>Session: {activeSessionId || "None"}</span>
                    <Badge dot tone={statusTone(liveStatus)}>
                      {liveStatus}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {activeSessionId && videoSession !== activeSessionId ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          void sendControl("browser_act", {
                            act: "snapshot",
                            waitForAck: true,
                          })
                        }
                        title="Refresh live screenshot"
                      >
                        <RefreshCw className="size-3" aria-hidden="true" />
                        <span>Refresh</span>
                      </Button>
                    ) : null}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!activeSessionId}
                      onClick={() => void sendControl("takeover")}
                    >
                      <Hand className="size-3" aria-hidden="true" />
                      <span>Take Over</span>
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!activeSessionId}
                      onClick={() => void sendControl("resume")}
                    >
                      <Play className="size-3" aria-hidden="true" />
                      <span>Resume</span>
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!livePageSessionId}
                      onClick={() => void reloadLivePage()}
                    >
                      <RefreshCw className="size-3" aria-hidden="true" />
                      <span>Reload Page</span>
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={!livePageSessionId || cookieActionBusy}
                      onClick={() => void handleCaptureCookies()}
                    >
                      <Save className="size-3" aria-hidden="true" />
                      <span>Save session</span>
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!activeSessionId}
                      onClick={() => void sendControl("kill")}
                    >
                      <Square className="size-3" aria-hidden="true" />
                      <span>Stop</span>
                    </Button>
                  </div>
                </div>

                {review &&
                  review.sessionId === activeSessionId &&
                  review.id !== resolved && (
                    <section className="space-y-2 rounded-xl border border-cd-line p-4 text-sm">
                      <strong>
                        {review.id
                          ? "Review application"
                          : "Manual review needed"}
                      </strong>
                      <p className="text-xs break-all text-cd-muted">
                        {review.site}
                      </p>
                      {Object.entries(review.answers).map(([key, value]) => (
                        <div key={key} className="wrap-break-word">
                          <span className="text-cd-muted">{key} · </span>
                          {value}
                        </div>
                      ))}
                      {review.missing.length > 0 && (
                        <p>
                          Complete these fields manually ·{" "}
                          {review.missing.join(", ")}
                        </p>
                      )}
                      {review.id ? (
                        <div className="flex gap-2">
                          <Button
                            variant="primary"
                            disabled={deciding}
                            onClick={() => void decideApplication("approve")}
                          >
                            Approve submission
                          </Button>
                          <Button
                            variant="outline"
                            disabled={deciding}
                            onClick={() => void decideApplication("reject")}
                          >
                            Reject
                          </Button>
                        </div>
                      ) : (
                        <p>
                          Use Take Over to continue. JARVIS will leave
                          submission to you.
                        </p>
                      )}
                    </section>
                  )}
                <LiveBrowser
                  key={activeSessionId ?? "idle"}
                  session={livePageSessionId}
                  onLive={setVideoSession}
                  onPoint={(x, y) =>
                    void sendControl("input", {
                      input: { type: "click", x, y },
                    })
                  }
                  onInput={(input) =>
                    void sendControl("input", {
                      input,
                    })
                  }
                >
                  {liveFrameB64 ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      ref={imgRef}
                      src={`data:image/jpeg;base64,${liveFrameB64}`}
                      alt="Live browser CDP stream"
                      onClick={handleCanvasClick}
                      className="size-full cursor-crosshair object-contain"
                    />
                  ) : (
                    <div className="flex size-full flex-col items-center justify-center p-6 text-center font-mono text-xs text-cd-muted">
                      <Globe className="mb-2 size-6 text-cd-faint" />
                      <span>
                        {activeSessionId
                          ? "Waiting for first live frame from browser…"
                          : "Tell JARVIS on the right what site or task to run. Sessions start and stop from your commands."}
                      </span>
                    </div>
                  )}
                </LiveBrowser>

                <div className="border-t border-cd-line pt-3">
                  <div className="mb-1.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
                    Live Step Log ({liveSteps.length})
                  </div>
                  <div className="max-h-28 space-y-1 overflow-y-auto font-mono text-2xs">
                    {liveSteps.length === 0 ? (
                      <p className="text-cd-faint">No steps recorded yet.</p>
                    ) : (
                      liveSteps.map((st, idx) => (
                        <div
                          key={idx}
                          className="rounded-md border border-cd-line bg-cd-bg/60 px-2.5 py-1 text-cd-text"
                        >
                          {st.message}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>

              {/* Right Side: JARVIS Browser Copilot Chat */}
              <div className="flex h-[560px] flex-col rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md lg:col-span-5">
                <div className="mb-3 flex items-center justify-between gap-2 border-b border-cd-line pb-2.5">
                  <div className="flex items-center gap-2">
                    <Bot className="size-4 text-cd-text" aria-hidden="true" />
                    <div>
                      <div className="font-mono text-3xs tracking-label text-cd-text uppercase">
                        JARVIS Browser Copilot
                      </div>
                      <div className="text-2xs text-cd-muted">
                        Starts, controls, and stops live browser sessions
                      </div>
                    </div>
                  </div>
                  {activeSessionId ? (
                    <Badge dot tone="ok">
                      Linked
                    </Badge>
                  ) : (
                    <Badge>Ready</Badge>
                  )}
                </div>

                <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-1">
                  {copilotMessages.map((m) => (
                    <div
                      key={m.id}
                      className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
                    >
                      <div
                        className={`max-w-[90%] rounded-xl border px-3 py-2 text-xs/relaxed ${
                          m.role === "user"
                            ? "border-cd-btn-bg bg-cd-btn-bg text-cd-btn-ink"
                            : m.needsInput
                              ? "border-cd-warn/50 bg-cd-bg/85 text-cd-text"
                              : "border-cd-line bg-cd-bg/75 text-cd-text"
                        }`}
                      >
                        {m.needsInput ? (
                          <div className="text-cd-warn mb-1 font-mono text-3xs tracking-label uppercase">
                            Input Needed
                            {m.missingFields?.length
                              ? ` · ${m.missingFields.join(", ")}`
                              : ""}
                          </div>
                        ) : m.actionExecuted ? (
                          <div className="mb-1 font-mono text-3xs tracking-label text-cd-ok uppercase">
                            Executed · {m.actionExecuted}
                          </div>
                        ) : null}
                        <p className="wrap-break-word whitespace-pre-wrap">
                          {m.content}
                        </p>
                        {m.role === "assistant" && (
                          <RequestActions
                            text={m.content}
                            busy={copilotBusy}
                            latest={m === copilotMessages.at(-1)}
                            send={(prompt) => void handleCopilotSend(prompt)}
                            openProfile={() => setActiveTab("profile")}
                          />
                        )}
                        {m.browserOptions && m.browserOptions.length > 0 ? (
                          <div className="mt-2.5 flex flex-wrap gap-1.5">
                            {m.browserOptions.map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                disabled={copilotBusy || !opt.configured}
                                onClick={() =>
                                  void handleCopilotSend(opt.name, {
                                    provider: opt.id,
                                    pendingUrl: m.pendingUrl,
                                    pendingInstruction: m.pendingInstruction,
                                  })
                                }
                                title={
                                  opt.configured
                                    ? opt.cost || opt.name
                                    : `Missing ${opt.missingKey || "API key"}`
                                }
                                className="rounded-lg border border-cd-line bg-cd-surface px-2.5 py-1 font-mono text-3xs text-cd-text uppercase transition-colors hover:border-cd-text disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                {opt.kind === "local"
                                  ? "Local Docker"
                                  : "Cloud"}{" "}
                                · {opt.name}
                                {!opt.configured ? " (add key)" : ""}
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ))}
                  {copilotBusy ? (
                    <div className="flex items-center gap-2 font-mono text-3xs text-cd-muted">
                      <Loader2 className="size-3 animate-spin" />
                      <span>Executing in browser…</span>
                    </div>
                  ) : null}
                  <div ref={copilotEndRef} />
                </div>

                {activeSessionId ? (
                  <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-cd-line pt-2.5">
                    {(["Take Over", "Resume", "Stop Session"] as const).map(
                      (q) => (
                        <button
                          key={q}
                          type="button"
                          disabled={copilotBusy}
                          onClick={() => void handleCopilotSend(q)}
                          className="rounded-full border border-cd-line bg-cd-bg/70 px-2.5 py-1 font-mono text-3xs text-cd-text uppercase transition-colors hover:border-cd-text disabled:opacity-50"
                        >
                          {q}
                        </button>
                      ),
                    )}
                  </div>
                ) : null}

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleCopilotSend();
                  }}
                  className="mt-2.5 flex gap-2"
                >
                  <input
                    type="text"
                    value={copilotInput}
                    onChange={(e) => setCopilotInput(e.target.value)}
                    placeholder="Tell JARVIS what to open, do, or stop…"
                    className="min-w-0 flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
                  />
                  {copilotBusy ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleCopilotStop}
                    >
                      <Square
                        className="size-3 fill-current"
                        aria-hidden="true"
                      />
                      <span>Stop</span>
                    </Button>
                  ) : (
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      disabled={!copilotInput.trim()}
                    >
                      <Send className="size-3.5" aria-hidden="true" />
                      <span>Run</span>
                    </Button>
                  )}
                </form>
              </div>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="jobs">
          {jobsError && (
            <p role="alert" className="mb-4 text-sm text-cd-muted">
              {jobsError}{" "}
              <button
                type="button"
                className="underline"
                onClick={() => void fetchJobs()}
              >
                Retry
              </button>
            </p>
          )}
          <div className="space-y-4">
            <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-cd-line bg-cd-surface/85 p-4">
              <div>
                <h2 className="text-sm font-medium">
                  Job Scout ·{" "}
                  {scoutError
                    ? "Unavailable"
                    : scout
                      ? scout.enabled
                        ? "Scheduled"
                        : "Paused"
                      : "Checking…"}
                </h2>
                <p className="mt-1 text-xs text-cd-muted">
                  Weekdays at 8:30 AM IST · Searches using saved roles and
                  locations. Applications require review.
                </p>
                {scout?.last && (
                  <p className="mt-2 text-xs text-cd-muted">
                    Last scheduled search · {scout.last}
                  </p>
                )}
              </div>
              <Button
                type="button"
                variant="outline"
                disabled={scoutBusy || (!scout && !scoutError)}
                onClick={() =>
                  void syncScout(scout ? !scout.enabled : undefined)
                }
              >
                {scoutError
                  ? "Retry"
                  : scout?.enabled
                    ? "Pause search"
                    : "Schedule search"}
              </Button>
            </section>
            {/* Readiness Banner */}
            {jobReadiness ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
                    <Briefcase className="size-3.5" aria-hidden="true" />
                    <span>Candidate Profile &amp; Resume Readiness</span>
                    <Badge
                      dot
                      tone={jobReadiness.readyForDrafting ? "ok" : "signal"}
                    >
                      {jobReadiness.readyForDrafting
                        ? "Ready to Draft"
                        : "Profile Gaps"}
                    </Badge>
                    {jobReadiness.resumeVersion ? (
                      <Badge>Resume v{jobReadiness.resumeVersion}</Badge>
                    ) : (
                      <Badge>Attach PDF when applying</Badge>
                    )}
                  </div>
                  {jobReadiness.missingCoreFields.length > 0 ||
                  jobReadiness.missingPreferenceFields.length > 0 ? (
                    <p className="text-xs text-cd-muted">
                      Missing:{" "}
                      {[
                        ...jobReadiness.missingCoreFields,
                        ...jobReadiness.missingPreferenceFields,
                      ].join(", ")}
                    </p>
                  ) : (
                    <p className="text-xs text-cd-muted">
                      Verified skills:{" "}
                      {jobReadiness.skills.slice(0, 8).join(", ") ||
                        "Configured"}
                    </p>
                  )}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setActiveTab("profile")}
                >
                  Upload résumé or edit profile
                </Button>
              </div>
            ) : null}

            {/* Discovery & Quick Draft Forms */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <form
                onSubmit={handleDiscoverJobs}
                className="flex flex-wrap items-end gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md"
              >
                <div className="min-w-[160px] flex-1">
                  <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                    Target Role
                  </label>
                  <input
                    type="text"
                    value={jobRoleQuery}
                    onChange={(e) => setJobRoleQuery(e.target.value)}
                    placeholder={
                      profile.targetRoles.split(",")[0]?.trim() ||
                      profile.currentTitle ||
                      "Full Stack / AI Engineer"
                    }
                    className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
                  />
                </div>
                <div className="min-w-[140px] flex-1">
                  <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                    Location / Remote
                  </label>
                  <input
                    type="text"
                    value={jobLocQuery}
                    onChange={(e) => setJobLocQuery(e.target.value)}
                    placeholder={profile.location || "Bengaluru / Remote"}
                    className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
                  />
                </div>
                <Button type="submit" variant="primary" disabled={jobsBusy}>
                  <Search className="size-3.5" aria-hidden="true" />
                  <span>{jobsBusy ? "Searching…" : "Discover Jobs"}</span>
                </Button>
              </form>

              <form
                onSubmit={handleDraftFromUrl}
                className="flex flex-wrap items-end gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md"
              >
                <div className="min-w-[200px] flex-1">
                  <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                    Prepare Draft From Job URL (Lever / Greenhouse / Ashby)
                  </label>
                  <input
                    type="url"
                    value={jobDraftUrl}
                    onChange={(e) => setJobDraftUrl(e.target.value)}
                    placeholder="https://jobs.lever.co/company/role-id"
                    className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
                  />
                </div>
                <Button type="submit" variant="outline" disabled={jobsBusy}>
                  <Pencil className="size-3.5" aria-hidden="true" />
                  <span>Prepare Draft</span>
                </Button>
              </form>
            </div>

            <input
              type="search"
              aria-label="Search tracked jobs"
              placeholder="Filter by company, role or location"
              value={jobSearch}
              onChange={(event) => setJobSearch(event.target.value)}
              className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-sm text-cd-text"
            />
            {/* Filter Pills */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  "all",
                  "discovered",
                  "saved",
                  "drafting",
                  "awaiting_approval",
                  "submitted",
                  "interview",
                  "offer",
                  "rejected",
                  "archived",
                ] as const
              ).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setJobStatusFilter(st)}
                  className={cn(
                    "rounded-full border px-3 py-1 font-mono text-3xs uppercase transition-colors",
                    jobStatusFilter === st
                      ? "border-cd-text bg-cd-btn-bg font-semibold text-cd-btn-ink"
                      : "border-cd-line bg-cd-surface text-cd-muted hover:text-cd-text",
                  )}
                >
                  {st.replaceAll("_", " ")}
                </button>
              ))}
            </div>

            {/* Tracked Jobs List */}
            {(() => {
              const search = jobSearch.trim().toLowerCase();
              const visibleJobs = jobs.filter(
                (j) =>
                  (jobStatusFilter === "all" || j.status === jobStatusFilter) &&
                  [j.role, j.company, j.location]
                    .join(" ")
                    .toLowerCase()
                    .includes(search),
              );
              if (!jobsLoaded && !jobsError)
                return <p role="status">Loading tracked jobs…</p>;
              if (jobsError && visibleJobs.length === 0) return null;
              if (visibleJobs.length === 0) {
                return (
                  <EmptyState
                    icon={<Briefcase className="size-4" aria-hidden="true" />}
                    title="No jobs in this filter"
                    description="Run Discover Jobs above or ask JARVIS in Chat: 'Find suitable software engineering jobs for me'."
                  />
                );
              }
              return (
                <div className="space-y-3">
                  {visibleJobs.map((job) => {
                    const isEditing = editingJobId === job.id;
                    const jobTargetUrl =
                      job.jobUrl ||
                      job.canonicalUrl ||
                      job.applicationUrl ||
                      "#";
                    const gaps = job.missingSkills ?? [];
                    return (
                      <div
                        key={job.id}
                        className="rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-cd-text">
                                {job.role}
                              </span>
                              <span className="font-mono text-xs text-cd-muted">
                                · {job.company}
                              </span>
                              <Badge dot tone={statusTone(job.status)}>
                                {job.status}
                              </Badge>
                              <Badge tone="ok">{job.matchScore}% match</Badge>
                            </div>
                            <div className="font-mono text-3xs text-cd-muted">
                              {job.location || "Remote / Flexible"}
                              {job.workMode ? ` · ${job.workMode}` : ""} ·{" "}
                              {job.source}
                              {job.followUpAt
                                ? ` · Follow-up: ${formatIstDateTime(job.followUpAt) ?? job.followUpAt}`
                                : ""}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <a
                              href={jobTargetUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg border border-cd-line px-2.5 py-1.5 font-mono text-3xs text-cd-text no-underline hover:border-cd-text"
                            >
                              <span>Open on this device</span>
                              <ExternalLink
                                className="size-3"
                                aria-hidden="true"
                              />
                            </a>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={jobsBusy}
                              onClick={() => void handlePrepareJobDraft(job.id)}
                            >
                              Prepare Draft
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                if (isEditing) {
                                  setEditingJobId(null);
                                } else {
                                  setEditingJobId(job.id);
                                  setJobCoverDraft(job.coverNote ?? "");
                                  setJobNotesDraft(job.notes ?? "");
                                }
                              }}
                            >
                              {isEditing ? "Close" : "Review / Track"}
                            </Button>
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              disabled={
                                jobsBusy ||
                                !["discovered", "saved", "drafting"].includes(
                                  job.status,
                                )
                              }
                              onClick={() =>
                                void handlePrepareJobDraft(job.id, true)
                              }
                            >
                              Start assisted apply
                            </Button>
                          </div>
                        </div>

                        {job.matchReasons?.length > 0 ? (
                          <div className="mt-2.5 text-xs text-cd-muted">
                            <span className="font-mono text-3xs text-cd-faint uppercase">
                              Why matched:{" "}
                            </span>
                            {job.matchReasons.join(" · ")}
                          </div>
                        ) : null}
                        {gaps.length > 0 ? (
                          <div className="mt-1 font-mono text-3xs text-cd-faint">
                            Profile gaps: {gaps.join(", ")}
                          </div>
                        ) : null}

                        {isEditing ? (
                          <div className="mt-3 space-y-3 border-t border-cd-line pt-3">
                            <div>
                              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                                Verified Cover Note / Application Summary
                              </label>
                              <textarea
                                rows={4}
                                value={jobCoverDraft}
                                onChange={(e) =>
                                  setJobCoverDraft(e.target.value)
                                }
                                className="w-full rounded-lg border border-cd-line bg-cd-bg p-2.5 text-xs text-cd-text outline-none focus:border-cd-text"
                              />
                            </div>
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                              <div>
                                <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                                  Tracker Notes
                                </label>
                                <input
                                  type="text"
                                  value={jobNotesDraft}
                                  onChange={(e) =>
                                    setJobNotesDraft(e.target.value)
                                  }
                                  placeholder="Recruiter contact, interview date…"
                                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                                />
                              </div>
                              <div>
                                <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                                  Application Status &amp; Follow-Up
                                </label>
                                <div className="flex flex-wrap gap-1.5">
                                  {(
                                    [
                                      "drafting",
                                      "awaiting_approval",
                                      "submitted",
                                      "interview",
                                      "rejected",
                                    ] as const
                                  ).map((nextStatus) => (
                                    <button
                                      key={nextStatus}
                                      type="button"
                                      onClick={() =>
                                        void handleUpdateJob(job.id, {
                                          status: nextStatus,
                                          coverNote: jobCoverDraft,
                                          notes: jobNotesDraft,
                                          followUpDays:
                                            nextStatus === "submitted"
                                              ? 5
                                              : undefined,
                                        })
                                      }
                                      className="rounded-md border border-cd-line px-2.5 py-1.5 font-mono text-3xs text-cd-text uppercase hover:border-cd-text hover:bg-cd-btn-bg hover:text-cd-btn-ink"
                                    >
                                      Mark {nextStatus}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            </div>
                            <div className="flex justify-end">
                              <Button
                                type="button"
                                variant="primary"
                                size="sm"
                                onClick={() =>
                                  void handleUpdateJob(job.id, {
                                    coverNote: jobCoverDraft,
                                    notes: jobNotesDraft,
                                  })
                                }
                              >
                                Save Draft &amp; Notes
                              </Button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        </TabsContent>

        <TabsContent value="sessions">
          <div className="overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
            {isLoading ? (
              <div className="p-8 text-center font-mono text-xs text-cd-muted">
                Loading sessions…
              </div>
            ) : sessions.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<Globe className="size-4" aria-hidden="true" />}
                  title="No browser sessions recorded"
                  description="Tell JARVIS Browser Copilot what site to open in Live Dock."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead className="border-b border-cd-line bg-cd-bg/60 font-mono text-3xs tracking-label text-cd-muted uppercase">
                    <tr>
                      <th className="px-5 py-3">Site</th>
                      <th className="px-5 py-3">Provider</th>
                      <th className="px-5 py-3">Status</th>
                      <th className="px-5 py-3">Started</th>
                      <th className="px-5 py-3">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-cd-line text-sm">
                    {sessions.map((s) => (
                      <tr key={s.id} className="hover:bg-cd-surface-2/60">
                        <td className="px-5 py-3.5 font-medium text-cd-text">
                          {s.site}
                        </td>
                        <td className="px-5 py-3.5 font-mono text-xs text-cd-muted">
                          {s.providerUsed || s.provider}
                        </td>
                        <td className="px-5 py-3.5">
                          <Badge dot tone={statusTone(s.status)}>
                            {s.status}
                          </Badge>
                        </td>
                        <td className="px-5 py-3.5 font-mono text-xs text-cd-muted">
                          {formatIstDateTime(s.startedAt) ?? s.startedAt}
                        </td>
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-1.5">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                setActiveSessionId(s.id);
                                setLiveStatus(s.status);
                                setActiveTab("live");
                              }}
                            >
                              Inspect
                            </Button>
                            {ACTIVE_SESSION_STATUSES.has(s.status) ? (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() =>
                                  void sendControl("kill", {}, s.id)
                                }
                              >
                                <Square className="size-3" aria-hidden="true" />
                                <span>Stop</span>
                              </Button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => void handleDeleteSession(s.id)}
                              title="Delete session"
                              aria-label="Delete session"
                              className="rounded-md border border-cd-line p-1.5 text-cd-muted hover:border-cd-bad hover:text-cd-bad"
                            >
                              <Trash2 className="size-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </TabsContent>

        <TabsContent value="vault">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void openCookieSignIn(signInUrl);
            }}
            className="mb-6 space-y-3 rounded-xl border border-cd-line bg-cd-surface/85 p-5"
          >
            <label
              htmlFor="cookie-sign-in-url"
              className="block text-sm font-medium"
            >
              Connect a site
            </label>
            <p className="text-xs text-cd-muted">
              Already signed in on your Mac? Open the site in this browser
              profile to use that session locally. JARVIS cannot read another
              site’s cookies. For automation, open the managed browser, sign in
              with a supported passkey, OTP or account, then choose Save session
              in Live Dock.
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                id="cookie-sign-in-url"
                type="text"
                inputMode="url"
                placeholder="Site or sign-in URL"
                value={signInUrl}
                onChange={(event) => setSignInUrl(event.target.value)}
                className="min-w-48 flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-sm"
              />
              <Button
                type="submit"
                disabled={cookieActionBusy || !signInUrl.trim()}
              >
                Open managed browser
              </Button>
              {siteHref && (
                <a
                  href={siteHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="self-center text-sm underline"
                >
                  Open {new URL(siteHref).hostname} on this device
                </a>
              )}
              <a
                href="/api/auth/google/connect-workspace?next=/settings"
                className="self-center text-sm underline"
              >
                Connect Google with this browser
              </a>
              <Button
                type="button"
                variant="outline"
                disabled={cookieActionBusy}
                onClick={() =>
                  void openCookieSignIn("https://www.naukri.com/nlogin/login")
                }
              >
                Sign in to Naukri
              </Button>
            </div>
          </form>
          <div className="mt-4 divide-y divide-cd-line rounded-xl border border-cd-line">
            {!vaultEntries.length && (
              <p className="p-5 text-sm text-cd-muted">
                No saved sessions. Open a managed browser, sign in, then choose
                Save session.
              </p>
            )}
            {vaultEntries.map((v) => (
              <div
                key={v.id}
                className="flex flex-wrap items-center justify-between gap-3 p-4"
              >
                <div>
                  <div className="font-medium">{v.site}</div>
                  <p className="text-xs text-cd-muted">
                    {v.revokedAt
                      ? "Disconnected"
                      : !now
                        ? "Checking expiry…"
                        : usable(v)
                          ? "Session saved until " +
                            new Date(v.expiresAt).toLocaleString()
                          : "Sign in again"}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={cookieActionBusy}
                    onClick={() => void openCookieSignIn(v.site)}
                  >
                    {now && usable(v) ? "Open site" : "Reconnect"}
                  </Button>
                  {!v.revokedAt && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleRevokeVault(v.id)}
                    >
                      Disconnect
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </TabsContent>

        <TabsContent value="profile">
          <form
            onSubmit={handleSaveProfile}
            className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md"
          >
            <div className="mb-4 flex items-center gap-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
              <UserCheck className="size-3.5" aria-hidden="true" />
              Job Applier Autofill Profile (Submit remains approval-gated)
            </div>
            {!savedProfile && (
              <p role="status" className="mb-4 text-sm text-cd-muted">
                {profileLoadError || "Loading candidate profile…"}
                {profileLoadError && (
                  <button
                    type="button"
                    className="ml-2 underline"
                    onClick={() => setProfileAttempt((n) => n + 1)}
                  >
                    Retry
                  </button>
                )}
              </p>
            )}
            {savedProfile && (
              <section className="mb-5 space-y-3 border-b border-cd-line pb-5">
                <h2 className="text-base font-semibold">
                  Find roles from your résumé
                </h2>
                <p className="text-sm text-cd-muted">
                  Choose a searchable PDF up to 8 MB and 12 pages. Your
                  configured AI providers receive extracted text for review. The
                  PDF stays off your public portfolio. Only reviewed profile
                  fields are saved when you select Save.
                </p>
                <input
                  aria-label="Upload résumé"
                  type="file"
                  accept="application/pdf,.pdf"
                  disabled={resumeBusy || profileSaving}
                  className="w-full text-sm file:mr-3 file:cursor-pointer file:rounded-lg file:bg-cd-btn-bg file:px-3 file:py-2 file:text-cd-btn-ink"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (file) void analyzeResume(file);
                  }}
                />
                {resumeBusy && (
                  <p role="status">Reading experience and matching roles…</p>
                )}
                {resumeError && (
                  <p role="alert" className="text-sm text-cd-bad">
                    {resumeError}
                  </p>
                )}
                {resumeReview && (
                  <>
                    <p className="text-sm">{resumeReview.summary}</p>
                    <p className="text-xs text-cd-muted">
                      Choose a suggested role to make it your first search
                      preference. Your other roles stay saved.
                    </p>
                    <div className="grid gap-3 md:grid-cols-2">
                      {resumeReview.roles.map((role, index) => (
                        <button
                          key={index}
                          type="button"
                          disabled={profileSaving}
                          aria-pressed={
                            profile.targetRoles.split(",")[0]?.trim() ===
                            role.title
                          }
                          className="rounded-lg border border-cd-line p-3 text-left text-sm aria-pressed:border-cd-text"
                          onClick={() => {
                            setProfile((prev) => ({
                              ...prev,
                              targetRoles: [
                                role.title,
                                ...prev.targetRoles
                                  .split(",")
                                  .map((v) => v.trim())
                                  .filter((v) => v && v !== role.title),
                              ].join(", "),
                            }));
                            setDirty(true);
                            setProfileMessage(null);
                          }}
                        >
                          <strong>
                            {index + 1}. {role.title}
                          </strong>
                          <span className="mt-1 block text-cd-muted">
                            {role.reason}
                          </span>
                          {role.gap && (
                            <span className="mt-2 block text-xs">
                              Check · {role.gap}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                    <p className="text-xs text-cd-muted">
                      Filled empty fields only. Review your details before
                      saving.
                    </p>
                    {gaps.map((key) => (
                      <p key={key} className="text-sm">
                        {required[key]}
                      </p>
                    ))}
                    {!gaps.length && (
                      <p className="text-sm">
                        All essential details are present.
                      </p>
                    )}
                    <button
                      type="button"
                      className="text-sm underline"
                      onClick={() => setShowDetails(!showDetails)}
                    >
                      {showDetails
                        ? "Show essentials"
                        : "Review all fields and optional preferences"}
                    </button>
                  </>
                )}
              </section>
            )}
            <fieldset
              disabled={!savedProfile || profileSaving || resumeBusy}
              className={
                profileLoadError
                  ? "hidden"
                  : "grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
              }
            >
              {(
                [
                  ["fullName", "Full Name"],
                  ["email", "Email"],
                  ["phone", "Phone"],
                  ["location", "City / Location"],
                  ["currentTitle", "Current title / default search role"],
                  ["yearsExperience", "Years Experience"],
                  ["linkedinUrl", "LinkedIn URL"],
                  ["githubUrl", "GitHub URL"],
                  ["portfolioUrl", "Portfolio URL"],
                  ["noticePeriod", "Notice Period"],
                  ["expectedSalary", "Expected CTC / Salary"],
                  ["workAuthorization", "Work Authorization"],
                  ["targetRoles", "Target Roles (comma separated)"],
                  [
                    "preferredLocations",
                    "Preferred Locations (comma separated)",
                  ],
                  ["workModes", "Work Modes (remote, hybrid, onsite)"],
                  ["skills", "Core Skills (comma separated)"],
                  ["targetSalaryMin", "Minimum Target Salary (number)"],
                  ["targetSalaryCurrency", "Salary Currency (INR / USD)"],
                ] as const
              ).map(([key, label]) => (
                <div
                  key={key}
                  hidden={
                    !!resumeReview &&
                    !showDetails &&
                    !(key in required) &&
                    key !== "targetRoles" &&
                    !profile[key]
                  }
                >
                  <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                    {label}
                  </label>
                  <input
                    type="text"
                    aria-label={label}
                    value={profile[key]}
                    onChange={(e) => {
                      setDirty(true);
                      setProfileMessage(null);
                      setProfile((prev) => ({
                        ...prev,
                        [key]: e.target.value,
                      }));
                    }}
                    className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
                  />
                </div>
              ))}
            </fieldset>
            <p
              hidden={Boolean(profileLoadError)}
              className="my-3 text-xs text-cd-muted"
            >
              Use whole years and annual minimum salary in the selected
              currency.{" "}
              {dirty
                ? "Unsaved edits"
                : savedProfile
                  ? "Profile version " + savedProfile.version
                  : ""}
            </p>
            <JarvisStatusBanner
              notice={profileMessage}
              onDismiss={() => setProfileMessage(null)}
            />
            <div
              className={profileLoadError ? "hidden" : "mt-4 flex justify-end"}
            >
              <Button
                type="submit"
                variant="primary"
                disabled={profileSaving || resumeBusy || !savedProfile}
              >
                <Save className="size-3.5" aria-hidden="true" />
                <span>
                  {profileSaving ? "Saving…" : "Save Candidate Profile"}
                </span>
              </Button>
            </div>
          </form>
        </TabsContent>

        <TabsContent value="sites">
          <div className="overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
            {siteConfigs.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<ShieldCheck className="size-4" aria-hidden="true" />}
                  title="No site policies configured"
                  description="Site allowlist modes and daily caps protect automated runs."
                />
              </div>
            ) : (
              <div className="divide-y divide-cd-line">
                {siteConfigs.map((cfg) => (
                  <div
                    key={cfg.site}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
                  >
                    <div>
                      <div className="text-sm font-medium text-cd-text">
                        {cfg.site}
                      </div>
                      <div className="font-mono text-3xs text-cd-muted">
                        Provider: {cfg.provider} · Daily cap: {cfg.dailyCap}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge dot tone={cfg.mode !== "off" ? "ok" : "default"}>
                        {cfg.mode}
                      </Badge>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void toggleSiteMode(cfg)}
                      >
                        {cfg.mode === "off" ? "Enable assist" : "Turn off"}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </TabsContent>

        <TabsContent value="providers">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {availableEngines.map((eng) => (
              <div
                key={eng.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md"
              >
                <div>
                  <div className="flex items-center gap-2 text-sm font-medium text-cd-text">
                    <span>{eng.name}</span>
                    {eng.recommended ? (
                      <Badge tone="ok">Recommended</Badge>
                    ) : null}
                  </div>
                  <div className="mt-1 font-mono text-3xs text-cd-muted">
                    {eng.cost} · {eng.bestFor}
                  </div>
                  {eng.missingKey ? (
                    <div className="mt-1 font-mono text-3xs text-cd-bad">
                      Configure {eng.missingKey} in Settings
                    </div>
                  ) : null}
                </div>
                <Badge dot tone={eng.configured ? "ok" : "default"}>
                  {eng.configured ? "ready" : "unconfigured"}
                </Badge>
              </div>
            ))}
          </div>
          {providerConfigs.length > 0 ? (
            <div className="mt-4 divide-y divide-cd-line rounded-xl border border-cd-line bg-cd-surface/85">
              {providerConfigs.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between px-5 py-3"
                >
                  <span className="font-mono text-xs text-cd-text">
                    {p.provider} (priority {p.priority})
                  </span>
                  <Switch
                    checked={p.enabled}
                    onCheckedChange={() => void toggleProvider(p)}
                  />
                </div>
              ))}
            </div>
          ) : null}
        </TabsContent>
      </Tabs>
    </JarvisPageShell>
  );
}
