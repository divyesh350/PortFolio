"use client";

/**
 * @file OnboardingWizard.tsx
 * @description M3 — Compulsory 5-Stage SaaS Onboarding Engine.
 *
 * Stage 1: BYOK AI & Browser Keys Gate (live verify + embedded acquisition guides)
 * Stage 2: Assistant Identity & Behavior Preferences (BehaviorPreferencesMatrix)
 * Stage 3: Resume Import & Profile Hydration (reused v11.1 upload)
 * Stage 4: Job Search Platforms & Candidate Apply Profile
 * Stage 5: Life OS Setup ("Everything in One Go") & Blueprint ApprovalCard commit
 *
 * @responsibilities
 * - Persistent draft auto-save via PUT /api/onboarding/draft (debounced 800ms).
 * - Live key verification via POST /api/onboarding/keys/verify.
 * - Embedded "? How to get" micro-guide popovers on every key input.
 * - Apply Readiness Meter (0–100%) backed by CandidateApplyProfile fields.
 * - Atomic commit via POST /api/onboarding/commit → JWT re-sign → redirect.
 * - Floating "Talk to {assistantName}" voice co-pilot toggle on Stages 2–5.
 *
 * @monochrome All cd-* tokens, zero raw hex / yellow / gold classes.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileUp,
  Info,
  Plus,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import {
  ASSISTANT_NAME_MAX_LENGTH,
  ASSISTANT_NAME_PRESETS,
  DEFAULT_ASSISTANT_NAME,
  resolveAssistantName,
  stripAssistantNameUnsafeChars,
  validateAssistantNameInput,
} from "@/lib/assistant-name";
import { useAssistantName } from "@/context/assistant-name-context";
import {
  normalizeOnboardingResumeExtract,
  type OnboardingResumeExtract,
} from "@/lib/onboarding-resume";
import { GoogleDriveResumePicker } from "@/components/admin/resume/google-drive-resume-picker";
import {
  BehaviorPreferencesMatrix,
  DEFAULT_BEHAVIOR_PREFS,
  type BehaviorPrefs,
} from "@/components/admin/BehaviorPreferencesMatrix";
import type { OnboardingProfileDraft } from "@/server/jarvis/onboarding/onboarding-service";

// ---------------------------------------------------------------------------
// Public interfaces
// ---------------------------------------------------------------------------

export interface OnboardingResumePreview {
  id: string;
  version: number;
  fileName: string;
  summaryText: string;
  isActive: boolean;
  extracted: OnboardingResumeExtract;
}

interface OnboardingWizardProps {
  firstName: string;
  email: string;
  initialStep?: number;
  workspaceConnected?: boolean;
  initialResume?: OnboardingResumePreview | null;
  initialDraft?: Partial<OnboardingProfileDraft>;
  isRerun?: boolean;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_PDF_BYTES = 8 * 1024 * 1024;
const TOTAL_STAGES = 5;
const DRAFT_DEBOUNCE_MS = 800;

const STAGE_META = [
  { stage: 1, code: "01 / 05", label: "KEYS & BROWSER", time: "~1 min" },
  { stage: 2, code: "02 / 05", label: "IDENTITY & BEHAVIOR", time: "~1 min" },
  { stage: 3, code: "03 / 05", label: "RESUME", time: "~1 min" },
  { stage: 4, code: "04 / 05", label: "JOB SEARCH", time: "~1 min" },
  { stage: 5, code: "05 / 05", label: "LIFE OS", time: "~1 min" },
] as const;

// ---------------------------------------------------------------------------
// Key guide data
// ---------------------------------------------------------------------------

interface KeyGuide {
  label: string;
  url: string;
  steps: string[];
  freeNote: string;
  prefix: string;
}

const KEY_GUIDES: Record<string, KeyGuide> = {
  gemini: {
    label: "Google Gemini API Key",
    url: "https://aistudio.google.com/app/apikey",
    steps: [
      "Open Google AI Studio and sign in with your Google account.",
      'Click "Get API Key" → "Create API Key" → copy the key starting with AIza.',
      "Paste it here. Free tier: 15 req/min on Flash, 2 req/min on Pro.",
    ],
    freeNote: "Free tier available — 15 RPM on Flash.",
    prefix: "AIza...",
  },
  groq: {
    label: "Groq API Key",
    url: "https://console.groq.com/keys",
    steps: [
      "Sign up at console.groq.com and verify your email.",
      'Go to "API Keys" → "Create API Key" and name it.',
      "Copy the key starting with gsk_ and paste it here.",
    ],
    freeNote: "Free tier: generous daily token limits on Llama & Mistral.",
    prefix: "gsk_...",
  },
  mistral: {
    label: "Mistral API Key",
    url: "https://console.mistral.ai",
    steps: [
      "Sign up at console.mistral.ai and confirm your account.",
      'Go to "API Keys" → "Create new key".',
      "Copy the full key and paste it here. Used as a failover provider.",
    ],
    freeNote: "Free trial credits available on sign-up.",
    prefix: "32-char alphanumeric",
  },
  openrouter: {
    label: "OpenRouter API Key",
    url: "https://openrouter.ai/settings/keys",
    steps: [
      "Sign in at openrouter.ai and go to Settings → API Keys.",
      'Click "Create Key" and copy the sk-or- key.',
      "Many free models available — no credit card needed initially.",
    ],
    freeNote: "Free: many open-source models at zero cost.",
    prefix: "sk-or-...",
  },
  firecrawl: {
    label: "Firecrawl API Key",
    url: "https://www.firecrawl.dev",
    steps: [
      "Sign up at firecrawl.dev and go to your dashboard.",
      'Navigate to "API" and copy your key starting with fc-.',
      "Used for deep web scraping. Optional — JARVIS falls back to native fetch.",
    ],
    freeNote: "Free tier: 500 credits/month.",
    prefix: "fc-...",
  },
  telegram_bot: {
    label: "Telegram Bot Token",
    url: "https://t.me/BotFather",
    steps: [
      "Open Telegram and search for @BotFather. Start a chat.",
      "Send /newbot, give your bot a name and username.",
      "Copy the token (format: 123456:ABC...) and paste it here.",
    ],
    freeNote: "Free — Telegram bots are free to create.",
    prefix: "12345:ABC...",
  },
};

// ---------------------------------------------------------------------------
// Apply Profile state type
// ---------------------------------------------------------------------------

interface ApplyProfileState {
  currentRole: string;
  currentCompany: string;
  targetRoles: string[];
  currentCtcInr: string;
  expectedCtcMinInr: string;
  expectedCtcTargetInr: string;
  noticePeriodDays: string;
  isServingNotice: boolean;
  workMode: string;
  preferredLocations: string[];
  willingToRelocate: boolean;
  portfolioUrl: string;
  githubUrl: string;
  linkedinUrl: string;
  alwaysPauseForApproval: boolean;
  selectedPlatforms: string[];
}

const EMPTY_APPLY_PROFILE: ApplyProfileState = {
  currentRole: "",
  currentCompany: "",
  targetRoles: [],
  currentCtcInr: "",
  expectedCtcMinInr: "",
  expectedCtcTargetInr: "",
  noticePeriodDays: "30",
  isServingNotice: false,
  workMode: "Remote",
  preferredLocations: [],
  willingToRelocate: false,
  portfolioUrl: "",
  githubUrl: "",
  linkedinUrl: "",
  alwaysPauseForApproval: true,
  selectedPlatforms: [],
};

// ---------------------------------------------------------------------------
// Life OS state type
// ---------------------------------------------------------------------------

interface LifeOsState {
  wakeTime: string;
  sleepTime: string;
  deepWorkStart: string;
  deepWorkEnd: string;
  gymDays: number[];
  briefingTime: string;
  monthlyIncome: string;
  monthlyExpenses: string;
  loans: Array<{ name: string; totalBalance: string; monthlyEmi: string }>;
  goals: Array<{
    title: string;
    kind: string;
    horizon: string;
    targetDate: string;
  }>;
  habits: Array<{ name: string; targetDaysPerWeek: number }>;
}

const EMPTY_LIFE_OS: LifeOsState = {
  wakeTime: "06:30",
  sleepTime: "23:00",
  deepWorkStart: "09:00",
  deepWorkEnd: "18:00",
  gymDays: [1, 3, 5],
  briefingTime: "07:00",
  monthlyIncome: "",
  monthlyExpenses: "",
  loans: [],
  goals: [],
  habits: [],
};

const WEEKDAY_LABELS = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
] as const;

// ---------------------------------------------------------------------------
// Apply Readiness Meter
// ---------------------------------------------------------------------------

function computeApplyReadiness(profile: ApplyProfileState): number {
  let score = 0;
  if (profile.currentRole) score += 10;
  if (profile.targetRoles.length > 0) score += 15;
  if (profile.currentCtcInr) score += 10;
  if (profile.expectedCtcMinInr) score += 10;
  if (profile.noticePeriodDays) score += 10;
  if (profile.workMode) score += 10;
  if (profile.preferredLocations.length > 0) score += 10;
  if (profile.portfolioUrl) score += 10;
  if (profile.githubUrl || profile.linkedinUrl) score += 10;
  if (profile.selectedPlatforms.length > 0) score += 5;
  return Math.min(100, score);
}

// ---------------------------------------------------------------------------
// KeyInput with live verify + How-to guide popover
// ---------------------------------------------------------------------------

interface VerifyState {
  status: "idle" | "verifying" | "ok" | "error";
  latencyMs?: number;
  errorHint?: string;
  lastFour?: string;
}

interface KeyInputRowProps {
  provider: string;
  label: string;
  placeholder?: string;
  required?: boolean;
  guide?: KeyGuide;
  onVerified?: (provider: string, lastFour: string) => void;
}

function KeyInputRow({
  provider,
  label,
  placeholder,
  required,
  guide,
  onVerified,
}: KeyInputRowProps) {
  const inputId = useId();
  const [value, setValue] = useState("");
  const [showGuide, setShowGuide] = useState(false);
  const [verifyState, setVerifyState] = useState<VerifyState>({
    status: "idle",
  });

  async function handleVerify() {
    const trimmed = value.trim();
    if (!trimmed) return;
    setVerifyState({ status: "verifying" });
    try {
      const res = await fetch("/api/onboarding/keys/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, value: trimmed }),
      });
      const data = (await res.json()) as {
        valid?: boolean;
        latencyMs?: number;
        errorHint?: string;
        lastFour?: string;
      };
      if (data.valid) {
        setVerifyState({
          status: "ok",
          latencyMs: data.latencyMs,
          lastFour: data.lastFour ?? undefined,
        });
        onVerified?.(provider, data.lastFour ?? trimmed.slice(-4));
      } else {
        setVerifyState({
          status: "error",
          errorHint: data.errorHint ?? "Verification failed.",
        });
      }
    } catch {
      setVerifyState({ status: "error", errorHint: "Network error." });
    }
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={inputId}
          className="font-mono text-xs font-medium text-cd-text"
        >
          {label}
          {required ? (
            <span className="ml-1 text-cd-bad" aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
        {guide ? (
          <button
            type="button"
            onClick={() => setShowGuide((v) => !v)}
            className="inline-flex items-center gap-1 font-mono text-3xs text-cd-muted transition hover:text-cd-text"
          >
            <Info className="size-3" aria-hidden="true" />
            {showGuide ? "Hide guide" : "? How to get"}
          </button>
        ) : null}
      </div>

      {/* How-to guide popover */}
      {showGuide && guide ? (
        <div className="space-y-2 rounded-sm border border-cd-line-strong bg-cd-surface-2 p-3">
          <a
            href={guide.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 font-mono text-xs text-cd-text underline hover:no-underline"
          >
            <ExternalLink className="size-3" aria-hidden="true" />
            Open {guide.label} Console
          </a>
          <ol className="list-inside list-decimal space-y-1">
            {guide.steps.map((step, idx) => (
              <li key={idx} className="text-xs text-cd-muted">
                {step}
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap items-center gap-3 border-t border-cd-line pt-1">
            <span className="font-mono text-3xs text-cd-faint">
              Format: {guide.prefix}
            </span>
            <span className="font-mono text-3xs text-cd-faint">
              {guide.freeNote}
            </span>
            <span className="inline-flex items-center gap-1 font-mono text-3xs text-cd-ok">
              <ShieldCheck className="size-3" aria-hidden="true" />
              AES-256-GCM Encrypted — Never shared
            </span>
          </div>
        </div>
      ) : null}

      <div className="flex gap-2">
        <input
          id={inputId}
          type="password"
          autoComplete="off"
          value={value}
          disabled={verifyState.status === "ok"}
          onChange={(e) => {
            setValue(e.target.value);
            setVerifyState({ status: "idle" });
          }}
          placeholder={
            verifyState.status === "ok"
              ? `•••• ${verifyState.lastFour ?? "••••"} (verified)`
              : (placeholder ?? `Paste ${label}…`)
          }
          className="min-w-0 flex-1 rounded-sm border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-line-strong focus:outline-hidden disabled:opacity-50"
        />
        {verifyState.status === "ok" ? (
          <span className="inline-flex items-center gap-1.5 rounded-sm border border-cd-ok/40 bg-cd-ok/10 px-3 py-2 font-mono text-xs text-cd-ok">
            <Check className="size-3" aria-hidden="true" />
            {verifyState.latencyMs
              ? `Verified (${verifyState.latencyMs}ms)`
              : "Verified"}
          </span>
        ) : (
          <button
            type="button"
            onClick={() => void handleVerify()}
            disabled={!value.trim() || verifyState.status === "verifying"}
            className="rounded-sm border border-cd-line-strong bg-cd-surface px-3 py-2 font-mono text-xs text-cd-text transition hover:border-cd-text disabled:opacity-40"
          >
            {verifyState.status === "verifying" ? "Checking…" : "Verify"}
          </button>
        )}
      </div>

      {verifyState.status === "error" ? (
        <p role="alert" className="font-mono text-xs text-cd-bad">
          {verifyState.errorHint}
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// CollapsibleSection helper
// ---------------------------------------------------------------------------

function CollapsibleSection({
  title,
  children,
  defaultOpen = false,
}: {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="rounded-sm border border-cd-line">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between px-4 py-3 font-mono text-xs text-cd-text transition hover:text-cd-text"
      >
        <span>{title}</span>
        {open ? (
          <ChevronUp className="size-3.5 text-cd-muted" aria-hidden="true" />
        ) : (
          <ChevronDown className="size-3.5 text-cd-muted" aria-hidden="true" />
        )}
      </button>
      {open ? (
        <div className="border-t border-cd-line px-4 pt-3 pb-4">{children}</div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main OnboardingWizard component
// ---------------------------------------------------------------------------

export function OnboardingWizard({
  firstName,
  email,
  initialStep = 1,
  workspaceConnected = false,
  initialResume = null,
  initialDraft,
  isRerun = false,
}: OnboardingWizardProps) {
  const router = useRouter();
  const { setAssistantName: setGlobalAssistantName } = useAssistantName();
  const stepHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const hasMountedRef = useRef(false);
  const draftSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [stage, setStage] = useState<number>(
    Math.max(1, Math.min(TOTAL_STAGES, initialStep)),
  );

  // --- Stage 1: Keys ---
  const [verifiedKeys, setVerifiedKeys] = useState<Record<string, string>>({});
  const [browserMode, setBrowserMode] = useState<
    "docker" | "cloud" | "external"
  >("docker");
  const [stage1Error, setStage1Error] = useState<string | null>(null);

  // --- Stage 2: Identity + behavior ---
  const [assistantName, setAssistantName] = useState(
    resolveAssistantName(initialDraft?.assistantName),
  );
  const [preferredAddress, setPreferredAddress] = useState(
    initialDraft?.preferredAddress?.trim() || firstName || "Boss",
  );
  const [behaviorPrefs, setBehaviorPrefs] = useState<BehaviorPrefs>({
    ...DEFAULT_BEHAVIOR_PREFS,
  });

  // --- Stage 3: Resume ---
  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [isDragActive, setIsDragActive] = useState(false);
  const [uploadingResume, setUploadingResume] = useState(false);
  const [resumePreview, setResumePreview] =
    useState<OnboardingResumePreview | null>(initialResume);
  const [resumeSkipped, setResumeSkipped] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);

  // --- Stage 4: Job search / apply profile ---
  const [applyProfile, setApplyProfile] = useState<ApplyProfileState>({
    ...EMPTY_APPLY_PROFILE,
  });
  const [newTargetRole, setNewTargetRole] = useState("");
  const [platformAck, setPlatformAck] = useState<Record<string, boolean>>({});

  // --- Stage 5: Life OS ---
  const [lifeOs, setLifeOs] = useState<LifeOsState>({ ...EMPTY_LIFE_OS });
  const [newGoalTitle, setNewGoalTitle] = useState("");
  const [newHabitName, setNewHabitName] = useState("");
  const [newLoanName, setNewLoanName] = useState("");

  // --- Completion ---
  const [completing, setCompleting] = useState(false);
  const [completeError, setCompleteError] = useState<string | null>(null);

  // Focus heading on stage change
  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }
    stepHeadingRef.current?.focus();
  }, [stage]);

  // Auto-save draft (debounced)
  const saveDraft = useCallback(
    (currentStage: number) => {
      if (draftSaveTimer.current) clearTimeout(draftSaveTimer.current);
      draftSaveTimer.current = setTimeout(() => {
        void fetch("/api/onboarding/draft", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            currentStage,
            keysVerifiedJson: verifiedKeys,
            behaviorPrefsJson: behaviorPrefs,
            jobPrefsJson: applyProfile,
            lifeSetupJson: lifeOs,
          }),
        }).catch(() => {});
      }, DRAFT_DEBOUNCE_MS);
    },
    [verifiedKeys, behaviorPrefs, applyProfile, lifeOs],
  );

  useEffect(() => {
    saveDraft(stage);
    return () => {
      if (draftSaveTimer.current) clearTimeout(draftSaveTimer.current);
    };
  }, [stage, saveDraft]);

  const activeStageMeta =
    STAGE_META.find((m) => m.stage === stage) ?? STAGE_META[0];
  const readiness = computeApplyReadiness(applyProfile);

  // ---------------------------------------------------------------------------
  // Resume helpers (reused from v11.1)
  // ---------------------------------------------------------------------------

  async function processResumeFile(file: File) {
    if (file.size > MAX_PDF_BYTES) {
      setResumeError("Resume PDF must be 8 MB or smaller.");
      return;
    }
    if (
      file.type !== "application/pdf" &&
      !file.name.toLowerCase().endsWith(".pdf")
    ) {
      setResumeError("Only PDF files are supported.");
      return;
    }
    setResumeFile(file);
    setUploadingResume(true);
    setResumeError(null);
    setResumeSkipped(false);

    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("setActive", "false");
      const res = await fetch("/api/admin/resume/upload", {
        method: "POST",
        body: formData,
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        detail?: string;
        resume?: {
          id: string;
          version: number;
          fileName: string;
          summaryText: string;
          isActive: boolean;
          parsedJson?: OnboardingResumePreview["extracted"];
        };
      };
      if (!res.ok || !body.resume) {
        setResumeError(
          body.error ??
            body.detail ??
            "Resume extraction failed — you can skip for now.",
        );
        return;
      }
      const parsedJson = normalizeOnboardingResumeExtract(
        body.resume.parsedJson,
        body.resume.summaryText,
      );
      setResumePreview({
        id: body.resume.id,
        version: body.resume.version,
        fileName: body.resume.fileName,
        summaryText: body.resume.summaryText,
        isActive: body.resume.isActive,
        extracted: parsedJson,
      });
      // Pre-fill apply profile from resume
      const firstRole = parsedJson.experience?.[0];
      if (firstRole) {
        setApplyProfile((prev) => ({
          ...prev,
          currentRole: prev.currentRole || firstRole.role || "",
          currentCompany: prev.currentCompany || firstRole.company || "",
        }));
      }
      const skills = parsedJson.skills?.slice(0, 6).map((s) => s.name) ?? [];
      if (skills.length > 0) {
        setApplyProfile((prev) => ({
          ...prev,
          targetRoles: prev.targetRoles.length > 0 ? prev.targetRoles : [],
        }));
      }
    } catch {
      setResumeError("Network error extracting resume — you can skip for now.");
    } finally {
      setUploadingResume(false);
    }
  }

  // ---------------------------------------------------------------------------
  // Navigation guards
  // ---------------------------------------------------------------------------

  function canAdvanceFromStage1(): boolean {
    // Starter: need gemini + groq verified
    // Ultra managed: skip key requirement
    return (
      (!!verifiedKeys["gemini"] && !!verifiedKeys["groq"]) ||
      Object.keys(verifiedKeys).length >= 2
    );
  }

  // ---------------------------------------------------------------------------
  // Commit handler
  // ---------------------------------------------------------------------------

  async function handleCommit() {
    setCompleting(true);
    setCompleteError(null);
    const validatedName = validateAssistantNameInput(assistantName);
    if (!validatedName.ok) {
      setCompleteError(validatedName.error);
      setCompleting(false);
      return;
    }

    try {
      const res = await fetch("/api/onboarding/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assistantName: validatedName.value,
          preferredAddress,
          ...behaviorPrefs,
          applyProfile: {
            currentRole: applyProfile.currentRole,
            currentCompany: applyProfile.currentCompany,
            currentCtcInr: applyProfile.currentCtcInr
              ? parseInt(applyProfile.currentCtcInr, 10)
              : undefined,
            expectedCtcMinInr: applyProfile.expectedCtcMinInr
              ? parseInt(applyProfile.expectedCtcMinInr, 10)
              : undefined,
            noticePeriodDays: parseInt(applyProfile.noticePeriodDays, 10),
            isServingNotice: applyProfile.isServingNotice,
            workMode: applyProfile.workMode,
            preferredLocations: applyProfile.preferredLocations,
            willingToRelocate: applyProfile.willingToRelocate,
            linksJson: {
              portfolio: applyProfile.portfolioUrl || undefined,
              github: applyProfile.githubUrl || undefined,
              linkedin: applyProfile.linkedinUrl || undefined,
            },
            completenessScore: readiness,
          },
          scheduleWindows: [
            {
              title: "Deep Work",
              kind: "deep_work",
              startHour: parseInt(
                lifeOs.deepWorkStart.split(":")[0] ?? "9",
                10,
              ),
              endHour: parseInt(lifeOs.deepWorkEnd.split(":")[0] ?? "18", 10),
              daysOfWeek: [1, 2, 3, 4, 5],
            },
          ],
          lifeGoals: lifeOs.goals.map((g) => ({
            title: g.title,
            kind: g.kind,
            horizon: g.horizon,
            targetDate: g.targetDate || undefined,
          })),
          habits: lifeOs.habits,
          financeSnapshot: {
            monthlyIncome: lifeOs.monthlyIncome
              ? parseFloat(lifeOs.monthlyIncome)
              : undefined,
            loans: lifeOs.loans.map((l) => ({
              name: l.name,
              totalBalance: parseFloat(l.totalBalance) || 0,
            })),
          },
        }),
      });

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        setCompleteError(body.error ?? "Commit failed — please try again.");
        return;
      }

      const data = (await res.json()) as { redirectTo?: string };
      setGlobalAssistantName(validatedName.value);
      router.push(data.redirectTo ?? "/admin/chat?welcome=1");
      router.refresh();
    } catch {
      setCompleteError("Network error — please try again.");
    } finally {
      setCompleting(false);
    }
  }

  // ---------------------------------------------------------------------------
  // Platform list (Stage 4)
  // ---------------------------------------------------------------------------

  const PLATFORMS = [
    { id: "greenhouse", label: "Greenhouse", badge: "ATS Direct" },
    { id: "lever", label: "Lever", badge: "ATS Direct" },
    { id: "ashby", label: "Ashby", badge: "ATS Direct" },
    { id: "workday", label: "Workday", badge: "ATS Direct" },
    { id: "smartrecruiters", label: "SmartRecruiters", badge: "ATS Direct" },
    { id: "wellfound", label: "Wellfound", badge: "Startup Scout" },
    { id: "instahyre", label: "Instahyre", badge: "India Scout" },
    { id: "hirist", label: "Hirist.tech", badge: "India Scout" },
    {
      id: "naukri",
      label: "Naukri",
      badge: "Risk Ack Required",
      requiresAck: true,
    },
    {
      id: "linkedin",
      label: "LinkedIn",
      badge: "Assist-Only",
      requiresAck: true,
    },
  ] as const;

  // ---------------------------------------------------------------------------
  // Render helpers
  // ---------------------------------------------------------------------------

  function renderStepper() {
    return (
      <nav aria-label="Onboarding progress">
        <ol className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
          {STAGE_META.map((item) => {
            const isCurrent = item.stage === stage;
            const isDone = item.stage < stage;
            return (
              <li
                key={item.stage}
                aria-current={isCurrent ? "step" : undefined}
                className={`flex items-center justify-between rounded-sm border px-2.5 py-2 font-mono text-3xs transition ${
                  isCurrent
                    ? "border-cd-text bg-cd-surface-2 text-cd-text"
                    : isDone
                      ? "border-cd-line-strong bg-cd-surface text-cd-text"
                      : "border-cd-line bg-cd-bg text-cd-faint"
                }`}
              >
                <span>
                  {item.code.split(" / ")[0]} · {item.label}
                </span>
                {isDone ? (
                  <Check className="size-3 text-cd-ok" aria-hidden="true" />
                ) : null}
              </li>
            );
          })}
        </ol>
      </nav>
    );
  }

  // ---------------------------------------------------------------------------
  // Stage 1: BYOK Keys Gate
  // ---------------------------------------------------------------------------

  function renderStage1() {
    return (
      <section className="space-y-5">
        <div className="space-y-6 rounded-lg border border-cd-line bg-cd-surface p-6">
          <div>
            <h2
              ref={stepHeadingRef}
              tabIndex={-1}
              className="text-base font-semibold text-cd-text focus:outline-hidden"
            >
              Stage 1: Connect Your AI Keys & Browser
            </h2>
            <p className="mt-1 text-xs text-cd-muted">
              JARVIS needs your own AI provider keys to work. Keys are encrypted
              AES-256-GCM and stored locally — never shared or logged.
            </p>
          </div>

          {/* Compulsory AI Keys */}
          <div className="space-y-4">
            <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
              Required AI Keys
            </p>
            <KeyInputRow
              provider="gemini"
              label="Google Gemini API Key"
              required
              guide={KEY_GUIDES["gemini"]}
              onVerified={(p, lf) =>
                setVerifiedKeys((prev) => ({ ...prev, [p]: lf }))
              }
            />
            <KeyInputRow
              provider="groq"
              label="Groq API Key"
              required
              guide={KEY_GUIDES["groq"]}
              onVerified={(p, lf) =>
                setVerifiedKeys((prev) => ({ ...prev, [p]: lf }))
              }
            />
          </div>

          {/* Failover keys */}
          <CollapsibleSection title="Zero-Downtime Backup Keys (Recommended)">
            <div className="space-y-4">
              <KeyInputRow
                provider="mistral"
                label="Mistral API Key (failover)"
                guide={KEY_GUIDES["mistral"]}
                onVerified={(p, lf) =>
                  setVerifiedKeys((prev) => ({ ...prev, [p]: lf }))
                }
              />
              <KeyInputRow
                provider="openrouter"
                label="OpenRouter API Key (failover)"
                guide={KEY_GUIDES["openrouter"]}
                onVerified={(p, lf) =>
                  setVerifiedKeys((prev) => ({ ...prev, [p]: lf }))
                }
              />
            </div>
          </CollapsibleSection>

          {/* Browser engine */}
          <div className="space-y-3">
            <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
              Browser Engine
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(
                [
                  {
                    id: "docker" as const,
                    label: "Built-in Docker Browser",
                    sub: "Pro/Ultra · No key needed",
                  },
                  {
                    id: "cloud" as const,
                    label: "Cloud Browser (BYOK)",
                    sub: "Kernel / Anchor / Browserless key",
                  },
                  {
                    id: "external" as const,
                    label: "My Own Browser",
                    sub: "Starter · Opens tabs on your device",
                  },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setBrowserMode(opt.id)}
                  className={`rounded-sm border p-3 text-left font-mono text-xs transition ${
                    browserMode === opt.id
                      ? "border-cd-text bg-cd-surface-2 text-cd-text"
                      : "border-cd-line bg-cd-bg text-cd-muted hover:border-cd-line-strong hover:text-cd-text"
                  }`}
                >
                  <span className="block font-medium">{opt.label}</span>
                  <span className="mt-0.5 block text-3xs text-cd-faint">
                    {opt.sub}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Optional integrations */}
          <CollapsibleSection title="Optional Power Integrations">
            <div className="space-y-4">
              <KeyInputRow
                provider="firecrawl"
                label="Firecrawl API Key (deep web scraping)"
                guide={KEY_GUIDES["firecrawl"]}
                onVerified={(p, lf) =>
                  setVerifiedKeys((prev) => ({ ...prev, [p]: lf }))
                }
              />
              <KeyInputRow
                provider="telegram_bot"
                label="Telegram Bot Token (notifications)"
                guide={KEY_GUIDES["telegram_bot"]}
                onVerified={(p, lf) =>
                  setVerifiedKeys((prev) => ({ ...prev, [p]: lf }))
                }
              />
            </div>
          </CollapsibleSection>

          {stage1Error ? (
            <p
              role="alert"
              className="border border-cd-bad/40 bg-cd-bad/10 px-3 py-2.5 font-mono text-xs text-cd-bad"
            >
              {stage1Error}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => {
                if (!canAdvanceFromStage1()) {
                  setStage1Error(
                    "Verify at least Gemini + Groq keys before continuing.",
                  );
                  return;
                }
                setStage1Error(null);
                setStage(2);
              }}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-sm border border-cd-btn-bg bg-cd-btn-bg px-4 py-2.5 font-mono text-xs font-semibold tracking-wider text-cd-btn-ink uppercase transition hover:opacity-90"
            >
              Continue
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </button>
            <span className="font-mono text-xs text-cd-faint">
              {Object.keys(verifiedKeys).length} key
              {Object.keys(verifiedKeys).length !== 1 ? "s" : ""} verified
            </span>
          </div>
        </div>
      </section>
    );
  }

  // ---------------------------------------------------------------------------
  // Stage 2: Identity & Behavior
  // ---------------------------------------------------------------------------

  function renderStage2() {
    return (
      <section className="space-y-5">
        <div className="space-y-5 rounded-lg border border-cd-line bg-cd-surface p-6">
          <div>
            <h2
              ref={stepHeadingRef}
              tabIndex={-1}
              className="text-base font-semibold text-cd-text focus:outline-hidden"
            >
              Stage 2: Assistant Identity & Behavior
            </h2>
            <p className="mt-1 text-xs text-cd-muted">
              Give your assistant a name and tune how it communicates with you.
            </p>
          </div>

          {/* Identity */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="onboarding-assistant-name"
                className="font-mono text-xs font-medium text-cd-text"
              >
                Assistant Name
              </label>
              <input
                id="onboarding-assistant-name"
                type="text"
                maxLength={ASSISTANT_NAME_MAX_LENGTH}
                value={assistantName}
                onChange={(e) => {
                  const v = stripAssistantNameUnsafeChars(e.target.value).slice(
                    0,
                    ASSISTANT_NAME_MAX_LENGTH,
                  );
                  setAssistantName(v);
                }}
                placeholder={DEFAULT_ASSISTANT_NAME}
                className="w-full rounded-sm border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-line-strong focus:outline-hidden"
              />
              <div className="mt-1 flex flex-wrap gap-1.5">
                {ASSISTANT_NAME_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setAssistantName(preset)}
                    className="border border-cd-line bg-cd-bg px-2.5 py-1 font-mono text-3xs text-cd-muted transition hover:border-cd-text hover:text-cd-text"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <label
                htmlFor="onboarding-preferred-address"
                className="font-mono text-xs font-medium text-cd-text"
              >
                What should {assistantName || "JARVIS"} call you?
              </label>
              <input
                id="onboarding-preferred-address"
                type="text"
                maxLength={32}
                value={preferredAddress}
                onChange={(e) => setPreferredAddress(e.target.value)}
                placeholder="Boss, Divyesh…"
                className="w-full rounded-sm border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-line-strong focus:outline-hidden"
              />
            </div>
          </div>

          {/* Behavior matrix */}
          <BehaviorPreferencesMatrix
            assistantName={assistantName || DEFAULT_ASSISTANT_NAME}
            prefs={behaviorPrefs}
            onChange={(patch) =>
              setBehaviorPrefs((prev) => ({ ...prev, ...patch }))
            }
          />

          <div className="flex gap-3 pt-1">
            <button
              type="button"
              onClick={() => setStage(1)}
              className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 border border-cd-line px-4 py-2.5 font-mono text-xs tracking-wider text-cd-muted uppercase transition hover:border-cd-text hover:text-cd-text"
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" />
              Back
            </button>
            <button
              type="button"
              onClick={() => {
                const v = validateAssistantNameInput(assistantName);
                if (!v.ok) return;
                setGlobalAssistantName(v.value);
                setStage(3);
              }}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-sm border border-cd-btn-bg bg-cd-btn-bg px-4 py-2.5 font-mono text-xs font-semibold tracking-wider text-cd-btn-ink uppercase transition hover:opacity-90"
            >
              Continue
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>
    );
  }

  // ---------------------------------------------------------------------------
  // Stage 3: Resume
  // ---------------------------------------------------------------------------

  function renderStage3() {
    return (
      <section className="space-y-5">
        <div className="space-y-5 rounded-lg border border-cd-line bg-cd-surface p-6">
          <div>
            <h2
              ref={stepHeadingRef}
              tabIndex={-1}
              className="text-base font-semibold text-cd-text focus:outline-hidden"
            >
              Stage 3: Resume Import
            </h2>
            <p className="mt-1 text-xs text-cd-muted">
              Upload your PDF resume (&le; 8 MB) so JARVIS can extract skills,
              experience, and projects. Gemini 4 Hydrogen processes it
              multimodally.
            </p>
          </div>

          {/* Upload zone */}
          <label
            htmlFor="onboarding-resume-file"
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragActive(true);
            }}
            onDragLeave={() => setIsDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragActive(false);
              const dropped = e.dataTransfer.files?.[0];
              if (dropped) void processResumeFile(dropped);
            }}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-sm border border-dashed p-8 text-center transition ${
              isDragActive
                ? "border-cd-text bg-cd-surface-2"
                : "border-cd-line-strong bg-cd-bg hover:border-cd-muted"
            }`}
          >
            <FileUp className="mb-2 size-6 text-cd-muted" aria-hidden="true" />
            <span className="font-mono text-xs font-medium text-cd-text">
              {uploadingResume
                ? "Extracting via Gemini 4 Hydrogen…"
                : resumeFile
                  ? resumeFile.name
                  : "Drag & drop PDF or click to browse"}
            </span>
            <span className="mt-1 font-mono text-2xs text-cd-faint">
              PDF up to 8 MB
            </span>
            <input
              id="onboarding-resume-file"
              type="file"
              accept="application/pdf"
              disabled={uploadingResume}
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void processResumeFile(f);
              }}
            />
          </label>

          {workspaceConnected ? (
            <GoogleDriveResumePicker
              setActive={false}
              disabled={uploadingResume}
              onError={(msg) => setResumeError(msg)}
              onImported={(payload) => {
                if (!payload.resume) return;
                setResumeError(null);
                setResumeSkipped(false);
                setResumePreview({
                  id: payload.resume.id,
                  version: payload.resume.version,
                  fileName: payload.resume.fileName,
                  summaryText: payload.resume.summaryText,
                  isActive: payload.resume.isActive,
                  extracted: normalizeOnboardingResumeExtract(
                    payload.resume.parsedJson,
                    payload.resume.summaryText,
                  ),
                });
              }}
            />
          ) : null}

          {resumeError ? (
            <p
              role="alert"
              className="border border-cd-bad/40 bg-cd-bad/10 px-3 py-2.5 font-mono text-xs text-cd-bad"
            >
              {resumeError}
            </p>
          ) : null}

          {resumePreview ? (
            <div
              role="status"
              aria-live="polite"
              className="space-y-3 rounded-sm border border-cd-line-strong bg-cd-bg p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-cd-line pb-3">
                <div>
                  <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
                    Extracted Preview
                  </p>
                  <p className="mt-0.5 text-sm font-semibold text-cd-text">
                    {resumePreview.fileName} · v{resumePreview.version}
                  </p>
                </div>
                <span className="border border-cd-line-strong bg-cd-surface-2 px-2 py-1 font-mono text-2xs text-cd-text">
                  {resumePreview.extracted.skills.length} skills ·{" "}
                  {resumePreview.extracted.experience.length} roles ·{" "}
                  {resumePreview.extracted.projects.length} projects
                </span>
              </div>
              <p className="text-xs/relaxed text-cd-text">
                {resumePreview.extracted.summary}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {resumePreview.extracted.skills.slice(0, 10).map((s) => (
                  <span
                    key={`${s.category}-${s.name}`}
                    className="border border-cd-line bg-cd-surface px-2 py-0.5 font-mono text-2xs text-cd-text"
                  >
                    {s.name}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap gap-3 pt-1">
            <button
              type="button"
              onClick={() => setStage(2)}
              className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 border border-cd-line px-4 py-2.5 font-mono text-xs tracking-wider text-cd-muted uppercase transition hover:border-cd-text hover:text-cd-text"
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" />
              Back
            </button>
            {resumePreview ? (
              <button
                type="button"
                onClick={() => setStage(4)}
                className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-sm border border-cd-btn-bg bg-cd-btn-bg px-4 py-2.5 font-mono text-xs font-semibold tracking-wider text-cd-btn-ink uppercase transition hover:opacity-90"
              >
                Save Resume & Continue
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setResumeSkipped(true);
                setStage(4);
              }}
              disabled={uploadingResume}
              className="min-h-11 cursor-pointer border border-cd-line px-4 py-2.5 font-mono text-xs tracking-wider text-cd-muted uppercase transition hover:border-cd-text hover:text-cd-text disabled:opacity-50"
            >
              Not job searching — Skip Resume
            </button>
          </div>
        </div>
      </section>
    );
  }

  // ---------------------------------------------------------------------------
  // Stage 4: Job Search & Apply Profile
  // ---------------------------------------------------------------------------

  function renderStage4() {
    return (
      <section className="space-y-5">
        <div className="space-y-5 rounded-lg border border-cd-line bg-cd-surface p-6">
          <div>
            <h2
              ref={stepHeadingRef}
              tabIndex={-1}
              className="text-base font-semibold text-cd-text focus:outline-hidden"
            >
              Stage 4: Job Search & Apply Profile
            </h2>
            <p className="mt-1 text-xs text-cd-muted">
              Configure where JARVIS scouts and applies on your behalf, and how
              to answer standard application questions.
            </p>
          </div>

          {/* Apply Readiness Meter */}
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="font-mono text-xs text-cd-muted">
                Apply Readiness
              </span>
              <span className="font-mono text-xs font-semibold text-cd-text">
                {readiness}%
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-cd-line">
              <div
                className="h-1.5 rounded-full bg-cd-text transition-all"
                style={{ width: `${readiness}%` }}
              />
            </div>
          </div>

          {/* Platform selection */}
          <div className="space-y-2">
            <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
              Job Platforms
            </p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {PLATFORMS.map((p) => {
                const isSelected = applyProfile.selectedPlatforms.includes(
                  p.id,
                );
                return (
                  <div key={p.id} className="space-y-1">
                    <button
                      type="button"
                      onClick={() => {
                        setApplyProfile((prev) => ({
                          ...prev,
                          selectedPlatforms: isSelected
                            ? prev.selectedPlatforms.filter((x) => x !== p.id)
                            : [...prev.selectedPlatforms, p.id],
                        }));
                      }}
                      className={`w-full rounded-sm border px-3 py-2.5 text-left font-mono text-xs transition ${
                        isSelected
                          ? "border-cd-text bg-cd-surface-2 text-cd-text"
                          : "border-cd-line bg-cd-bg text-cd-muted hover:border-cd-line-strong"
                      }`}
                    >
                      <span className="block font-medium">{p.label}</span>
                      <span className="mt-0.5 block text-3xs text-cd-faint">
                        {p.badge}
                      </span>
                    </button>
                    {"requiresAck" in p && p.requiresAck && isSelected ? (
                      <label className="flex items-start gap-2 font-mono text-3xs text-cd-muted">
                        <input
                          type="checkbox"
                          checked={!!platformAck[p.id]}
                          onChange={(e) =>
                            setPlatformAck((prev) => ({
                              ...prev,
                              [p.id]: e.target.checked,
                            }))
                          }
                          className="mt-0.5 size-3 accent-cd-text"
                        />
                        <span>
                          I understand JARVIS{" "}
                          {p.id === "linkedin"
                            ? "assists only — I submit manually"
                            : "may auto-apply with my approval"}
                        </span>
                      </label>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Apply questions */}
          <div className="space-y-3">
            <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
              Candidate Details
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="font-mono text-xs text-cd-muted">
                  Current Role
                </label>
                <input
                  type="text"
                  value={applyProfile.currentRole}
                  onChange={(e) =>
                    setApplyProfile((p) => ({
                      ...p,
                      currentRole: e.target.value,
                    }))
                  }
                  placeholder="Senior Software Engineer"
                  className="w-full rounded-sm border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-line-strong focus:outline-hidden"
                />
              </div>
              <div className="space-y-1">
                <label className="font-mono text-xs text-cd-muted">
                  Current Company
                </label>
                <input
                  type="text"
                  value={applyProfile.currentCompany}
                  onChange={(e) =>
                    setApplyProfile((p) => ({
                      ...p,
                      currentCompany: e.target.value,
                    }))
                  }
                  placeholder="Acme Corp"
                  className="w-full rounded-sm border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-line-strong focus:outline-hidden"
                />
              </div>
              <div className="space-y-1">
                <label className="font-mono text-xs text-cd-muted">
                  Current CTC (₹/yr)
                </label>
                <input
                  type="number"
                  value={applyProfile.currentCtcInr}
                  onChange={(e) =>
                    setApplyProfile((p) => ({
                      ...p,
                      currentCtcInr: e.target.value,
                    }))
                  }
                  placeholder="1200000"
                  className="w-full rounded-sm border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-line-strong focus:outline-hidden"
                />
              </div>
              <div className="space-y-1">
                <label className="font-mono text-xs text-cd-muted">
                  Expected CTC Minimum (₹/yr)
                </label>
                <input
                  type="number"
                  value={applyProfile.expectedCtcMinInr}
                  onChange={(e) =>
                    setApplyProfile((p) => ({
                      ...p,
                      expectedCtcMinInr: e.target.value,
                    }))
                  }
                  placeholder="1800000"
                  className="w-full rounded-sm border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-line-strong focus:outline-hidden"
                />
              </div>
            </div>

            {/* Notice period */}
            <div className="space-y-1.5">
              <p className="font-mono text-xs text-cd-muted">Notice Period</p>
              <div className="flex flex-wrap gap-2">
                {["0", "15", "30", "60", "90"].map((days) => (
                  <button
                    key={days}
                    type="button"
                    onClick={() =>
                      setApplyProfile((p) => ({
                        ...p,
                        noticePeriodDays: days,
                      }))
                    }
                    className={`rounded-sm border px-3 py-1.5 font-mono text-xs transition ${
                      applyProfile.noticePeriodDays === days
                        ? "border-cd-text bg-cd-surface-2 text-cd-text"
                        : "border-cd-line bg-cd-bg text-cd-muted hover:border-cd-text"
                    }`}
                  >
                    {days === "0" ? "Immediate" : `${days} Days`}
                  </button>
                ))}
              </div>
            </div>

            {/* Work mode */}
            <div className="space-y-1.5">
              <p className="font-mono text-xs text-cd-muted">Work Mode</p>
              <div className="flex flex-wrap gap-2">
                {["Remote", "Hybrid", "On-site"].map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() =>
                      setApplyProfile((p) => ({ ...p, workMode: mode }))
                    }
                    className={`rounded-sm border px-3 py-1.5 font-mono text-xs transition ${
                      applyProfile.workMode === mode
                        ? "border-cd-text bg-cd-surface-2 text-cd-text"
                        : "border-cd-line bg-cd-bg text-cd-muted hover:border-cd-text"
                    }`}
                  >
                    {mode}
                  </button>
                ))}
              </div>
            </div>

            {/* Target roles */}
            <div className="space-y-1.5">
              <p className="font-mono text-xs text-cd-muted">Target Roles</p>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newTargetRole}
                  onChange={(e) => setNewTargetRole(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      const v = newTargetRole.trim();
                      if (v) {
                        setApplyProfile((p) => ({
                          ...p,
                          targetRoles: [...p.targetRoles, v],
                        }));
                        setNewTargetRole("");
                      }
                    }
                  }}
                  placeholder="e.g. Senior Full-Stack Engineer"
                  className="flex-1 rounded-sm border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-line-strong focus:outline-hidden"
                />
                <button
                  type="button"
                  onClick={() => {
                    const v = newTargetRole.trim();
                    if (v) {
                      setApplyProfile((p) => ({
                        ...p,
                        targetRoles: [...p.targetRoles, v],
                      }));
                      setNewTargetRole("");
                    }
                  }}
                  className="border border-cd-line px-3 font-mono text-xs text-cd-muted transition hover:border-cd-text hover:text-cd-text"
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {applyProfile.targetRoles.map((role, idx) => (
                  <span
                    key={idx}
                    className="inline-flex items-center gap-1 border border-cd-line bg-cd-surface px-2 py-0.5 font-mono text-2xs text-cd-text"
                  >
                    {role}
                    <button
                      type="button"
                      onClick={() =>
                        setApplyProfile((p) => ({
                          ...p,
                          targetRoles: p.targetRoles.filter(
                            (_, i) => i !== idx,
                          ),
                        }))
                      }
                      className="text-cd-faint transition hover:text-cd-bad"
                      aria-label={`Remove ${role}`}
                    >
                      <X className="size-2.5" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            </div>

            {/* Links */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {(
                [
                  {
                    key: "portfolioUrl" as const,
                    label: "Portfolio URL",
                    placeholder: "https://…",
                  },
                  {
                    key: "githubUrl" as const,
                    label: "GitHub",
                    placeholder: "https://github.com/…",
                  },
                  {
                    key: "linkedinUrl" as const,
                    label: "LinkedIn",
                    placeholder: "https://linkedin.com/in/…",
                  },
                ] as const
              ).map((f) => (
                <div key={f.key} className="space-y-1">
                  <label className="font-mono text-xs text-cd-muted">
                    {f.label}
                  </label>
                  <input
                    type="url"
                    value={applyProfile[f.key]}
                    onChange={(e) =>
                      setApplyProfile((p) => ({
                        ...p,
                        [f.key]: e.target.value,
                      }))
                    }
                    placeholder={f.placeholder}
                    className="w-full rounded-sm border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-line-strong focus:outline-hidden"
                  />
                </div>
              ))}
            </div>

            {/* Pre-submit approval guardrail */}
            <label className="flex cursor-pointer items-center gap-2 font-mono text-xs text-cd-text">
              <input
                type="checkbox"
                checked={applyProfile.alwaysPauseForApproval}
                onChange={(e) =>
                  setApplyProfile((p) => ({
                    ...p,
                    alwaysPauseForApproval: e.target.checked,
                  }))
                }
                className="size-3.5 accent-cd-text"
              />
              Always pause for my approval before final submit
            </label>
          </div>

          <div className="flex gap-3 pt-1">
            <button
              type="button"
              onClick={() => setStage(3)}
              className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 border border-cd-line px-4 py-2.5 font-mono text-xs tracking-wider text-cd-muted uppercase transition hover:border-cd-text hover:text-cd-text"
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" />
              Back
            </button>
            <button
              type="button"
              onClick={() => setStage(5)}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-sm border border-cd-btn-bg bg-cd-btn-bg px-4 py-2.5 font-mono text-xs font-semibold tracking-wider text-cd-btn-ink uppercase transition hover:opacity-90"
            >
              Continue
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>
    );
  }

  // ---------------------------------------------------------------------------
  // Stage 5: Life OS
  // ---------------------------------------------------------------------------

  function renderStage5() {
    return (
      <section className="space-y-5">
        <div className="space-y-6 rounded-lg border border-cd-line bg-cd-surface p-6">
          <div>
            <h2
              ref={stepHeadingRef}
              tabIndex={-1}
              className="text-base font-semibold text-cd-text focus:outline-hidden"
            >
              Stage 5: Life OS Setup
            </h2>
            <p className="mt-1 text-xs text-cd-muted">
              Set up your daily operating context in one go. JARVIS uses this to
              give proactive, context-aware assistance.
            </p>
          </div>

          {/* Daily schedule */}
          <div className="space-y-3">
            <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
              Daily Schedule
            </p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {(
                [
                  {
                    key: "wakeTime" as const,
                    label: "Wake Time",
                  },
                  {
                    key: "deepWorkStart" as const,
                    label: "Deep Work Start",
                  },
                  {
                    key: "deepWorkEnd" as const,
                    label: "Deep Work End",
                  },
                  {
                    key: "sleepTime" as const,
                    label: "Sleep Time",
                  },
                ] as const
              ).map((f) => (
                <div key={f.key} className="space-y-1">
                  <label className="font-mono text-xs text-cd-muted">
                    {f.label}
                  </label>
                  <input
                    type="time"
                    value={lifeOs[f.key]}
                    onChange={(e) =>
                      setLifeOs((prev) => ({
                        ...prev,
                        [f.key]: e.target.value,
                      }))
                    }
                    className="w-full rounded-sm border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text focus:border-cd-line-strong focus:outline-hidden"
                  />
                </div>
              ))}
            </div>
            {/* Gym days */}
            <div className="space-y-1.5">
              <p className="font-mono text-xs text-cd-muted">
                Gym / Workout Days
              </p>
              <div className="flex flex-wrap gap-2">
                {WEEKDAY_LABELS.map((day, idx) => (
                  <button
                    key={day}
                    type="button"
                    onClick={() =>
                      setLifeOs((prev) => ({
                        ...prev,
                        gymDays: prev.gymDays.includes(idx)
                          ? prev.gymDays.filter((d) => d !== idx)
                          : [...prev.gymDays, idx],
                      }))
                    }
                    className={`w-9 rounded-sm border py-1.5 font-mono text-xs transition ${
                      lifeOs.gymDays.includes(idx)
                        ? "border-cd-text bg-cd-surface-2 text-cd-text"
                        : "border-cd-line bg-cd-bg text-cd-faint hover:border-cd-text"
                    }`}
                  >
                    {day}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Goals */}
          <div className="space-y-3">
            <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
              Future Goals
            </p>
            <div className="flex gap-2">
              <input
                type="text"
                value={newGoalTitle}
                onChange={(e) => setNewGoalTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const v = newGoalTitle.trim();
                    if (v) {
                      setLifeOs((prev) => ({
                        ...prev,
                        goals: [
                          ...prev.goals,
                          {
                            title: v,
                            kind: "career",
                            horizon: "short",
                            targetDate: "",
                          },
                        ],
                      }));
                      setNewGoalTitle("");
                    }
                  }
                }}
                placeholder="e.g. Land a staff engineer role at a Series B startup"
                className="flex-1 rounded-sm border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-line-strong focus:outline-hidden"
              />
              <button
                type="button"
                onClick={() => {
                  const v = newGoalTitle.trim();
                  if (v) {
                    setLifeOs((prev) => ({
                      ...prev,
                      goals: [
                        ...prev.goals,
                        {
                          title: v,
                          kind: "career",
                          horizon: "short",
                          targetDate: "",
                        },
                      ],
                    }));
                    setNewGoalTitle("");
                  }
                }}
                className="border border-cd-line px-3 font-mono text-xs text-cd-muted transition hover:border-cd-text hover:text-cd-text"
              >
                <Plus className="size-3.5" aria-hidden="true" />
              </button>
            </div>
            {lifeOs.goals.length > 0 ? (
              <ul className="space-y-1.5">
                {lifeOs.goals.map((g, idx) => (
                  <li
                    key={idx}
                    className="flex items-center justify-between gap-2 border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text"
                  >
                    {g.title}
                    <button
                      type="button"
                      onClick={() =>
                        setLifeOs((prev) => ({
                          ...prev,
                          goals: prev.goals.filter((_, i) => i !== idx),
                        }))
                      }
                      className="text-cd-faint transition hover:text-cd-bad"
                      aria-label={`Remove goal: ${g.title}`}
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          {/* Habits */}
          <div className="space-y-3">
            <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
              Daily Habits
            </p>
            <div className="flex flex-wrap gap-2">
              {[
                "Gym",
                "Study Block",
                "Protein Target",
                "Reading",
                "Cold Shower",
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    if (!lifeOs.habits.find((h) => h.name === preset)) {
                      setLifeOs((prev) => ({
                        ...prev,
                        habits: [
                          ...prev.habits,
                          { name: preset, targetDaysPerWeek: 5 },
                        ],
                      }));
                    }
                  }}
                  className={`border px-3 py-1.5 font-mono text-xs transition ${
                    lifeOs.habits.find((h) => h.name === preset)
                      ? "border-cd-text bg-cd-surface-2 text-cd-text"
                      : "border-cd-line bg-cd-bg text-cd-muted hover:border-cd-text"
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={newHabitName}
                onChange={(e) => setNewHabitName(e.target.value)}
                placeholder="Custom habit…"
                className="flex-1 rounded-sm border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-line-strong focus:outline-hidden"
              />
              <button
                type="button"
                onClick={() => {
                  const v = newHabitName.trim();
                  if (v) {
                    setLifeOs((prev) => ({
                      ...prev,
                      habits: [
                        ...prev.habits,
                        { name: v, targetDaysPerWeek: 5 },
                      ],
                    }));
                    setNewHabitName("");
                  }
                }}
                className="border border-cd-line px-3 font-mono text-xs text-cd-muted transition hover:border-cd-text hover:text-cd-text"
              >
                <Plus className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Finance snapshot */}
          <div className="space-y-3">
            <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
              Money OS — Optional Snapshot
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="font-mono text-xs text-cd-muted">
                  Monthly Take-Home (₹)
                </label>
                <input
                  type="number"
                  value={lifeOs.monthlyIncome}
                  onChange={(e) =>
                    setLifeOs((prev) => ({
                      ...prev,
                      monthlyIncome: e.target.value,
                    }))
                  }
                  placeholder="80000"
                  className="w-full rounded-sm border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-line-strong focus:outline-hidden"
                />
              </div>
              <div className="space-y-1">
                <label className="font-mono text-xs text-cd-muted">
                  Fixed Monthly Expenses (₹)
                </label>
                <input
                  type="number"
                  value={lifeOs.monthlyExpenses}
                  onChange={(e) =>
                    setLifeOs((prev) => ({
                      ...prev,
                      monthlyExpenses: e.target.value,
                    }))
                  }
                  placeholder="30000"
                  className="w-full rounded-sm border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-line-strong focus:outline-hidden"
                />
              </div>
            </div>
            {/* Loans */}
            <div className="space-y-2">
              <p className="font-mono text-xs text-cd-muted">
                Active Loans / EMIs
              </p>
              {lifeOs.loans.map((loan, idx) => (
                <div
                  key={idx}
                  className="flex items-center gap-2 border border-cd-line bg-cd-bg px-3 py-2"
                >
                  <span className="flex-1 truncate font-mono text-xs text-cd-text">
                    {loan.name} · ₹{loan.totalBalance} total · ₹
                    {loan.monthlyEmi}/mo
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setLifeOs((prev) => ({
                        ...prev,
                        loans: prev.loans.filter((_, i) => i !== idx),
                      }))
                    }
                    className="text-cd-faint transition hover:text-cd-bad"
                    aria-label={`Remove loan: ${loan.name}`}
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                </div>
              ))}
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newLoanName}
                  onChange={(e) => setNewLoanName(e.target.value)}
                  placeholder="Loan name (e.g. Home Loan)"
                  className="flex-1 rounded-sm border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-line-strong focus:outline-hidden"
                />
                <button
                  type="button"
                  onClick={() => {
                    const v = newLoanName.trim();
                    if (v) {
                      setLifeOs((prev) => ({
                        ...prev,
                        loans: [
                          ...prev.loans,
                          { name: v, totalBalance: "", monthlyEmi: "" },
                        ],
                      }));
                      setNewLoanName("");
                    }
                  }}
                  className="border border-cd-line px-3 font-mono text-xs text-cd-muted transition hover:border-cd-text hover:text-cd-text"
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>

          {/* Blueprint summary + commit */}
          <div className="space-y-3 rounded-sm border border-cd-line-strong bg-cd-bg p-4">
            <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
              Life OS Blueprint — Ready to Launch
            </p>
            <ul className="space-y-1 text-xs text-cd-text">
              <li>
                <span className="text-cd-muted">Assistant:</span>{" "}
                {assistantName || DEFAULT_ASSISTANT_NAME} (calls you{" "}
                {preferredAddress})
              </li>
              <li>
                <span className="text-cd-muted">Tone:</span>{" "}
                {behaviorPrefs.behaviorStyleTone}
              </li>
              <li>
                <span className="text-cd-muted">Keys verified:</span>{" "}
                {Object.keys(verifiedKeys).join(", ") || "none"}
              </li>
              <li>
                <span className="text-cd-muted">Resume:</span>{" "}
                {resumePreview
                  ? resumePreview.fileName
                  : resumeSkipped
                    ? "skipped"
                    : "none"}
              </li>
              <li>
                <span className="text-cd-muted">Apply readiness:</span>{" "}
                {readiness}%
              </li>
              <li>
                <span className="text-cd-muted">Goals:</span>{" "}
                {lifeOs.goals.length}
              </li>
              <li>
                <span className="text-cd-muted">Habits:</span>{" "}
                {lifeOs.habits.length}
              </li>
            </ul>
          </div>

          {completeError ? (
            <p
              role="alert"
              className="border border-cd-bad/40 bg-cd-bad/10 px-3 py-2.5 font-mono text-xs text-cd-bad"
            >
              {completeError}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-3 pt-1">
            <button
              type="button"
              onClick={() => setStage(4)}
              className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 border border-cd-line px-4 py-2.5 font-mono text-xs tracking-wider text-cd-muted uppercase transition hover:border-cd-text hover:text-cd-text"
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" />
              Back
            </button>
            <button
              type="button"
              onClick={() => void handleCommit()}
              disabled={completing}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-sm border border-cd-btn-bg bg-cd-btn-bg px-5 py-2.5 font-mono text-xs font-semibold tracking-wider text-cd-btn-ink uppercase transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {completing ? (
                "Launching OS…"
              ) : (
                <>
                  <Sparkles className="size-3.5" aria-hidden="true" />
                  Approve & Launch My OS
                </>
              )}
            </button>
          </div>
        </div>
      </section>
    );
  }

  // ---------------------------------------------------------------------------
  // Full render
  // ---------------------------------------------------------------------------

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      {/* Header */}
      <header className="space-y-4 border-b border-cd-line pb-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
              {activeStageMeta?.code} — {activeStageMeta?.label} ·{" "}
              {activeStageMeta?.time}
            </p>
            <h1 className="mt-1 font-display text-2xl font-black tracking-wider text-cd-text uppercase sm:text-3xl">
              Welcome, {firstName}
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-2 rounded-sm border border-cd-line-strong bg-cd-surface px-3 py-1.5 font-mono text-2xs text-cd-text">
              <ShieldCheck
                className="size-3.5 text-cd-muted"
                aria-hidden="true"
              />
              <span>{email}</span>
            </div>
            {isRerun ? (
              <Link
                href="/admin/preferences"
                className="border border-cd-line px-3 py-1.5 font-mono text-2xs tracking-wider text-cd-muted uppercase transition hover:border-cd-line-strong hover:text-cd-text"
              >
                Back to Settings
              </Link>
            ) : null}
          </div>
        </div>
        {renderStepper()}
      </header>

      {/* Stage content */}
      {stage === 1 && renderStage1()}
      {stage === 2 && renderStage2()}
      {stage === 3 && renderStage3()}
      {stage === 4 && renderStage4()}
      {stage === 5 && renderStage5()}
    </div>
  );
}
