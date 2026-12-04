/**
 * @file human-gate.ts
 * @description Worker copy of the human-gate rules. Keep in step with
 *              src/server/jarvis/browser/human-gate.ts. No CAPTCHA solver exists here.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

export const CAPTCHA_SOLVER_ENABLED = false;

const CAPTCHA_RE =
  /captcha|recaptcha|hcaptcha|turnstile|verify you are human|i'm not a robot|are you a robot/i;
const OTP_RE =
  /\b(otp|one[ -]?time (?:password|code)|verification code|enter the code|sms code)\b/i;
const LOGIN_RE =
  /\b(sign in|log in|login|continue with google|email or phone)\b/i;

export function detectHumanGate(input: {
  url?: string;
  bodyText?: string;
  frameUrls?: string[];
}): "captcha" | "otp" | "login" | null {
  const blob = [
    input.url ?? "",
    input.bodyText ?? "",
    ...(input.frameUrls ?? []),
  ].join("\n");
  if (CAPTCHA_RE.test(blob)) return "captcha";
  if (OTP_RE.test(blob)) return "otp";
  if (LOGIN_RE.test(blob)) return "login";
  return null;
}
