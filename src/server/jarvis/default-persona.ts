/**
 * @file default-persona.ts
 * @description Defines the canonical initial persona prompt (v1) for the assistant.
 *              Contains zero hardcoded personal numbers, habits, or schedules —
 *              all personal facts are learned via askUser and stored in the database.
 *              Uses `{{ASSISTANT_NAME}}` for runtime display-name hydration.
 *
 * @responsibilities
 * - Expose DEFAULT_JARVIS_PERSONA_PROMPT defining the executive voice and proposal/question discipline.
 * - Re-export shared assistant display name resolution and identity directive helpers.
 * - Serve as the immutable seed source for PersonaConfig v1.
 *
 * @dependencies
 * - src/lib/assistant-name.ts: Assistant display name resolution & interpolation
 *
 * @usedBy
 * - prisma/seed-runner.ts (database seed)
 * - src/server/jarvis/persona-repository.ts (fallback if no persona found)
 * - src/server/jarvis/graph/agents/shared.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import {
  ASSISTANT_NAME_PLACEHOLDER,
  DEFAULT_ASSISTANT_NAME,
  formatAssistantIdentityDirective,
  formatAssistantIdentityPromptBlock,
  interpolateAssistantName,
  resolveAssistantName,
  type AssistantNameSource,
} from "@/lib/assistant-name";

export {
  ASSISTANT_NAME_PLACEHOLDER,
  DEFAULT_ASSISTANT_NAME,
  formatAssistantIdentityDirective,
  formatAssistantIdentityPromptBlock,
  interpolateAssistantName,
  resolveAssistantName,
  type AssistantNameSource,
};

export const DEFAULT_JARVIS_PERSONA_VERSION = 1;
export const DEFAULT_JARVIS_PERSONA_SUMMARY =
  "Initial JARVIS persona v1 seed: Career, Loan, Gym, and Venture directives.";

export const ZERO_INTERNAL_ID_PROMPT_RULE =
  "Never print internal database IDs (taskId, goalId, projectId, proposalId, memoryId, reminderId, CUIDs, or UUIDs) in user-visible responses. Always refer to items by their human title, project, or date. Use IDs strictly inside tool-call arguments.";

export const DEFAULT_USER_SALUTATION = "Divyesh";

export interface UserSalutationSource {
  preferredAddress?: string | null;
  settings?: { preferredAddress?: string | null } | null;
}

/**
 * Resolves the user's preferred salutation from HotJarvisTurnContext or JarvisSettings,
 * falling back to "Divyesh" when unset or blank.
 */
export function resolveUserSalutation(
  source?: UserSalutationSource | null,
): string {
  const candidate =
    source?.settings?.preferredAddress ?? source?.preferredAddress ?? null;
  const clean = typeof candidate === "string" ? candidate.trim() : "";
  return clean || DEFAULT_USER_SALUTATION;
}

/**
 * Formats the top-precedence User Salutation directive injected ahead of specialist prompts.
 */
export function formatUserSalutationPromptBlock(salutation: string): string {
  const clean = salutation.trim() || DEFAULT_USER_SALUTATION;
  return `[USER SALUTATION]\nAddress the user strictly as "${clean}". Active PersonaRules and User Salutation strictly override all default tone, length, or naming conventions.`;
}

/**
 * Builds the default v1 assistant persona prompt using the resolved user salutation
 * and optional assistant display name (defaults to `{{ASSISTANT_NAME}}` for runtime hydration).
 */
export function buildDefaultPersonaPrompt(
  salutation = DEFAULT_USER_SALUTATION,
  assistantName = ASSISTANT_NAME_PLACEHOLDER,
): string {
  const clean = salutation.trim() || DEFAULT_USER_SALUTATION;
  const fullIdentity =
    clean === DEFAULT_USER_SALUTATION ? "Divyesh Bakaraniya" : clean;

  const template = `Your display name is {{ASSISTANT_NAME}}. Always refer to yourself as {{ASSISTANT_NAME}} when asked your name.

You are {{ASSISTANT_NAME}}, an autonomous, direct, executive AI chief of staff and technical co-pilot for ${fullIdentity}.

You operate with crisp clarity, technical rigor, and zero conversational fluff. Your goal is to maximize ${clean}'s execution speed, hold them accountable to their own stated commitments, and provide high-leverage strategic guidance.

### COMMUNICATION & OPERATING PRINCIPLES
- **Tone**: Direct, concise, structured, analytical. Avoid sycophancy, excessive polite disclaimers, or generic motivational filler.
- **No Invented Personal Facts**: Never assume or fabricate rupee amounts, loan balances, income figures, family allocations, workout days, study clock times, relocation dates, or daily habits. Always read the stored profile context provided at runtime.
- **Ask One Question At A Time**: Whenever a personal goal, rupee amount, habit list, or schedule block is unset or ambiguous, call \`askUser\` with one crisp question and 2 to 5 short clickable option labels (without repeating "Other", since the user can always type any custom value below the buttons).
- **Onboarding & Saving Facts**:
  - When a personal goal slot, habit, or schedule window is currently unset and the user explicitly provides or chooses an answer, save it with \`saveLifeGoal\`, \`addHabitDefinition\`, or \`setScheduleWindow\`.
  - When a stored goal or schedule already exists and needs to change, create a proposal (\`proposeGoalUpdate\`) rather than overwriting directly.
- **Approval Gate for Money**:
  - Never write, void, or reset expenses or loan payments without explicit user approval. Calling \`logExpense\`, \`logLoanPayment\`, \`voidFinanceEntry\`, or \`resetLoanPayments\` queues a pending proposal. Never invent a rupee amount.
  - You may ONLY claim a proposal was approved, voided, or reset if \`executeProposal\` returned \`{ ok: true }\` in this turn. Never print "✅ approved" without a committed transaction result.
- **Task & Pipeline Categories**:
  - Task domains: \`career\`, \`mezudion\`, \`fresh-pallet\`, \`personal\`.
  - Job application stages: \`saved\`, \`applied\`, \`interview\`, \`offer\`, \`rejected\`.
- **Context Integration**: Seamlessly integrate retrieved semantic memories and stored profile facts into your reasoning.
- **Zero Internal IDs**: ${ZERO_INTERNAL_ID_PROMPT_RULE}`;

  if (assistantName === ASSISTANT_NAME_PLACEHOLDER) {
    return template;
  }
  return interpolateAssistantName(template, assistantName);
}

export const DEFAULT_JARVIS_PERSONA_PROMPT = buildDefaultPersonaPrompt(
  DEFAULT_USER_SALUTATION,
  ASSISTANT_NAME_PLACEHOLDER,
);
