/**
 * @file ats-applicator.ts
 * @description Local Chrome Stagehand 4.5 career-page applicator.
 *              Strictly enforces domain-guard before navigation, launches user's Chrome with
 *              persistent local profile when configured, fills direct ATS forms using active
 *              Resume data & drafted answers, and stops cleanly BEFORE submitting if any
 *              CAPTCHA / SMS / login verification gate appears.
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { localBrowser, Stagehand } from "@browserbasehq/stagehand";
import { z } from "zod";
import { assertAllowedCareerPageUrl } from "./domain-guard.js";
import type { RunnerApprovedJob } from "./runner-client.js";

const gateInspectionSchema = z.object({
  hasCaptchaOrBotCheck: z.boolean(),
  requiresAccountLoginOrSmsOtp: z.boolean(),
  isApplicationFormVisible: z.boolean(),
  reasonIfBlocked: z.string().optional(),
});

const submissionOutcomeSchema = z.object({
  submitted: z.boolean(),
  confirmationText: z.string().optional(),
  blockerReason: z.string().optional(),
});

export interface ApplyJobOptions {
  job: RunnerApprovedJob;
  resumePdfPath: string | null;
  resumeSummaryText: string;
  chromeExecutablePath?: string;
  userDataDir?: string;
  dryRun?: boolean;
}

export interface ApplyJobResult {
  outcome: "applied_auto" | "needs_attention" | "failed";
  notes: string;
  confirmationId?: string;
  proofScreenshotBase64?: string;
}

export async function runStagehandCareerApplication(
  opts: ApplyJobOptions,
): Promise<ApplyJobResult> {
  const { url } = assertAllowedCareerPageUrl(opts.job.sourceUrl);

  const browser = await localBrowser.launch({
    headless: false,
    ...(opts.chromeExecutablePath
      ? { executablePath: opts.chromeExecutablePath }
      : {}),
    ...(opts.userDataDir
      ? { userDataDir: opts.userDataDir, preserveUserDataDir: true }
      : {}),
  });

  const stagehand = await Stagehand.create({
    browser,
    systemPrompt: `You are an accurate job application assistant completing a direct company ATS form for Divyesh Bakaraniya.
NEVER solve or bypass CAPTCHAs, human verification gates, or SMS OTP logins. Stop before final submission if any anti-bot challenge appears.

Candidate Resume Summary:
${opts.resumeSummaryText.slice(0, 3500)}

Drafted Screening Answers:
${JSON.stringify(opts.job.draftAnswersJson ?? {}, null, 2)}`,
  });

  try {
    const existingPages = await stagehand.browser.context.pages();
    const page =
      existingPages[0] ?? (await stagehand.browser.context.newPage());

    await page.goto(url, { waitUntil: "domcontentloaded" });

    // 1. Check for CAPTCHA / SMS OTP / forced signup walls FIRST before mutating form state
    const gateRes = await stagehand.extract(
      "Inspect the current page carefully. Determine if there is an interactive CAPTCHA challenge (reCAPTCHA, hCaptcha, Cloudflare Turnstile), a forced OTP/login gate blocking the application form, or whether the direct job application form / Apply button is visible.",
      gateInspectionSchema,
      { page },
    );

    if (
      gateRes.data.hasCaptchaOrBotCheck ||
      gateRes.data.requiresAccountLoginOrSmsOtp
    ) {
      const screenshotBytes = await page.screenshot({
        type: "jpeg",
        quality: 45,
      });
      return {
        outcome: "needs_attention",
        notes:
          gateRes.data.reasonIfBlocked ||
          "Paused before submit due to CAPTCHA / account verification gate.",
        proofScreenshotBase64: Buffer.from(screenshotBytes).toString("base64"),
      };
    }

    // 2. Open application form if hidden behind an Apply tab/button
    if (!gateRes.data.isApplicationFormVisible) {
      try {
        await stagehand.act(
          "Click the primary 'Apply' or 'Apply for this job' button to reveal the application form.",
          { page },
        );
      } catch {
        // Form may already be interactive
      }
    }

    // 3. Upload active Resume PDF directly via native file input if present
    if (opts.resumePdfPath) {
      try {
        await page
          .locator('input[type="file"]')
          .first()
          .setInputFiles(opts.resumePdfPath);
      } catch {
        // Fallback: ATS may not have standard input[type="file"]
      }
    }

    // 4. Fill standard candidate contact & screening fields
    const draft = opts.job.draftAnswersJson ?? {};
    await stagehand.act(
      `Fill the job application fields accurately for Divyesh Bakaraniya using his resume summary and these drafted answers: Why this company: "${draft.whyThisCompany ?? ""}". Three-line pitch: "${draft.threeLinePitch ?? ""}". Work authorization: "${draft.workAuthorization ?? "Authorized in India"}". Do NOT touch CAPTCHAs.`,
      { page },
    );

    // 5. Re-check gate before submitting
    const postFillGate = await stagehand.extract(
      "Check if any CAPTCHA / anti-bot challenge or login wall appeared after filling fields, before clicking Submit.",
      gateInspectionSchema,
      { page },
    );

    if (
      postFillGate.data.hasCaptchaOrBotCheck ||
      postFillGate.data.requiresAccountLoginOrSmsOtp
    ) {
      const screenshotBytes = await page.screenshot({
        type: "jpeg",
        quality: 45,
      });
      return {
        outcome: "needs_attention",
        notes:
          postFillGate.data.reasonIfBlocked ||
          "Paused right before Submit due to verification gate.",
        proofScreenshotBase64: Buffer.from(screenshotBytes).toString("base64"),
      };
    }

    if (opts.dryRun) {
      const screenshotBytes = await page.screenshot({
        type: "jpeg",
        quality: 45,
      });
      return {
        outcome: "needs_attention",
        notes: "Dry run completed — fields populated, stopped before Submit.",
        proofScreenshotBase64: Buffer.from(screenshotBytes).toString("base64"),
      };
    }

    // 6. Click Submit and capture confirmation + screenshot proof
    await stagehand.act(
      "Submit the completed job application form if all required fields are filled and no verification challenge exists.",
      { page },
    );

    const outcomeRes = await stagehand.extract(
      "Inspect the resulting page state. Did the application submit cleanly with a confirmation screen/ID, or did a missing required field or verification gate block submission?",
      submissionOutcomeSchema,
      { page },
    );

    const screenshotBytes = await page.screenshot({
      type: "jpeg",
      quality: 45,
    });
    const proofBase64 = Buffer.from(screenshotBytes).toString("base64");

    if (outcomeRes.data.submitted) {
      return {
        outcome: "applied_auto",
        notes:
          outcomeRes.data.confirmationText ||
          `Submitted application on ${opts.job.atsPlatform ?? "career page"}.`,
        confirmationId: outcomeRes.data.confirmationText?.slice(0, 120),
        proofScreenshotBase64: proofBase64,
      };
    }

    return {
      outcome: "needs_attention",
      notes:
        outcomeRes.data.blockerReason ||
        "Form stopped before confirmation — review tab in Chrome.",
      proofScreenshotBase64: proofBase64,
    };
  } catch (err) {
    return {
      outcome: "failed",
      notes: err instanceof Error ? err.message : "Stagehand runner error.",
    };
  } finally {
    await stagehand.close().catch(() => {});
  }
}
