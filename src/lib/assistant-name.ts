/**
 * @file assistant-name.ts
 * @description Shared sanitization, validation, resolution, and prompt-interpolation helpers
 *              for the customizable AI assistant display name (`JarvisSettings.assistantName`,
 *              default: "JARVIS"). Safe for both client and server modules.
 *
 * @responsibilities
 * - Strip control characters and HTML tags/angle brackets from user-entered assistant names.
 * - Enforce the 1–24 character display name contract for onboarding and preferences.
 * - Resolve `assistantName` safely from HotJarvisTurnContext, JarvisSettings, or plain values.
 * - Interpolate `{{ASSISTANT_NAME}}` placeholders and format the canonical identity directive.
 *
 * @dependencies
 * - None (pure client/server utility)
 *
 * @usedBy
 * - src/context/assistant-name-context.tsx
 * - src/server/jarvis/voice-settings-repository.ts
 * - src/server/jarvis/default-persona.ts
 * - src/components/admin/OnboardingWizard.tsx
 * - src/components/admin/settings/preferences-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-12-08
 */

export const DEFAULT_ASSISTANT_NAME = "JARVIS";
export const ASSISTANT_NAME_PLACEHOLDER = "{{ASSISTANT_NAME}}";
export const ASSISTANT_NAME_MIN_LENGTH = 1;
export const ASSISTANT_NAME_MAX_LENGTH = 24;
export const ASSISTANT_NAME_PRESETS = [
  "JARVIS",
  "FRIDAY",
  "ATLAS",
  "NOVA",
] as const;

export const ADMIN_ASSISTANT_NAME_UPDATED_EVENT =
  "jarvis:assistant-name-updated";

export interface AssistantNameSource {
  assistantName?: string | null;
  settings?: { assistantName?: string | null } | null;
}

/**
 * Strips ASCII/Unicode control characters, HTML tags, and stray angle brackets
 * without trimming spaces (safe for controlled input onChange handlers).
 */
export function stripAssistantNameControlAndHtml(raw: string): string {
  return raw
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
    .replace(/<[^>]*>/g, "")
    .replace(/[<>]/g, "");
}

/**
 * Strips ASCII/Unicode control characters, HTML tags, and stray angle brackets,
 * normalizing whitespace without truncating so validation can report length errors.
 */
export function stripAssistantNameUnsafeChars(raw: string): string {
  return stripAssistantNameControlAndHtml(raw).replace(/\s+/g, " ").trim();
}

/**
 * Sanitizes an arbitrary assistant display name input to <= 24 clean characters,
 * returning "" if nothing valid remains after stripping control characters and HTML.
 */
export function sanitizeAssistantName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = stripAssistantNameUnsafeChars(raw);
  if (!cleaned) return "";
  return cleaned.slice(0, ASSISTANT_NAME_MAX_LENGTH).trim();
}

/**
 * Validates an explicit assistant display name submission (1–24 chars after
 * stripping control characters and HTML).
 */
export function validateAssistantNameInput(
  raw: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return {
      ok: false,
      error: "Assistant name must be 1 to 24 characters.",
    };
  }
  const cleaned = stripAssistantNameUnsafeChars(raw);
  if (cleaned.length < ASSISTANT_NAME_MIN_LENGTH) {
    return {
      ok: false,
      error: "Assistant name must be 1 to 24 characters.",
    };
  }
  if (cleaned.length > ASSISTANT_NAME_MAX_LENGTH) {
    return {
      ok: false,
      error: `Assistant name must be ${ASSISTANT_NAME_MAX_LENGTH} characters or fewer.`,
    };
  }
  return { ok: true, value: cleaned };
}

/**
 * Resolves the active assistant display name from HotJarvisTurnContext, JarvisSettings,
 * or a raw string, defaulting to "JARVIS" when unset or blank.
 */
export function resolveAssistantName(
  source?: AssistantNameSource | string | null,
): string {
  const candidate =
    typeof source === "string"
      ? source
      : (source?.settings?.assistantName ?? source?.assistantName ?? null);
  const clean = sanitizeAssistantName(candidate);
  return clean || DEFAULT_ASSISTANT_NAME;
}

/**
 * Replaces all `{{ASSISTANT_NAME}}` template tokens with the resolved display name.
 */
export function interpolateAssistantName(
  text: string,
  assistantName?: AssistantNameSource | string | null,
): string {
  if (!text) return "";
  const resolved = resolveAssistantName(assistantName);
  return text.replace(/\{\{ASSISTANT_NAME\}\}/g, resolved);
}

/**
 * Formats the canonical identity directive required ahead of specialist and persona prompts.
 */
export function formatAssistantIdentityDirective(
  assistantName?: AssistantNameSource | string | null,
): string {
  const resolved = resolveAssistantName(assistantName);
  return `Your display name is ${resolved}. Always refer to yourself as ${resolved} when asked your name.`;
}

/**
 * Wraps the canonical assistant identity directive in a titled prompt block.
 */
export function formatAssistantIdentityPromptBlock(
  assistantName?: AssistantNameSource | string | null,
): string {
  return `[ASSISTANT IDENTITY]\n${formatAssistantIdentityDirective(assistantName)}`;
}
