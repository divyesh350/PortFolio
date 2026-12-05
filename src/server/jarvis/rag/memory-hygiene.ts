/**
 * @file memory-hygiene.ts
 * @description Deterministic classification (`fact` | `preference` | `goal` | `state`),
 *              canonical `entityKey` generation for superseding rephrased facts/goals,
 *              and concise `autoTitle` derivation for `KnowledgeEmbedding` rows.
 *
 * @responsibilities
 * - Distinguish durable memories (`fact`, `preference`, `goal`) from ephemeral state snapshots (`state`).
 * - Compute 24-hour expiry timestamps for `state` snapshots.
 * - Derive deterministic `entityKey` slugs (e.g., `goal:wealth-2030`, `goal:monthly-income`).
 * - Generate concise human-readable `autoTitle` strings replacing generic `"Memory Chunk"`.
 *
 * @dependencies
 * - src/lib/slugify: slugify
 *
 * @usedBy
 * - src/server/jarvis/rag/ingest-memory.ts
 * - src/server/jarvis/memory-repository.ts
 * - scripts/backfill-v9-phase0.ts
 *
 * @author Divyesh
 * @created 2026-12-02
 */

import { slugify } from "@/lib/slugify";

export type MemoryKindValue = "fact" | "preference" | "goal" | "state";

export const STATE_MEMORY_TTL_MS = 24 * 60 * 60 * 1000;

const TRANSIENT_STATE_RE =
  /\b(?:\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten|no)\s+(?:open|pending|completed|done|overdue|unlogged|remaining|due|active)\s+(?:tasks?|todos?|habb?its?|reminders?|proposals?|payments?|applications?)\b|\b(?:tasks?|habb?its?|proposals?)\s+(?:remaining|unlogged|pending|due)\s+(?:today|right\s+now|currently)\b|\b(?:0|none)\s+of\s+\d+\s+habb?its?\b|\bcurrently\s+(?:has|have)\s+\d+\s+(?:open|pending)\b/i;

/**
 * Returns `true` when text states ephemeral ledger balances, live task/habit status,
 * or recurring payment flags that have an authoritative typed Postgres table (`JarvisTask`,
 * `HabitLog`, `FinanceEntry`, `LifeGoal`) rather than `KnowledgeEmbedding`.
 */
export function hasTypedStateHome(content: string): boolean {
  const clean = content.trim();
  if (!clean) return false;
  if (TRANSIENT_STATE_RE.test(clean)) return true;

  // Live ledger totals / loan balances / monthly spend / paid flags
  if (
    /\b(?:loan\s+(?:remaining|paid(?:\s+so\s+far)?|balance)|total\s+(?:paid|expenses?|spent)\s+(?:is|are|this\s+month)|paid\s+this\s+month|unpaid\s+this\s+month|logged\s+(?:today|this\s+month)|habit\s+streak\s+is\s+\d+|streak\s+of\s+\d+\s+days?)\b/i.test(
      clean,
    )
  ) {
    return true;
  }

  // Exact current task/schedule status snapshots
  if (
    /\b(?:today'?s?\s+(?:tasks?|habb?its?)\s+(?:are|is|count)|overdue\s+tasks?|due\s+today|pending\s+proposals?)\b/i.test(
      clean,
    )
  ) {
    return true;
  }

  return false;
}

const PREFERENCE_RE =
  /\b(?:prefer(?:s|red)?|always\s+keep|call\s+me|address\s+(?:me|user)\s+as|salutation|under\s+\d+\s+bullets?|response\s+style|tone\s+preference|likes?\s+(?:concise|brief|short)|dislikes?|timezone\s+is)\b/i;

const GOAL_RE =
  /\b(?:goal|vision|target|milestone|aim(?:ing|s)?\s+to|by\s+20\d{2}|billionaire|wealth\s+by|monthly\s+income\s+(?:target|goal)|loan\s+(?:principal|payoff\s+target)|package\s+target|target\s+package|lpa)\b/i;

const WELL_KNOWN_GOAL_ENTITIES: Array<{ re: RegExp; key: string }> = [
  {
    re: /\b(?:wealth|billionaire|net\s*worth)\b.*\b2030\b|\bbillionaire\b/i,
    key: "goal:wealth-2030",
  },
  {
    re: /\bmonthly\s+income\b|\bincome\s+(?:target|goal)\b/i,
    key: "goal:monthly-income",
  },
  {
    re: /\bloan\s+principal\b|\bloan\s+(?:payoff|target)\b/i,
    key: "goal:loan-principal",
  },
  {
    re: /\bmonthly\s+loan\s+(?:payment|emi|target)\b/i,
    key: "goal:monthly-loan-payment",
  },
  {
    re: /\b(?:package|salary|ctc|compensation)\s+(?:target|goal)|target\s+(?:package|salary|ctc)\b/i,
    key: "goal:compensation-target",
  },
  { re: /\brelocation\b/i, key: "goal:relocation" },
];

