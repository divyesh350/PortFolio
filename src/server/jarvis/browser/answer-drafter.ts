/**
 * @file answer-drafter.ts
 * @description Drafts job-form answers with a WRITE_SAFE model only.
 *              Unknown employment or legal questions stay blank for a person.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

export const ANSWER_DRAFT_MODEL_OPTIONS = {
  profile: "ops" as const,
  requireWriteSafe: true,
  temperature: 0.1,
};

export interface DraftedAnswers {
  answers: Record<string, string>;
  unknownQuestions: string[];
  writeSafe: true;
}

interface DraftDeps {
  complete?: (prompt: string) => Promise<string>;
}

function asRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (typeof nested === "string" && nested.trim()) out[key] = nested.trim();
  }
  return out;
}

/**
 * Uses supplied resume answers when they already exist.
 * Otherwise asks the injected completion, which must have been created with
 * ANSWER_DRAFT_MODEL_OPTIONS. Missing legal questions are listed, not invented.
 */
export async function draftApplyAnswers(
  input: {
    company?: string;
    role?: string;
    knownAnswers?: unknown;
    questions?: string[];
  },
  deps?: DraftDeps,
): Promise<DraftedAnswers> {
  if (!ANSWER_DRAFT_MODEL_OPTIONS.requireWriteSafe) {
    throw new Error("Form answers require a WRITE_SAFE model.");
  }
  const known = asRecord(input.knownAnswers);
  if (Object.keys(known).length > 0 && !deps?.complete) {
    return { answers: known, unknownQuestions: [], writeSafe: true };
  }
  if (!deps?.complete) {
    return {
      answers: known,
      unknownQuestions: input.questions ?? [],
      writeSafe: true,
    };
  }
  const raw = await deps.complete(
    `Draft short factual answers for ${input.company ?? "the company"} / ${input.role ?? "the role"}. Known facts: ${JSON.stringify(known)}. Questions: ${JSON.stringify(input.questions ?? [])}. Return JSON {"answers":{},"unknownQuestions":[]}. Never invent work authorization, notice period, compensation, or visa answers.`,
  );
  try {
    const parsed = JSON.parse(raw) as {
      answers?: unknown;
      unknownQuestions?: unknown;
    };
    const unknown = Array.isArray(parsed.unknownQuestions)
      ? parsed.unknownQuestions.filter(
          (item): item is string => typeof item === "string",
        )
      : [];
    return {
      answers: { ...known, ...asRecord(parsed.answers) },
      unknownQuestions: unknown,
      writeSafe: true,
    };
  } catch {
    return {
      answers: known,
      unknownQuestions: input.questions ?? [],
      writeSafe: true,
    };
  }
}
