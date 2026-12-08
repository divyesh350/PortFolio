/**
 * @file apply-profile-card.tsx
 * @description Monochrome Career & Apply Readiness Profile card for `/admin/preferences`.
 *              Includes a 0-100% completeness meter, "Complete with JARVIS" interactive Q&A
 *              onboarding for missing CTC/Notice/Location/Custom answers, Resume auto-hydration,
 *              and full editable form persisted in FastAPI `CandidateApplyProfile`.
 *
 * @author Divyesh
 * @created 2026-12-07
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import { Briefcase, CheckCircle2, RefreshCw, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useAssistantName } from "@/context/assistant-name-context";

interface MissingQuestion {
  field: string;
  question: string;
  kind: string;
  options: string[];
}

export interface CandidateApplyProfileData {
  id: string;
  fullName: string | null;
  email: string | null;
  totalExperienceYears: number | null;
  currentRole: string | null;
  currentCompany: string | null;
  primarySkills: string[];
  highestEducation: string | null;
  topProjectsSummary: string | null;
  currentCtcInr: number | null;
  expectedCtcMinInr: number | null;
  expectedCtcTargetInr: number | null;
  noticePeriodDays: number | null;
  currentCity: string | null;
  preferredLocations: string[];
  willingToRelocate: boolean | null;
  workMode: string | null;
  workAuth: string | null;
  phone: string | null;
  linksJson: Record<string, string>;
  narrativeBankJson: Record<string, string>;
  customQaOverridesJson: Record<string, string>;
  completenessScore: number;
  missingQuestions: MissingQuestion[];
}

export function ApplyProfileCard() {
  const { assistantName } = useAssistantName();
  const [profile, setProfile] = useState<CandidateApplyProfileData | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [hydrating, setHydrating] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [qaDrafts, setQaDrafts] = useState<Record<string, string>>({});
  const [customQuestion, setCustomQuestion] = useState("");
  const [customAnswer, setCustomAnswer] = useState("");

  // Editable form mirrors
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [currentRole, setCurrentRole] = useState("");
  const [currentCompany, setCurrentCompany] = useState("");
  const [expYears, setExpYears] = useState("");
  const [currentCtc, setCurrentCtc] = useState("");
  const [expectedCtcTarget, setExpectedCtcTarget] = useState("");
  const [noticeDays, setNoticeDays] = useState("");
  const [currentCity, setCurrentCity] = useState("");
  const [preferredLocs, setPreferredLocs] = useState("");
  const [workMode, setWorkMode] = useState("remote");
  const [workAuth, setWorkAuth] = useState("");
  const [linkedinUrl, setLinkedinUrl] = useState("");
  const [githubUrl, setGithubUrl] = useState("");
  const [portfolioUrl, setPortfolioUrl] = useState("");
  const [reasonForSwitch, setReasonForSwitch] = useState("");
  const [threeLinePitch, setThreeLinePitch] = useState("");

  const syncFormState = useCallback((p: CandidateApplyProfileData) => {
    setProfile(p);
    setFullName(p.fullName ?? "");
    setEmail(p.email ?? "");
    setPhone(p.phone ?? "");
    setCurrentRole(p.currentRole ?? "");
    setCurrentCompany(p.currentCompany ?? "");
    setExpYears(
      p.totalExperienceYears !== null ? String(p.totalExperienceYears) : "",
    );
    setCurrentCtc(p.currentCtcInr !== null ? String(p.currentCtcInr) : "");
    setExpectedCtcTarget(
      p.expectedCtcTargetInr !== null ? String(p.expectedCtcTargetInr) : "",
    );
    setNoticeDays(
      p.noticePeriodDays !== null ? String(p.noticePeriodDays) : "",
    );
    setCurrentCity(p.currentCity ?? "");
    setPreferredLocs((p.preferredLocations ?? []).join(", "));
    setWorkMode(p.workMode ?? "remote");
    setWorkAuth(p.workAuth ?? "");
    setLinkedinUrl(p.linksJson?.linkedin ?? "");
    setGithubUrl(p.linksJson?.github ?? "");
    setPortfolioUrl(p.linksJson?.portfolio ?? "https://divyesh.mezudion.com");
    setReasonForSwitch(p.narrativeBankJson?.reason_for_switch ?? "");
    setThreeLinePitch(p.narrativeBankJson?.three_line_pitch ?? "");
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/admin/preferences/apply-profile", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok || controller.signal.aborted) return;
        const json = (await res.json()) as {
          profile?: CandidateApplyProfileData | null;
        };
        if (json.profile && !controller.signal.aborted) {
          syncFormState(json.profile);
        }
      })
      .catch(() => {
        /* gracefully ignore offline dev without FastAPI */
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [syncFormState]);

  async function handleHydrateFromResume() {
    setHydrating(true);
    setBanner(null);
    try {
      const res = await fetch("/api/admin/preferences/apply-profile/hydrate", {
        method: "POST",
      });
      const json = (await res.json().catch(() => ({}))) as {
        profile?: CandidateApplyProfileData;
        hydratedFromResume?: boolean;
        error?: string;
      };
      if (!res.ok) {
        setBanner(json.error || "Failed to hydrate from active resume.");
        return;
      }
      if (json.profile) {
        syncFormState(json.profile);
      }
      setBanner(
        json.hydratedFromResume
          ? "Auto-hydrated from active Resume PDF (CTC & Notice values preserved)."
          : "No active parsed resume found; profile synced.",
      );
    } finally {
      setHydrating(false);
    }
  }

  async function handleSaveInterviewAnswer(field: string, value: string) {
    if (!value.trim()) return;
    setSaving(true);
    setBanner(null);
    try {
      const res = await fetch(
        "/api/admin/preferences/apply-profile/interview",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ answers: { [field]: value.trim() } }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        profile?: CandidateApplyProfileData;
        error?: string;
      };
      if (!res.ok) {
        setBanner(json.error || "Failed saving answer.");
        return;
      }
      if (json.profile) {
        syncFormState(json.profile);
        setQaDrafts((prev) => ({ ...prev, [field]: "" }));
        setBanner("Saved answer to Candidate Apply Profile.");
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveCustomQa() {
    if (!customQuestion.trim() || !customAnswer.trim()) return;
    await handleSaveInterviewAnswer(
      `custom:${customQuestion.trim()}`,
      customAnswer.trim(),
    );
    setCustomQuestion("");
    setCustomAnswer("");
  }

  async function handleSaveProfileForm(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setBanner(null);
    try {
      const payload = {
        fullName: fullName.trim() || null,
        email: email.trim() || null,
        phone: phone.trim() || null,
        currentRole: currentRole.trim() || null,
        currentCompany: currentCompany.trim() || null,
        totalExperienceYears: expYears.trim() ? Number(expYears) : null,
        currentCtcInr: currentCtc.trim() ? Number(currentCtc) : null,
        expectedCtcTargetInr: expectedCtcTarget.trim()
          ? Number(expectedCtcTarget)
          : null,
        noticePeriodDays: noticeDays.trim() ? Number(noticeDays) : null,
        currentCity: currentCity.trim() || null,
        preferredLocations: preferredLocs
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        workMode: workMode.trim() || "remote",
        workAuth: workAuth.trim() || null,
        linksJson: {
          linkedin: linkedinUrl.trim(),
          github: githubUrl.trim(),
          portfolio: portfolioUrl.trim() || "https://divyesh.mezudion.com",
        },
        narrativeBankJson: {
          reason_for_switch: reasonForSwitch.trim(),
          three_line_pitch: threeLinePitch.trim(),
        },
      };
      const res = await fetch("/api/admin/preferences/apply-profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => ({}))) as {
        profile?: CandidateApplyProfileData;
        error?: string;
      };
      if (!res.ok) {
        setBanner(json.error || "Failed to save Candidate Apply Profile.");
        return;
      }
      if (json.profile) {
        syncFormState(json.profile);
      }
      setBanner("Candidate Apply Profile saved cleanly.");
    } finally {
      setSaving(false);
    }
  }

  const score = profile?.completenessScore ?? 0;
  const missingQuestions = profile?.missingQuestions ?? [];

  return (
    <section
      id="apply-profile"
      aria-labelledby="apply-profile-heading"
      className="space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
        <div>
          <h2
            id="apply-profile-heading"
            className="flex items-center gap-2 font-display text-lg font-bold tracking-wider text-ink uppercase"
          >
            <Briefcase className="size-4 text-ink" aria-hidden="true" />
            Career &amp; Apply Readiness Profile
          </h2>
          <p className="font-mono text-xs text-mute">
            Single source of truth used by Job Scout and Local Indian-IP Browser
            automation for screening answers.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Badge className="border-line-strong bg-surface font-mono text-xs text-ink tabular-nums">
            Readiness: {score}%
          </Badge>
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={hydrating || loading}
            onClick={() => void handleHydrateFromResume()}
            className="border-line bg-surface font-mono text-xs text-ink"
          >
            <RefreshCw
              className={`size-3.5 ${hydrating ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Hydrate from Resume
          </Button>
        </div>
      </div>

      <Card className="space-y-5 border-line p-5">
        {/* Readiness Meter */}
        <div className="space-y-1.5 rounded-lg border border-line bg-bg/60 p-3.5">
          <div className="flex items-center justify-between font-mono text-xs">
            <span className="text-ink-soft">Application Readiness Meter</span>
            <span className="font-bold text-ink tabular-nums">{score}%</span>
          </div>
          <progress
            className="jarvis-progress h-2 w-full"
            value={score}
            max={100}
          />
        </div>

        {banner && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-lg border border-line-strong bg-surface/80 px-3.5 py-2 font-mono text-xs text-ink"
          >
            {banner}
          </div>
        )}

        {/* Complete with JARVIS Q&A Onboarding */}
        <div className="space-y-3 rounded-xl border border-line-strong bg-surface/50 p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 font-mono text-xs font-bold tracking-wider text-ink uppercase">
              <Sparkles className="size-3.5 text-ink" aria-hidden="true" />
              Complete with {assistantName} (Missing Questions)
            </p>
            {missingQuestions.length === 0 ? (
              <span className="inline-flex items-center gap-1 font-mono text-2xs text-ink">
                <CheckCircle2 className="size-3.5" aria-hidden="true" />
                Core screening ready
              </span>
            ) : (
              <span className="font-mono text-2xs text-mute">
                {missingQuestions.length} quick item(s)
              </span>
            )}
          </div>

          {missingQuestions.length > 0 ? (
            <div className="space-y-3">
              {missingQuestions.map((item) => (
                <div
                  key={item.field}
                  className="space-y-2 rounded-lg border border-line bg-bg/50 p-3"
                >
                  <p className="font-mono text-xs text-ink">{item.question}</p>
                  {item.options.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {item.options.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          disabled={saving}
                          onClick={() =>
                            void handleSaveInterviewAnswer(item.field, opt)
                          }
                          className="cursor-pointer rounded-full border border-line bg-surface px-2.5 py-1 font-mono text-2xs text-ink hover:border-line-strong hover:bg-surface/80"
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="flex items-center gap-2">
                    <Input
                      value={qaDrafts[item.field] ?? ""}
                      onChange={(e) =>
                        setQaDrafts((prev) => ({
                          ...prev,
                          [item.field]: e.target.value,
                        }))
                      }
                      placeholder="Or type exact answer..."
                      className="h-9 font-mono text-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      disabled={saving || !(qaDrafts[item.field] ?? "").trim()}
                      onClick={() =>
                        void handleSaveInterviewAnswer(
                          item.field,
                          qaDrafts[item.field] ?? "",
                        )
                      }
                      className="h-9 bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
                    >
                      Save
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <Input
                value={customQuestion}
                onChange={(e) => setCustomQuestion(e.target.value)}
                placeholder="Custom Q (e.g. 5-day WFO?)"
                className="h-9 font-mono text-xs"
              />
              <Input
                value={customAnswer}
                onChange={(e) => setCustomAnswer(e.target.value)}
                placeholder="Saved answer..."
                className="h-9 font-mono text-xs"
              />
              <Button
                type="button"
                size="sm"
                disabled={
                  saving || !customQuestion.trim() || !customAnswer.trim()
                }
                onClick={() => void handleSaveCustomQa()}
                className="h-9 bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
              >
                Add Q&amp;A Rule
              </Button>
            </div>
          )}
        </div>

        {/* Structured Profile Form */}
        <form
          onSubmit={(e) => void handleSaveProfileForm(e)}
          className="space-y-4"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                Full Name
              </label>
              <Input
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Divyesh Bakaraniya"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                Email
              </label>
              <Input
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="email@example.com"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                Phone
              </label>
              <Input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 ..."
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                Current Role
              </label>
              <Input
                value={currentRole}
                onChange={(e) => setCurrentRole(e.target.value)}
                placeholder="Full-Stack & AI Engineer"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                Current Company
              </label>
              <Input
                value={currentCompany}
                onChange={(e) => setCurrentCompany(e.target.value)}
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                Experience (Yrs)
              </label>
              <Input
                type="number"
                step="0.5"
                value={expYears}
                onChange={(e) => setExpYears(e.target.value)}
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                Current CTC (INR)
              </label>
              <Input
                type="number"
                value={currentCtc}
                onChange={(e) => setCurrentCtc(e.target.value)}
                placeholder="1200000"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                Expected CTC Target (INR)
              </label>
              <Input
                type="number"
                value={expectedCtcTarget}
                onChange={(e) => setExpectedCtcTarget(e.target.value)}
                placeholder="1800000"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                Notice Period (Days)
              </label>
              <Input
                type="number"
                value={noticeDays}
                onChange={(e) => setNoticeDays(e.target.value)}
                placeholder="30"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                Current City
              </label>
              <Input
                value={currentCity}
                onChange={(e) => setCurrentCity(e.target.value)}
                placeholder="Bengaluru"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                Preferred Locations
              </label>
              <Input
                value={preferredLocs}
                onChange={(e) => setPreferredLocs(e.target.value)}
                placeholder="Bengaluru, Remote, Pune"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                Work Mode
              </label>
              <Input
                value={workMode}
                onChange={(e) => setWorkMode(e.target.value)}
                placeholder="remote | hybrid | onsite | any"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                Work Auth (India)
              </label>
              <Input
                value={workAuth}
                onChange={(e) => setWorkAuth(e.target.value)}
                placeholder="Authorized without sponsorship"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                LinkedIn URL
              </label>
              <Input
                value={linkedinUrl}
                onChange={(e) => setLinkedinUrl(e.target.value)}
                placeholder="https://linkedin.com/in/..."
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                GitHub / Portfolio
              </label>
              <Input
                value={githubUrl}
                onChange={(e) => setGithubUrl(e.target.value)}
                placeholder="https://github.com/..."
                className="font-mono text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                Reason for Switch (Draft)
              </label>
              <Input
                value={reasonForSwitch}
                onChange={(e) => setReasonForSwitch(e.target.value)}
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="font-mono text-2xs text-mute uppercase">
                3-Line Pitch (Draft)
              </label>
              <Input
                value={threeLinePitch}
                onChange={(e) => setThreeLinePitch(e.target.value)}
                className="font-mono text-xs"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <Button
              type="submit"
              size="sm"
              disabled={saving}
              className="h-10 bg-cd-btn-bg px-4 font-mono text-xs font-bold text-bg hover:bg-white"
            >
              {saving ? "Saving..." : "Save Apply Profile"}
            </Button>
          </div>
        </form>
      </Card>
    </section>
  );
}