const WELL_KNOWN_FACT_ENTITIES: Array<{ re: RegExp; key: string }> = [
  { re: /\bproinfra\b/i, key: "fact:venture-proinfra" },
  { re: /\bmezudion\b/i, key: "fact:venture-mezudion" },
  { re: /\bfresh\s*pallet\b/i, key: "fact:venture-fresh-pallet" },
  {
    re: /\b(?:pg|rent|hostel|flat|apartment)\b.*\b(?:bengaluru|indiranagar|koramangala|hsr|whitefield|btm)\b/i,
    key: "fact:housing-location",
  },
];

export interface ClassifiedMemoryMetadata {
  kind: MemoryKindValue;
  expiresAt: Date | null;
  entityKey: string | null;
  autoTitle: string;
}

/**
 * Computes a deterministic `entityKey` for goals or canonical durable facts so rephrased
 * statements replace their predecessor cleanly.
 */
export function deriveMemoryEntityKey(
  content: string,
  kind: MemoryKindValue,
  explicitEntityKey?: string | null,
): string | null {
  if (explicitEntityKey?.trim()) {
    return explicitEntityKey.trim().toLowerCase().slice(0, 80);
  }
  if (kind === "state") return null;

  for (const rule of WELL_KNOWN_GOAL_ENTITIES) {
    if (rule.re.test(content)) return rule.key;
  }

  for (const rule of WELL_KNOWN_FACT_ENTITIES) {
    if (rule.re.test(content)) return rule.key;
  }

  if (kind === "goal") {
    const cleaned = content
      .replace(
        /^(?:user'?s?|divyesh'?s?|long[- ]term|short[- ]term|mid[- ]term|vision|goal)\s*[:-]?\s*/i,
        "",
      )
      .replace(
        /\b(?:of|is|at|by)\s+[₹$]?\d[\d,.]*(?:\s*(?:per\s+month|lpa|inr|crore|lakhs?))?/gi,
        "",
      )
      .trim();
    const s = slugify(cleaned.split(/\s+/).slice(0, 5).join(" "));
    return s ? `goal:${s.slice(0, 48)}` : null;
  }

  return null;
}

/**
 * Generates a concise 2–7 word title replacing generic `"Memory Chunk"` placeholders.
 */
export function generateMemoryAutoTitle(
  content: string,
  kind: MemoryKindValue,
  category: string,
): string {
  const clean = content
    .replace(/\s+/g, " ")
    .replace(
      /^(?:user\s+(?:is|has|runs|prefers|wants|aims)|divyesh\s+(?:is|has|runs|prefers|wants|aims))\s+/i,
      "",
    )
    .trim();

  if (!clean) {
    return `${category.charAt(0).toUpperCase()}${category.slice(1)} ${kind}`;
  }

  if (kind === "state") {
    const words = clean.split(" ").slice(0, 6).join(" ");
    return words.length > 48 ? `${words.slice(0, 45).trimEnd()}...` : words;
  }

  const firstClause = clean.split(/[.;\n]|(?:\s+—\s+)/)[0]?.trim() ?? clean;
  const words = firstClause.split(/\s+/).slice(0, 7).join(" ");
  const capped =
    words.length > 52 ? `${words.slice(0, 49).trimEnd()}...` : words;
  return capped.charAt(0).toUpperCase() + capped.slice(1);
}

/**
 * Classifies a memory statement into `(kind, expiresAt, entityKey, autoTitle)`.
 */
export function classifyMemoryItem(
  content: string,
  category: string,
  options?: {
    hintKind?: MemoryKindValue;
    explicitEntityKey?: string | null;
    explicitTitle?: string | null;
    now?: Date;
  },
): ClassifiedMemoryMetadata {
  const now = options?.now ?? new Date();
  const clean = content.trim();

  let kind: MemoryKindValue = options?.hintKind ?? "fact";
  if (TRANSIENT_STATE_RE.test(clean)) {
    kind = "state";
  } else if (!options?.hintKind) {
    if (PREFERENCE_RE.test(clean)) {
      kind = "preference";
    } else if (GOAL_RE.test(clean)) {
      kind = "goal";
    } else {
      kind = "fact";
    }
  }

  const expiresAt =
    kind === "state" ? new Date(now.getTime() + STATE_MEMORY_TTL_MS) : null;
  const entityKey = deriveMemoryEntityKey(
    clean,
    kind,
    options?.explicitEntityKey,
  );
  const explicit = options?.explicitTitle?.trim();
  const autoTitle =
    explicit && explicit.toLowerCase() !== "memory chunk"
      ? explicit.slice(0, 80)
      : generateMemoryAutoTitle(clean, kind, category);

  return {
    kind,
    expiresAt,
    entityKey,
    autoTitle,
  };
}
