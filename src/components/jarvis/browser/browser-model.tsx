export interface Session {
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
export interface SiteConfig {
  site: string;
  mode: string;
  dailyCap: number;
  provider: string;
}
export interface ProviderConfig {
  id: string;
  provider: string;
  enabled: boolean;
  priority: number;
  monthlyBudgetMicros: number;
  spentMicros: number;
}
export interface SiteConnection {
  id: string;
  site: string;
  loginState: string;
  authMode: string;
  accountLabel: string | null;
  providerName?: string | null;
}
export interface VaultEntry {
  id: string;
  site: string;
  domainFilter: string;
  cookieCount: number;
  expiresAt: string;
  revokedAt: string | null;
}
export type ResumeReview = {
  fields: Partial<CandidateProfile>;
  roles: { title: string; reason: string; gap: string }[];
  summary: string;
};
export function localSite(raw: string) {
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
export interface CandidateProfile {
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
export interface JobReadiness {
  readyForDiscovery: boolean;
  readyForDrafting: boolean;
  missingCoreFields: string[];
  missingPreferenceFields: string[];
  resumeVersion: number | null;
  skills: string[];
}
export interface BrowserChoiceOption {
  id: string;
  name: string;
  kind: "local" | "cloud";
  configured: boolean;
  cost?: string | null;
  recommended?: boolean;
  missingKey?: string | null;
}
export interface CopilotMessage {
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
export interface BrowserChatDto {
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
export const ACTIVE_SESSION_STATUSES = new Set([
  "queued",
  "running",
  "paused",
  "takeover",
  "review",
]);
export const TERMINAL_SESSION_STATUSES = new Set([
  "stopped",
  "completed",
  "submitted",
  "failed",
  "idle_expired",
]);
export const WELCOME_MESSAGE: CopilotMessage = {
  id: "welcome",
  role: "assistant",
  content:
    "What would you like to open? Enter a website or try a command below.",
};
