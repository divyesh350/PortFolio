"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, FileUp, Sparkles, X } from "lucide-react";

interface OnboardingWizardProps {
  firstName: string;
  email: string;
  initialStep?: number;
}

interface OnboardingTurn {
  question: string;
  answer: string;
}

interface ProfileDraft {
  preferredAddress: string;
  personaRules: string[];
  initialGoals: Array<{ title: string; kind: string; horizon: string }>;
  scheduleWindows: Array<{
    title: string;
    startHour: number;
    endHour: number;
    daysOfWeek: number[];
  }>;
}

export function OnboardingWizard({
  firstName,
  email,
  initialStep = 1,
}: OnboardingWizardProps) {
  const router = useRouter();
  const [step, setStep] = useState<number>(
    initialStep >= 1 && initialStep <= 3 ? initialStep : 1,
  );

  // Step 1: Resume state
  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [uploadingResume, setUploadingResume] = useState(false);
  const [resumeSummary, setResumeSummary] = useState<string>("");
  const [resumeError, setResumeError] = useState<string | null>(null);

  // Step 2: Adaptive Interview state
  const [turnIndex, setTurnIndex] = useState(0);
  const [history, setHistory] = useState<OnboardingTurn[]>([]);
  const [currentQuestion, setCurrentQuestion] = useState<string>(
    "What should I call you, and how should I deliver answers? (e.g., ultra-concise bullet points, direct technical feedback, or detailed step-by-step walkthroughs)",
  );
  const [quickReplies, setQuickReplies] = useState<string[]>([
    "Call me Boss, ultra-concise bullets",
    "Use my first name, direct technical feedback",
    "Detailed step-by-step walkthroughs",
  ]);
  const [answerInput, setAnswerInput] = useState("");
  const [interviewLoading, setInterviewLoading] = useState(false);

  // Step 3: Profile Draft
  const [profileDraft, setProfileDraft] = useState<ProfileDraft>({
    preferredAddress: firstName || "Boss",
    personaRules: [],
    initialGoals: [],
    scheduleWindows: [
      {
        title: "Core Deep Work",
        startHour: 9,
        endHour: 18,
        daysOfWeek: [1, 2, 3, 4, 5],
      },
    ],
  });
  const [completing, setCompleting] = useState(false);
  const [completeError, setCompleteError] = useState<string | null>(null);

  async function handleResumeUpload() {
    if (!resumeFile) return;
    setUploadingResume(true);
    setResumeError(null);
    try {
      const formData = new FormData();
      formData.append("file", resumeFile);
      const res = await fetch("/api/admin/resume", {
        method: "POST",
        body: formData,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setResumeError(
          body.error ?? "Resume upload failed. You can skip for now.",
        );
        return;
      }
      const data = (await res.json()) as { summaryText?: string };
      setResumeSummary(data.summaryText ?? `Uploaded ${resumeFile.name}`);
      setStep(2);
    } catch {
      setResumeError("Network error uploading resume.");
    } finally {
      setUploadingResume(false);
    }
  }

  async function submitInterviewAnswer(answerText: string) {
    const trimmed = answerText.trim();
    if (!trimmed || interviewLoading) return;

    const nextHistory = [
      ...history,
      { question: currentQuestion, answer: trimmed },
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
          resumeSummary,
        }),
      });
      const data = (await res.json()) as {
        nextQuestion?: string | null;
        quickReplies?: string[];
        done?: boolean;
        profileDraft?: ProfileDraft;
      };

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
      if (nextTurn >= 5) {
        setStep(3);
      }
    } finally {
      setInterviewLoading(false);
    }
  }

  async function handleCompleteOnboarding() {
    setCompleting(true);
    setCompleteError(null);
    try {
      const res = await fetch("/api/admin/onboarding/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...profileDraft,
          history,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setCompleteError(body.error ?? "Failed to save onboarding profile.");
        return;
      }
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
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
        <div>
          <p className="font-mono text-3xs tracking-[0.2em] text-cd-muted uppercase">
            {String(step).padStart(2, "0")} / 03 —{" "}
            {step === 1
              ? "IDENTITY & RESUME"
              : step === 2
                ? "PERSONALITY CALIBRATION"
                : "BRAIN COMPILATION"}
          </p>
          <h1 className="mt-1 font-display text-2xl font-black tracking-wider text-ink uppercase">
            Welcome, {firstName}
          </h1>
        </div>
        <div className="border border-line bg-surface px-3 py-1.5 font-mono text-xs text-mute">
          {email} • Workspace Connected
        </div>
      </div>

      {step === 1 && (
        <div className="space-y-5 rounded-lg border border-line bg-surface/75 p-6">
          <div>
            <h2 className="text-base font-semibold text-ink">
              Step 1: Multimodal Resume Ingestion
            </h2>
            <p className="mt-1 text-xs text-mute">
              Upload your PDF resume (≤ 8 MB) so JARVIS can extract your skills,
              roles, and project context automatically.
            </p>
          </div>

          <label className="flex cursor-pointer flex-col items-center justify-center rounded-sm border border-dashed border-line bg-bg/50 p-8 text-center transition hover:border-ink/50">
            <FileUp className="mb-2 size-6 text-mute" />
            <span className="font-mono text-xs text-ink">
              {resumeFile ? resumeFile.name : "Select PDF Resume"}
            </span>
            <input
              type="file"
              accept="application/pdf"
              className="hidden"
              onChange={(e) => setResumeFile(e.target.files?.[0] ?? null)}
            />
          </label>

          {resumeError ? (
            <p className="border border-line bg-bg px-3 py-2 font-mono text-xs text-ink">
              {resumeError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleResumeUpload}
              disabled={!resumeFile || uploadingResume}
              className="inline-flex items-center gap-2 border border-ink bg-ink px-4 py-2.5 font-mono text-xs font-semibold tracking-wider text-bg uppercase disabled:opacity-50"
            >
              {uploadingResume ? "Extracting..." : "Save Resume & Continue"}
              <ArrowRight className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setStep(2)}
              className="border border-line px-4 py-2.5 font-mono text-xs tracking-wider text-mute uppercase hover:text-ink"
            >
              Skip Resume for Now
            </button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-5 rounded-lg border border-line bg-surface/75 p-6">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 font-mono text-3xs tracking-widest text-cd-muted uppercase">
              <Sparkles className="size-3.5" />
              Question {Math.min(turnIndex + 1, 5)} of 5
            </span>
          </div>

          <p className="text-base/relaxed font-medium text-ink">
            {currentQuestion}
          </p>

          {quickReplies.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {quickReplies.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  disabled={interviewLoading}
                  onClick={() => submitInterviewAnswer(chip)}
                  className="border border-line bg-bg/70 px-3 py-1.5 font-mono text-xs text-ink transition hover:border-ink"
                >
                  {chip}
                </button>
              ))}
            </div>
          ) : null}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitInterviewAnswer(answerInput);
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              value={answerInput}
              onChange={(e) => setAnswerInput(e.target.value)}
              placeholder="Type your answer..."
              className="flex-1 border border-line bg-bg px-3 py-2 text-sm text-ink placeholder:text-mute focus:border-ink focus:outline-none"
            />
            <button
              type="submit"
              disabled={interviewLoading || !answerInput.trim()}
              className="border border-ink bg-ink px-4 py-2 font-mono text-xs font-semibold tracking-wider text-bg uppercase disabled:opacity-50"
            >
              {interviewLoading ? "..." : "Next"}
            </button>
          </form>
        </div>
      )}

      {step === 3 && (
        <div className="space-y-5 rounded-lg border border-line bg-surface/75 p-6">
          <div>
            <h2 className="text-base font-semibold text-ink">
              Step 3: Review &amp; Compile Brain
            </h2>
            <p className="mt-1 text-xs text-mute">
              Confirm your salutation, persona rules, and initial goals before
              launching the Command Deck.
            </p>
          </div>

          <div className="space-y-3 border border-line bg-bg/60 p-4">
            <div>
              <label className="block font-mono text-3xs tracking-widest text-cd-muted uppercase">
                Preferred Address
              </label>
              <input
                type="text"
                value={profileDraft.preferredAddress}
                onChange={(e) =>
                  setProfileDraft((prev) => ({
                    ...prev,
                    preferredAddress: e.target.value,
                  }))
                }
                className="mt-1 w-full border border-line bg-surface px-3 py-1.5 text-sm text-ink"
              />
            </div>

            <div>
              <p className="font-mono text-3xs tracking-widest text-cd-muted uppercase">
                Persona Rules ({profileDraft.personaRules.length})
              </p>
              <ul className="mt-1.5 space-y-1.5">
                {profileDraft.personaRules.map((rule, idx) => (
                  <li
                    key={`${rule}-${idx}`}
                    className="flex items-center justify-between border border-line bg-surface px-3 py-1.5 text-xs text-ink"
                  >
                    <span>{rule}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setProfileDraft((prev) => ({
                          ...prev,
                          personaRules: prev.personaRules.filter(
                            (_, i) => i !== idx,
                          ),
                        }))
                      }
                      className="text-mute hover:text-ink"
                    >
                      <X className="size-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {completeError ? (
            <p className="border border-line bg-bg px-3 py-2 font-mono text-xs text-ink">
              {completeError}
            </p>
          ) : null}

          <button
            type="button"
            onClick={handleCompleteOnboarding}
            disabled={completing}
            className="inline-flex w-full items-center justify-center gap-2 border border-ink bg-ink px-4 py-3 font-mono text-xs font-bold tracking-wider text-bg uppercase disabled:opacity-50"
          >
            <Check className="size-4" />
            {completing
              ? "Compiling Brain..."
              : "Compile Brain & Launch Command Deck"}
          </button>
        </div>
      )}
    </div>
  );
}
