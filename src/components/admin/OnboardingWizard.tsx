"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  FileUp,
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
import type {
  OnboardingGoalDraft,
  OnboardingProfileDraft,
  OnboardingScheduleDraft,
  OnboardingTurn,
} from "@/server/jarvis/onboarding/onboarding-service";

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

const MAX_PDF_BYTES = 8 * 1024 * 1024;
const WEEKDAY_LABELS = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
] as const;

const STEP_META = [
  { step: 1, code: "01 / 03", label: "IDENTITY & RESUME" },
  { step: 2, code: "02 / 03", label: "PERSONALITY CALIBRATION" },
  { step: 3, code: "03 / 03", label: "BRAIN COMPILATION" },
] as const;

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
  const previewPanelId = useId();
  const interviewInputHintId = useId();
  const stepAssistantNameHintId = useId();
  const stepHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const hasMountedRef = useRef(false);

  const [step, setStep] = useState<number>(
    initialStep >= 1 && initialStep <= 3 ? initialStep : 1,
  );

  // Step 1: Resume state
  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [isDragActive, setIsDragActive] = useState(false);
  const [uploadingResume, setUploadingResume] = useState(false);
  const [activatingResume, setActivatingResume] = useState(false);
  const [resumePreview, setResumePreview] =
    useState<OnboardingResumePreview | null>(initialResume);
  const [resumeSkipped, setResumeSkipped] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);

  // Step 2: Adaptive Interview state
  const [turnIndex, setTurnIndex] = useState(0);
  const [history, setHistory] = useState<OnboardingTurn[]>([]);
  const [currentQuestion, setCurrentQuestion] = useState<string>(
    "What name would you like to give me?",
  );
  const [quickReplies, setQuickReplies] = useState<string[]>([
    ...ASSISTANT_NAME_PRESETS,
  ]);
  const [answerInput, setAnswerInput] = useState("");
  const [interviewError, setInterviewError] = useState<string | null>(null);
  const [interviewLoading, setInterviewLoading] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(true);

  // Step 3: Profile Draft + inline add inputs
  const [profileDraft, setProfileDraft] = useState<OnboardingProfileDraft>({
    assistantName: resolveAssistantName(initialDraft?.assistantName),
    preferredAddress:
      initialDraft?.preferredAddress?.trim() || firstName || "Boss",
    personaRules: initialDraft?.personaRules ?? [],
    initialGoals: initialDraft?.initialGoals ?? [],
    scheduleWindows: initialDraft?.scheduleWindows ?? [
      {
        title: "Core Deep Work",
        kind: "deep_work",
        startHour: 9,
        endHour: 18,
        daysOfWeek: [1, 2, 3, 4, 5],
      },
    ],
  });
  const [newRuleText, setNewRuleText] = useState("");
  const [newGoalTitle, setNewGoalTitle] = useState("");
  const [completing, setCompleting] = useState(false);
  const [completeError, setCompleteError] = useState<string | null>(null);

  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }
    stepHeadingRef.current?.focus();
  }, [step]);

  const activeStepMeta = STEP_META.find((m) => m.step === step) ?? STEP_META[0];
  const resumeSummaryText = resumePreview?.summaryText ?? "";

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
            "Resume extraction failed. You can skip for now.",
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
    } catch {
      setResumeError("Network error extracting resume. You can skip for now.");
    } finally {
      setUploadingResume(false);
    }
  }

  async function handleSaveResumeAndContinue() {
    if (!resumePreview) return;
    setActivatingResume(true);
    setResumeError(null);
    try {
      const res = await fetch("/api/admin/onboarding/resume", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "activate",
          resumeId: resumePreview.id,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
          detail?: string;
        };
        setResumeError(
          body.error ?? body.detail ?? "Failed to activate resume.",
        );
        return;
      }
      setResumePreview((prev) => (prev ? { ...prev, isActive: true } : prev));
      setStep(2);
    } catch {
      setResumeError("Network error saving resume.");
    } finally {
      setActivatingResume(false);
    }
  }

  async function handleSkipResume() {
    setResumeSkipped(true);
    setResumeError(null);
    void fetch("/api/admin/onboarding/resume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "skip" }),
    }).catch(() => {});
    setStep(2);
  }

  async function submitInterviewAnswer(answerText: string) {
    if (interviewLoading) return;
    const isAssistantNameTurn =
      turnIndex === 0 &&
      /name\s+would\s+you\s+like\s+to\s+give\s+me/i.test(currentQuestion);

    let cleanAnswer = answerText.trim();
    if (isAssistantNameTurn) {
      const validation = validateAssistantNameInput(answerText);
      if (!validation.ok) {
        setInterviewError(validation.error);
        return;
      }
      cleanAnswer = validation.value;
    }

    if (!cleanAnswer) return;

    setInterviewError(null);
    const nextHistory = [
      ...history,
      { question: currentQuestion, answer: cleanAnswer },
    ];
    const nextTurn = turnIndex + 1;
    setHistory(nextHistory);
    setTurnIndex(nextTurn);
    setAnswerInput("");
    setInterviewLoading(true);

    try {
      const res = await fetch("/api/admin/onboarding/interview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          turnIndex: nextTurn,
          history: nextHistory,
          resumeSummary: resumeSummaryText,
          currentDraft: profileDraft,
          ...(isAssistantNameTurn ? { assistantName: cleanAnswer } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        assistantName?: string;
        nextQuestion?: string | null;
        quickReplies?: string[];
        done?: boolean;
        profileDraft?: OnboardingProfileDraft;
        error?: string;
        detail?: string;
      };

      if (!res.ok) {
        setHistory(history);
        setTurnIndex(turnIndex);
        setAnswerInput(cleanAnswer);
        setInterviewError(
          data.error ?? data.detail ?? "Unable to save interview answer.",
        );
        return;
      }

      if (data.assistantName) {
        setGlobalAssistantName(data.assistantName);
      }

      if (data.profileDraft) {
        setProfileDraft(data.profileDraft);
      }

      if (data.done || !data.nextQuestion) {
        setStep(3);
      } else {
        setCurrentQuestion(data.nextQuestion);
        setQuickReplies(data.quickReplies ?? []);
      }
    } catch {
      if (nextTurn >= 6) {
        setStep(3);
      }
    } finally {
      setInterviewLoading(false);
    }
  }

  function updateGoal(index: number, patch: Partial<OnboardingGoalDraft>) {
    setProfileDraft((prev) => ({
      ...prev,
      initialGoals: prev.initialGoals.map((g, idx) =>
        idx === index ? { ...g, ...patch } : g,
      ),
    }));
  }

  function updateSchedule(
    index: number,
    patch: Partial<OnboardingScheduleDraft>,
  ) {
    setProfileDraft((prev) => ({
      ...prev,
      scheduleWindows: prev.scheduleWindows.map((w, idx) =>
        idx === index ? { ...w, ...patch } : w,
      ),
    }));
  }

  function addCustomRule() {
    const clean = newRuleText.trim();
    if (!clean) return;
    setProfileDraft((prev) => ({
      ...prev,
      personaRules: [...prev.personaRules, clean],
    }));
    setNewRuleText("");
  }

  function addCustomGoal() {
    const clean = newGoalTitle.trim();
    if (!clean) return;
    setProfileDraft((prev) => ({
      ...prev,
      initialGoals: [
        ...prev.initialGoals,
        { title: clean, kind: "career", horizon: "short" },
      ],
    }));
    setNewGoalTitle("");
  }

  async function handleCompleteOnboarding() {
    const validatedName = validateAssistantNameInput(
      profileDraft.assistantName ?? DEFAULT_ASSISTANT_NAME,
    );
    if (!validatedName.ok) {
      setCompleteError(validatedName.error);
      return;
    }

    setCompleting(true);
    setCompleteError(null);
    try {
      const res = await fetch("/api/admin/onboarding/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...profileDraft,
          assistantName: validatedName.value,
          history,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
          detail?: string;
        };
        setCompleteError(
          body.error ?? body.detail ?? "Failed to save onboarding profile.",
        );
        return;
      }
      setGlobalAssistantName(validatedName.value);
      const data = (await res.json()) as { redirectTo?: string };
      router.push(data.redirectTo ?? "/admin/chat?welcome=1");
      router.refresh();
    } catch {
      setCompleteError("Network error completing onboarding.");
    } finally {
      setCompleting(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      {/* Header + Progress Stepper */}
      <header className="space-y-4 border-b border-cd-line pb-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
              {activeStepMeta.code} — {activeStepMeta.label}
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
              <span className="text-cd-faint">·</span>
              <span className="text-cd-muted">
                {workspaceConnected
                  ? "Workspace: Calendar · Gmail Drafts · Tasks · Drive"
                  : "Google SSO Active"}
              </span>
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

        <nav aria-label="Onboarding progress">
          <ol className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {STEP_META.map((item) => {
              const isCurrent = item.step === step;
              const isDone = item.step < step;
              return (
                <li
                  key={item.step}
                  aria-current={isCurrent ? "step" : undefined}
                  className={`flex items-center justify-between rounded-sm border px-3 py-2 font-mono text-2xs transition ${
                    isCurrent
                      ? "border-cd-text bg-cd-surface-2 text-cd-text"
                      : isDone
                        ? "border-cd-line-strong bg-cd-surface text-cd-text"
                        : "border-cd-line bg-cd-bg text-cd-faint"
                  }`}
                >
                  <span>
                    {item.code} · {item.label}
                  </span>
                  {isDone ? (
                    <Check className="size-3.5 text-cd-ok" aria-hidden="true" />
                  ) : null}
                </li>
              );
            })}
          </ol>
        </nav>
      </header>

      {/* STEP 1: Identity Verification & Multimodal Resume Ingestion */}
      {step === 1 && (
        <section className="space-y-5 rounded-lg border border-cd-line bg-cd-surface p-6">
          <div>
            <h2
              ref={stepHeadingRef}
              tabIndex={-1}
              className="text-base font-semibold text-cd-text focus:outline-hidden"
            >
              Step 1: Multimodal Resume Ingestion
            </h2>
            <p className="mt-1 text-xs text-cd-muted">
              Drop or upload your PDF resume (&le; 8 MB) so Gemini 4 Hydrogen
              can extract your headline, skills, experience, and key projects.
            </p>
          </div>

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
              if (dropped) {
                void processResumeFile(dropped);
              }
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
                ? "Extracting resume via Gemini 4 Hydrogen..."
                : resumeFile
                  ? resumeFile.name
                  : "Drag & drop PDF resume here, or click to browse"}
            </span>
            <span className="mt-1 font-mono text-2xs text-cd-faint">
              PDF up to 8 MB · Backblaze B2 &amp; Knowledge Vault ready
            </span>
            <input
              id="onboarding-resume-file"
              type="file"
              accept="application/pdf"
              disabled={uploadingResume}
              className="sr-only"
              onChange={(e) => {
                const picked = e.target.files?.[0];
                if (picked) {
                  void processResumeFile(picked);
                }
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
              className="border border-cd-bad/40 bg-cd-bad/10 px-3.5 py-2.5 font-mono text-xs text-cd-bad"
            >
              {resumeError}
            </p>
          ) : null}

          {resumePreview ? (
            <div
              role="status"
              aria-live="polite"
              className="space-y-4 rounded-sm border border-cd-line-strong bg-cd-bg p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-cd-line pb-3">
                <div>
                  <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
                    Extracted Structured Preview
                  </p>
                  <p className="mt-0.5 text-sm font-semibold text-cd-text">
                    {resumePreview.fileName} · v{resumePreview.version}
                  </p>
                </div>
                <span className="border border-cd-line-strong bg-cd-surface-2 px-2.5 py-1 font-mono text-2xs text-cd-text">
                  {resumePreview.extracted.skills.length} skills ·{" "}
                  {resumePreview.extracted.experience.length} roles ·{" "}
                  {resumePreview.extracted.projects.length} projects
                </span>
              </div>

              <div>
                <p className="font-mono text-3xs tracking-wider text-cd-faint uppercase">
                  Headline &amp; Executive Bio
                </p>
                <p className="mt-1 text-xs/relaxed text-cd-text">
                  {resumePreview.extracted.summary}
                </p>
              </div>

              {resumePreview.extracted.skills.length > 0 ? (
                <div>
                  <p className="font-mono text-3xs tracking-wider text-cd-faint uppercase">
                    Top Skills
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {resumePreview.extracted.skills.slice(0, 14).map((s) => (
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

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {resumePreview.extracted.experience.length > 0 ? (
                  <div>
                    <p className="font-mono text-3xs tracking-wider text-cd-faint uppercase">
                      Experience Roles
                    </p>
                    <ul className="mt-1.5 space-y-1.5">
                      {resumePreview.extracted.experience
                        .slice(0, 4)
                        .map((exp, idx) => (
                          <li
                            key={`${exp.company}-${idx}`}
                            className="border border-cd-line bg-cd-surface px-2.5 py-1.5 text-xs text-cd-text"
                          >
                            <span className="font-medium">{exp.role}</span>{" "}
                            <span className="text-cd-muted">
                              @ {exp.company} ({exp.startDate} – {exp.endDate})
                            </span>
                          </li>
                        ))}
                    </ul>
                  </div>
                ) : null}

                {resumePreview.extracted.projects.length > 0 ? (
                  <div>
                    <p className="font-mono text-3xs tracking-wider text-cd-faint uppercase">
                      Key Projects
                    </p>
                    <ul className="mt-1.5 space-y-1.5">
                      {resumePreview.extracted.projects
                        .slice(0, 4)
                        .map((proj, idx) => (
                          <li
                            key={`${proj.title}-${idx}`}
                            className="border border-cd-line bg-cd-surface px-2.5 py-1.5 text-xs text-cd-text"
                          >
                            <span className="font-medium">{proj.title}</span>
                            {proj.techStack.length > 0 ? (
                              <span className="text-cd-muted">
                                {" "}
                                · {proj.techStack.slice(0, 4).join(", ")}
                              </span>
                            ) : null}
                          </li>
                        ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={handleSaveResumeAndContinue}
              disabled={!resumePreview || uploadingResume || activatingResume}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-sm border border-cd-btn-bg bg-cd-btn-bg px-4 py-2.5 font-mono text-xs font-semibold tracking-wider text-cd-btn-ink uppercase transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {activatingResume
                ? "Indexing Resume..."
                : "Save Resume & Continue"}
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={handleSkipResume}
              disabled={uploadingResume || activatingResume}
              className="min-h-11 cursor-pointer rounded-sm border border-cd-line-strong px-4 py-2.5 font-mono text-xs tracking-wider text-cd-muted uppercase transition hover:border-cd-text hover:text-cd-text disabled:opacity-50"
            >
              Skip Resume for Now
            </button>
          </div>
        </section>
      )}

      {/* STEP 2: Adaptive AI Personality & Operating Calibration */}
      {step === 2 && (
        <section className="grid grid-cols-1 gap-6 lg:grid-cols-[1.4fr_1fr]">
          <div className="space-y-5 rounded-lg border border-cd-line bg-cd-surface p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-cd-line pb-3">
              <div>
                <h2
                  ref={stepHeadingRef}
                  tabIndex={-1}
                  className="text-base font-semibold text-cd-text focus:outline-hidden"
                >
                  Step 2: Personality &amp; Operating Calibration
                </h2>
                <span className="mt-1 inline-flex items-center gap-1.5 font-mono text-3xs tracking-widest text-cd-muted uppercase">
                  <Sparkles className="size-3.5" aria-hidden="true" />
                  Question {Math.min(turnIndex + 1, 8)} (6 core + up to 2
                  follow-ups)
                </span>
              </div>
              <button
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex cursor-pointer items-center gap-1 border border-cd-line px-2.5 py-1 font-mono text-3xs text-cd-muted uppercase hover:text-cd-text"
              >
                <ArrowLeft className="size-3" aria-hidden="true" />
                Resume
              </button>
            </div>

            {history.length > 0 ? (
              <div className="max-h-56 space-y-2.5 overflow-y-auto border border-cd-line bg-cd-bg p-3">
                {history.map((turn, idx) => (
                  <div
                    key={`${idx}-${turn.answer.slice(0, 12)}`}
                    className="space-y-1 border-b border-cd-line pb-2 last:border-b-0 last:pb-0"
                  >
                    <p className="font-mono text-3xs text-cd-faint">
                      Q{idx + 1}: {turn.question}
                    </p>
                    <p className="text-xs text-cd-text">
                      <span className="font-mono text-cd-muted">&gt; </span>
                      {turn.answer}
                    </p>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="space-y-3">
              <p className="text-base/relaxed font-medium text-cd-text">
                {currentQuestion}
              </p>

              {quickReplies.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {quickReplies.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      disabled={interviewLoading}
                      onClick={() => void submitInterviewAnswer(chip)}
                      className="cursor-pointer rounded-sm border border-cd-line-strong bg-cd-bg px-3 py-1.5 text-left font-mono text-xs text-cd-text transition hover:border-cd-text hover:bg-cd-surface-2 disabled:opacity-50"
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitInterviewAnswer(answerInput);
              }}
              className="space-y-2"
            >
              <label
                htmlFor="onboarding-interview-answer"
                className="block font-mono text-3xs tracking-wider text-cd-muted uppercase"
              >
                Your Answer
              </label>
              <div className="flex gap-2">
                <input
                  id="onboarding-interview-answer"
                  name="interviewAnswer"
                  type="text"
                  enterKeyHint="send"
                  maxLength={
                    turnIndex === 0 ? ASSISTANT_NAME_MAX_LENGTH : undefined
                  }
                  aria-describedby={
                    turnIndex === 0 ? interviewInputHintId : undefined
                  }
                  value={answerInput}
                  onChange={(e) => {
                    const nextVal =
                      turnIndex === 0
                        ? e.target.value
                            .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
                            .replace(/<[^>]*>/g, "")
                            .replace(/[<>]/g, "")
                            .slice(0, ASSISTANT_NAME_MAX_LENGTH)
                        : e.target.value;
                    setAnswerInput(nextVal);
                    if (interviewError) setInterviewError(null);
                  }}
                  onBlur={() => {
                    if (turnIndex === 0 && answerInput) {
                      const clean = stripAssistantNameUnsafeChars(answerInput);
                      setAnswerInput(clean.slice(0, ASSISTANT_NAME_MAX_LENGTH));
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void submitInterviewAnswer(answerInput);
                    }
                  }}
                  placeholder={
                    turnIndex === 0
                      ? "Enter custom assistant name (1–24 chars) or click a preset..."
                      : "Type your custom preference or choose a quick reply..."
                  }
                  className="min-h-11 flex-1 rounded-sm border border-cd-line-strong bg-cd-bg px-3 py-2 text-sm text-cd-text placeholder:text-cd-faint focus:border-cd-text focus:outline-hidden"
                />
                <button
                  type="submit"
                  disabled={interviewLoading || !answerInput.trim()}
                  className="min-h-11 cursor-pointer rounded-sm border border-cd-btn-bg bg-cd-btn-bg px-4 py-2 font-mono text-xs font-semibold tracking-wider text-cd-btn-ink uppercase transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {interviewLoading ? "..." : "Next"}
                </button>
              </div>
              {turnIndex === 0 ? (
                <p
                  id={interviewInputHintId}
                  className="font-mono text-2xs text-cd-faint"
                >
                  Choose a preset above or type a custom name (1–24 characters;
                  control chars &amp; HTML stripped).
                </p>
              ) : null}
              {interviewError ? (
                <p role="alert" className="font-mono text-xs text-cd-bad">
                  {interviewError}
                </p>
              ) : null}
            </form>
          </div>

          {/* Collapsible Live Compiled Profile Preview Side Panel */}
          <aside className="rounded-lg border border-cd-line bg-cd-surface p-5">
            <button
              type="button"
              aria-expanded={previewOpen}
              aria-controls={previewPanelId}
              onClick={() => setPreviewOpen((v) => !v)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 text-left"
            >
              <div>
                <p className="font-mono text-3xs tracking-eyebrow text-cd-muted uppercase">
                  Live Extraction
                </p>
                <h3 className="mt-0.5 text-sm font-semibold text-cd-text">
                  Compiled Profile Preview
                </h3>
              </div>
              {previewOpen ? (
                <ChevronUp
                  className="size-4 text-cd-muted"
                  aria-hidden="true"
                />
              ) : (
                <ChevronDown
                  className="size-4 text-cd-muted"
                  aria-hidden="true"
                />
              )}
            </button>

            <div
              id={previewPanelId}
              hidden={!previewOpen}
              className="mt-4 space-y-4 border-t border-cd-line pt-4 text-xs"
            >
              <div>
                <p className="font-mono text-3xs tracking-wider text-cd-faint uppercase">
                  Assistant Display Name
                </p>
                <p className="mt-1 font-medium text-cd-text">
                  {profileDraft.assistantName || DEFAULT_ASSISTANT_NAME}
                </p>
              </div>

              <div>
                <p className="font-mono text-3xs tracking-wider text-cd-faint uppercase">
                  Preferred Address
                </p>
                <p className="mt-1 font-medium text-cd-text">
                  {profileDraft.preferredAddress || firstName}
                </p>
              </div>

              <div>
                <p className="font-mono text-3xs tracking-wider text-cd-faint uppercase">
                  Persona Rules ({profileDraft.personaRules.length})
                </p>
                {profileDraft.personaRules.length === 0 ? (
                  <p className="mt-1 text-cd-faint">
                    Captured as you answer questions...
                  </p>
                ) : (
                  <ul className="mt-1.5 space-y-1">
                    {profileDraft.personaRules.map((rule, idx) => (
                      <li
                        key={`${idx}-${rule}`}
                        className="border border-cd-line bg-cd-bg px-2.5 py-1.5 text-cd-text"
                      >
                        {rule}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <p className="font-mono text-3xs tracking-wider text-cd-faint uppercase">
                  Initial 90-Day Goals ({profileDraft.initialGoals.length})
                </p>
                {profileDraft.initialGoals.length === 0 ? (
                  <p className="mt-1 text-cd-faint">Awaiting Q3 answer...</p>
                ) : (
                  <ul className="mt-1.5 space-y-1">
                    {profileDraft.initialGoals.map((goal, idx) => (
                      <li
                        key={`${idx}-${goal.title}`}
                        className="border border-cd-line bg-cd-bg px-2.5 py-1.5 text-cd-text"
                      >
                        <span className="font-mono text-3xs text-cd-muted uppercase">
                          [{goal.kind}]{" "}
                        </span>
                        {goal.title}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <p className="font-mono text-3xs tracking-wider text-cd-faint uppercase">
                  Schedule Windows ({profileDraft.scheduleWindows.length})
                </p>
                <ul className="mt-1.5 space-y-1">
                  {profileDraft.scheduleWindows.map((win, idx) => (
                    <li
                      key={`${idx}-${win.title}`}
                      className="border border-cd-line bg-cd-bg px-2.5 py-1.5 text-cd-text"
                    >
                      <span className="font-medium">{win.title}</span>{" "}
                      <span className="font-mono text-2xs text-cd-muted">
                        ({String(win.startHour).padStart(2, "0")}:00–
                        {String(win.endHour).padStart(2, "0")}:00)
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </aside>
        </section>
      )}

      {/* STEP 3: Profile Review & Command Deck Compilation */}
      {step === 3 && (
        <section className="space-y-6 rounded-lg border border-cd-line bg-cd-surface p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-cd-line pb-3">
            <div>
              <h2
                ref={stepHeadingRef}
                tabIndex={-1}
                className="text-base font-semibold text-cd-text focus:outline-hidden"
              >
                Step 3: Profile Review &amp; Command Deck Compilation
              </h2>
              <p className="mt-1 text-xs text-cd-muted">
                Edit or remove synthesized rules, goals, and schedule windows
                before compiling the assistant master dossier.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setStep(2)}
              className="inline-flex cursor-pointer items-center gap-1 border border-cd-line px-2.5 py-1 font-mono text-3xs text-cd-muted uppercase hover:text-cd-text"
            >
              <ArrowLeft className="size-3" aria-hidden="true" />
              Interview
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* Assistant Display Name */}
            <div className="space-y-2 rounded-sm border border-cd-line bg-cd-bg p-4">
              <label
                htmlFor="onboarding-assistant-name"
                className="block font-mono text-3xs tracking-widest text-cd-muted uppercase"
              >
                Assistant Display Name
              </label>
              <input
                id="onboarding-assistant-name"
                type="text"
                maxLength={ASSISTANT_NAME_MAX_LENGTH}
                aria-describedby={stepAssistantNameHintId}
                value={profileDraft.assistantName ?? DEFAULT_ASSISTANT_NAME}
                onChange={(e) => {
                  const stripped = e.target.value
                    .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
                    .replace(/<[^>]*>/g, "")
                    .replace(/[<>]/g, "")
                    .slice(0, ASSISTANT_NAME_MAX_LENGTH);
                  setProfileDraft((prev) => ({
                    ...prev,
                    assistantName: stripped,
                  }));
                }}
                onBlur={() => {
                  const resolved = resolveAssistantName(
                    profileDraft.assistantName,
                  );
                  setProfileDraft((prev) => ({
                    ...prev,
                    assistantName: resolved,
                  }));
                  setGlobalAssistantName(resolved);
                }}
                className="min-h-10 w-full rounded-sm border border-cd-line-strong bg-cd-surface px-3 py-1.5 text-sm text-cd-text focus:border-cd-text focus:outline-hidden"
              />
              <div className="flex flex-wrap gap-1.5">
                {ASSISTANT_NAME_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      setProfileDraft((prev) => ({
                        ...prev,
                        assistantName: preset,
                      }));
                      setGlobalAssistantName(preset);
                    }}
                    className="cursor-pointer rounded-sm border border-cd-line bg-cd-surface px-2 py-0.5 font-mono text-3xs text-cd-muted hover:border-cd-line-strong hover:text-cd-text"
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <p
                id={stepAssistantNameHintId}
                className="font-mono text-2xs text-cd-faint"
              >
                1–24 chars. Applied across prompts, Command Deck UI, voice, and
                Telegram.
              </p>
            </div>

            {/* Salutation & Voice Style */}
            <div className="space-y-2 rounded-sm border border-cd-line bg-cd-bg p-4">
              <label
                htmlFor="onboarding-preferred-address"
                className="block font-mono text-3xs tracking-widest text-cd-muted uppercase"
              >
                Salutation &amp; Voice Style
              </label>
              <input
                id="onboarding-preferred-address"
                type="text"
                maxLength={40}
                value={profileDraft.preferredAddress}
                onChange={(e) =>
                  setProfileDraft((prev) => ({
                    ...prev,
                    preferredAddress: e.target.value,
                  }))
                }
                className="min-h-10 w-full rounded-sm border border-cd-line-strong bg-cd-surface px-3 py-1.5 text-sm text-cd-text focus:border-cd-text focus:outline-hidden"
              />
              <p className="font-mono text-2xs text-cd-faint">
                Applied across Web Chat, Telegram briefings, and Live Voice
                Calls.
              </p>
            </div>

            {/* Active Resume Status */}
            <div className="space-y-2 rounded-sm border border-cd-line bg-cd-bg p-4 md:col-span-2">
              <p className="font-mono text-3xs tracking-widest text-cd-muted uppercase">
                Active Resume Status
              </p>
              {resumePreview && !resumeSkipped ? (
                <div className="space-y-1">
                  <p className="text-sm font-medium text-cd-text">
                    {resumePreview.fileName}{" "}
                    <span className="font-mono text-xs text-cd-muted">
                      (v{resumePreview.version})
                    </span>
                  </p>
                  <p className="font-mono text-2xs text-cd-muted">
                    {resumePreview.extracted.skills.length} skills extracted ·{" "}
                    {resumePreview.extracted.experience.length} roles ·{" "}
                    {resumePreview.extracted.projects.length} projects
                  </p>
                </div>
              ) : (
                <p className="text-xs text-cd-muted">
                  Skipped for now — upload anytime from `/admin/resume`.
                </p>
              )}
            </div>
          </div>

          {/* PersonaRules Editor */}
          <div className="space-y-3 rounded-sm border border-cd-line bg-cd-bg p-4">
            <p className="font-mono text-3xs tracking-widest text-cd-muted uppercase">
              Generated Persona Rules ({profileDraft.personaRules.length})
            </p>
            <ul className="space-y-2">
              {profileDraft.personaRules.map((rule, idx) => (
                <li key={idx} className="flex items-center gap-2">
                  <input
                    type="text"
                    aria-label={`Persona rule ${idx + 1}`}
                    value={rule}
                    onChange={(e) =>
                      setProfileDraft((prev) => ({
                        ...prev,
                        personaRules: prev.personaRules.map((item, i) =>
                          i === idx ? e.target.value : item,
                        ),
                      }))
                    }
                    className="min-h-9 flex-1 rounded-sm border border-cd-line bg-cd-surface px-3 py-1.5 text-xs text-cd-text focus:border-cd-text focus:outline-hidden"
                  />
                  <button
                    type="button"
                    aria-label={`Remove persona rule ${idx + 1}`}
                    onClick={() =>
                      setProfileDraft((prev) => ({
                        ...prev,
                        personaRules: prev.personaRules.filter(
                          (_, i) => i !== idx,
                        ),
                      }))
                    }
                    className="cursor-pointer rounded-sm border border-cd-line p-2 text-cd-muted hover:border-cd-bad/50 hover:text-cd-bad"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex gap-2">
              <input
                type="text"
                aria-label="Add persona rule"
                value={newRuleText}
                onChange={(e) => setNewRuleText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addCustomRule();
                  }
                }}
                placeholder="Add another behavioral rule..."
                className="min-h-9 flex-1 rounded-sm border border-cd-line bg-cd-surface px-3 py-1.5 text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-text focus:outline-hidden"
              />
              <button
                type="button"
                onClick={addCustomRule}
                className="inline-flex cursor-pointer items-center gap-1 rounded-sm border border-cd-line-strong bg-cd-surface-2 px-3 py-1.5 font-mono text-2xs text-cd-text uppercase hover:border-cd-text"
              >
                <Plus className="size-3" aria-hidden="true" />
                Add Rule
              </button>
            </div>
          </div>

          {/* Initial LifeGoals Editor */}
          <div className="space-y-3 rounded-sm border border-cd-line bg-cd-bg p-4">
            <p className="font-mono text-3xs tracking-widest text-cd-muted uppercase">
              Initial Life Goals ({profileDraft.initialGoals.length})
            </p>
            <ul className="space-y-2">
              {profileDraft.initialGoals.map((goal, idx) => (
                <li key={idx} className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    aria-label={`Goal title ${idx + 1}`}
                    value={goal.title}
                    onChange={(e) => updateGoal(idx, { title: e.target.value })}
                    className="min-h-9 min-w-[200px] flex-1 rounded-sm border border-cd-line bg-cd-surface px-3 py-1.5 text-xs text-cd-text focus:border-cd-text focus:outline-hidden"
                  />
                  <select
                    aria-label={`Goal kind ${idx + 1}`}
                    value={goal.kind}
                    onChange={(e) => updateGoal(idx, { kind: e.target.value })}
                    className="min-h-9 rounded-sm border border-cd-line bg-cd-surface px-2.5 py-1.5 font-mono text-2xs text-cd-text"
                  >
                    <option value="career">career</option>
                    <option value="engineering">engineering</option>
                    <option value="financial">financial</option>
                    <option value="personal">personal</option>
                  </select>
                  <button
                    type="button"
                    aria-label={`Remove goal ${idx + 1}`}
                    onClick={() =>
                      setProfileDraft((prev) => ({
                        ...prev,
                        initialGoals: prev.initialGoals.filter(
                          (_, i) => i !== idx,
                        ),
                      }))
                    }
                    className="cursor-pointer rounded-sm border border-cd-line p-2 text-cd-muted hover:border-cd-bad/50 hover:text-cd-bad"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex gap-2">
              <input
                type="text"
                aria-label="Add 90-day goal"
                value={newGoalTitle}
                onChange={(e) => setNewGoalTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addCustomGoal();
                  }
                }}
                placeholder="Add another 90-day goal..."
                className="min-h-9 flex-1 rounded-sm border border-cd-line bg-cd-surface px-3 py-1.5 text-xs text-cd-text placeholder:text-cd-faint focus:border-cd-text focus:outline-hidden"
              />
              <button
                type="button"
                onClick={addCustomGoal}
                className="inline-flex cursor-pointer items-center gap-1 rounded-sm border border-cd-line-strong bg-cd-surface-2 px-3 py-1.5 font-mono text-2xs text-cd-text uppercase hover:border-cd-text"
              >
                <Plus className="size-3" aria-hidden="true" />
                Add Goal
              </button>
            </div>
          </div>

          {/* Initial ScheduleWindows Editor */}
          <div className="space-y-3 rounded-sm border border-cd-line bg-cd-bg p-4">
            <p className="font-mono text-3xs tracking-widest text-cd-muted uppercase">
              Schedule Windows ({profileDraft.scheduleWindows.length})
            </p>
            <ul className="space-y-2">
              {profileDraft.scheduleWindows.map((win, idx) => (
                <li
                  key={idx}
                  className="flex flex-wrap items-center gap-2 border border-cd-line bg-cd-surface p-2.5"
                >
                  <input
                    type="text"
                    aria-label={`Schedule title ${idx + 1}`}
                    value={win.title}
                    onChange={(e) =>
                      updateSchedule(idx, { title: e.target.value })
                    }
                    className="min-h-8 min-w-[160px] flex-1 rounded-sm border border-cd-line bg-cd-bg px-2.5 py-1 text-xs text-cd-text focus:border-cd-text focus:outline-hidden"
                  />
                  <div className="flex items-center gap-1.5 font-mono text-2xs text-cd-muted">
                    <label htmlFor={`sched-start-${idx}`} className="sr-only">
                      Start hour
                    </label>
                    <input
                      id={`sched-start-${idx}`}
                      type="number"
                      min={0}
                      max={23}
                      value={win.startHour}
                      onChange={(e) =>
                        updateSchedule(idx, {
                          startHour: Math.max(
                            0,
                            Math.min(23, Number(e.target.value) || 0),
                          ),
                        })
                      }
                      className="w-14 rounded-sm border border-cd-line bg-cd-bg px-2 py-1 text-center text-cd-text"
                    />
                    <span>:00 –</span>
                    <label htmlFor={`sched-end-${idx}`} className="sr-only">
                      End hour
                    </label>
                    <input
                      id={`sched-end-${idx}`}
                      type="number"
                      min={0}
                      max={23}
                      value={win.endHour}
                      onChange={(e) =>
                        updateSchedule(idx, {
                          endHour: Math.max(
                            0,
                            Math.min(23, Number(e.target.value) || 0),
                          ),
                        })
                      }
                      className="w-14 rounded-sm border border-cd-line bg-cd-bg px-2 py-1 text-center text-cd-text"
                    />
                    <span>:00</span>
                  </div>
                  <span className="font-mono text-3xs text-cd-faint">
                    {(win.daysOfWeek ?? [1, 2, 3, 4, 5])
                      .map((d) => WEEKDAY_LABELS[d] ?? "")
                      .filter(Boolean)
                      .join(",")}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove schedule window ${idx + 1}`}
                    onClick={() =>
                      setProfileDraft((prev) => ({
                        ...prev,
                        scheduleWindows: prev.scheduleWindows.filter(
                          (_, i) => i !== idx,
                        ),
                      }))
                    }
                    className="cursor-pointer rounded-sm border border-cd-line p-1.5 text-cd-muted hover:border-cd-bad/50 hover:text-cd-bad"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </div>

          {completeError ? (
            <p
              role="alert"
              className="border border-cd-bad/40 bg-cd-bad/10 px-3.5 py-2.5 font-mono text-xs text-cd-bad"
            >
              {completeError}
            </p>
          ) : null}

          <button
            type="button"
            onClick={handleCompleteOnboarding}
            disabled={completing}
            className="inline-flex min-h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-sm border border-cd-btn-bg bg-cd-btn-bg px-4 py-3 font-mono text-xs font-bold tracking-wider text-cd-btn-ink uppercase transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Check className="size-4" aria-hidden="true" />
            {completing
              ? "Compiling Brain & Master Dossier..."
              : "Compile Brain & Launch Command Deck"}
          </button>
        </section>
      )}
    </div>
  );
}
