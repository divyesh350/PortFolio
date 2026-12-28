import { JarvisStatusBanner } from "@/components/jarvis/jarvis-hud-nav";
import { Button } from "@/components/ui/button";
import { Save, UserCheck } from "lucide-react";
import type { useCandidateProfile } from "./use-candidate-profile";
export default function ProfilePanel({
  handleSaveProfile,
  savedProfile,
  profileLoadError,
  setProfileAttempt,
  resumeBusy,
  profileSaving,
  analyzeResume,
  resumeError,
  resumeReview,
  profile,
  setProfile,
  setDirty,
  setProfileMessage,
  gaps,
  required,
  setShowDetails,
  showDetails,
  dirty,
  profileMessage,
  testWindow = false,
}: ReturnType<typeof useCandidateProfile> & { testWindow?: boolean }) {
  return (
    <>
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
        {savedProfile && !testWindow && (
          <section className="mb-5 space-y-3 border-b border-cd-line pb-5">
            <h2 className="text-base font-semibold">
              Find roles from your résumé
            </h2>
            <p className="text-sm text-cd-muted">
              Choose a searchable PDF up to 8 MB and 12 pages. Your configured
              AI providers receive extracted text for review. The PDF stays off
              your public portfolio. Only reviewed profile fields are saved when
              you select Save.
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
                if (
                  file &&
                  window.confirm(
                    "Send extracted résumé text to a configured free AI provider for review? Contact details are filtered, but the text can still contain personal information.",
                  )
                )
                  void analyzeResume(file);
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
                        profile.targetRoles.split(",")[0]?.trim() === role.title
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
                  Filled empty fields only. Review your details before saving.
                </p>
                {gaps.map((key) => (
                  <p key={key} className="text-sm">
                    {required[key]}
                  </p>
                ))}
                {!gaps.length && (
                  <p className="text-sm">All essential details are present.</p>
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
              ["preferredLocations", "Preferred Locations (comma separated)"],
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
          Use whole years and annual minimum salary in the selected currency.{" "}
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
        <div className={profileLoadError ? "hidden" : "mt-4 flex justify-end"}>
          <Button
            type="submit"
            variant="primary"
            disabled={profileSaving || resumeBusy || !savedProfile}
          >
            <Save className="size-3.5" aria-hidden="true" />
            <span>{profileSaving ? "Saving…" : "Save Candidate Profile"}</span>
          </Button>
        </div>
      </form>
    </>
  );
}
