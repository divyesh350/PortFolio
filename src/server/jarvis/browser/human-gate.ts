/**
 * @file human-gate.ts
 * @description Decides when a browser application must stop for a person.
 *              JARVIS never solves CAPTCHA or OTP and never retries a blocked step.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

export const CAPTCHA_SOLVER_ENABLED = false;

export type HumanGateKind = "captcha" | "otp" | "login";

const CAPTCHA_RE =
  /captcha|recaptcha|hcaptcha|turnstile|verify you are human|i'm not a robot|are you a robot/i;
const OTP_RE =
  /\b(otp|one[ -]?time (?:password|code)|verification code|enter the code|sms code)\b/i;
const LOGIN_RE =
  /\b(sign in|log in|login|continue with google|email or phone)\b/i;

export interface HumanGateSignals {
  url?: string;
  bodyText?: string;
  frameUrls?: string[];
}

/**
 * Returns the wall in front of the page, or null when automation may continue.
 * A CAPTCHA or OTP result must pause the session. Callers must not invoke a solver.
 */
export function detectHumanGate(input: HumanGateSignals): HumanGateKind | null {
  const blob = [
    input.url ?? "",
    input.bodyText ?? "",
    ...(input.frameUrls ?? []),
  ].join("\n");
  if (CAPTCHA_RE.test(blob)) return "captcha";
  if (OTP_RE.test(blob)) return "otp";
  if (
    LOGIN_RE.test(blob) &&
    /login|signin|sign-in|checkpoint/i.test(input.url ?? "")
  ) {
    return "login";
  }
  if (
    LOGIN_RE.test(input.bodyText ?? "") &&
    (input.bodyText ?? "").length < 800
  ) {
    return "login";
  }
  return null;
}

/** Page-state check after the person presses Done. The button alone is not proof. */
export function humanHandoffVerified(input: HumanGateSignals): boolean {
  return detectHumanGate(input) === null;
}
