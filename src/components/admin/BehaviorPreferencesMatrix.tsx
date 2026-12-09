"use client";

/**
 * @file BehaviorPreferencesMatrix.tsx
 * @description Shared 7-row behavior preference dropdown matrix for Stage 2 of the
 *              5-stage onboarding wizard AND the /admin/preferences page.
 *
 * @responsibilities
 * - Render a clean monochrome matrix of 7 behavior dropdowns (title + subtext + pill select).
 * - Compile selections into a [COMMUNICATION STYLE & FORMAT PREFERENCES] block for system prompts.
 * - Provide a live 3-line preview card that updates on every dropdown change.
 * - Support both controlled (onboardingWizard) and auto-persist (preferences page) modes.
 *
 * @dependencies
 * - React, lucide-react
 * - Tailwind v4 cd-* monochrome tokens only
 *
 * @usedBy
 * - src/components/admin/OnboardingWizard.tsx (Stage 2)
 * - src/app/admin/preferences/page.tsx
 *
 * @author Divyesh
 * @created 2026-12-09
 */

import { useCallback, useId } from "react";
import { ChevronDown } from "lucide-react";

// ---------------------------------------------------------------------------
// Types & option lists
// ---------------------------------------------------------------------------

export interface BehaviorPrefs {
  behaviorStyleTone: string;
  behaviorWarmth: string;
  behaviorEnthusiasm: string;
  behaviorEmoji: string;
  behaviorVisualAnswers: string;
  behaviorHeadersLists: string;
  browserLaunchDefault: string;
}

export const DEFAULT_BEHAVIOR_PREFS: BehaviorPrefs = {
  behaviorStyleTone: "efficient",
  behaviorWarmth: "default",
  behaviorEnthusiasm: "default",
  behaviorEmoji: "default",
  behaviorVisualAnswers: "default",
  behaviorHeadersLists: "default",
  browserLaunchDefault: "ask",
};

interface DropdownOption {
  value: string;
  label: string;
}

interface MatrixRow {
  field: keyof BehaviorPrefs;
  title: string;
  subtext: string;
  options: DropdownOption[];
}

const MATRIX_ROWS: MatrixRow[] = [
  {
    field: "behaviorStyleTone",
    title: "Base style and tone",
    subtext: "Choose the overall tone of replies",
    options: [
      { value: "efficient", label: "Efficient (Default)" },
      { value: "professional", label: "Professional" },
      { value: "candid", label: "Candid & Direct" },
      { value: "strict_coach", label: "Strict Coach" },
      { value: "friendly", label: "Friendly" },
      { value: "technical", label: "Technical / Nerdy" },
    ],
  },
  {
    field: "behaviorWarmth",
    title: "Warmth",
    subtext: "Choose how friendly replies sound",
    options: [
      { value: "default", label: "Default" },
      { value: "more", label: "More" },
      { value: "less", label: "Less" },
    ],
  },
  {
    field: "behaviorEnthusiasm",
    title: "Enthusiasm",
    subtext: "Choose how upbeat replies sound",
    options: [
      { value: "default", label: "Default" },
      { value: "more", label: "More" },
      { value: "less", label: "Less" },
    ],
  },
  {
    field: "behaviorEmoji",
    title: "Emoji",
    subtext: "Choose how often replies use emoji",
    options: [
      { value: "default", label: "Default" },
      { value: "more", label: "More" },
      { value: "none", label: "None" },
    ],
  },
  {
    field: "behaviorVisualAnswers",
    title: "Visual answers",
    subtext:
      "Choose between standard replies and replies with more visual or interactive content",
    options: [
      { value: "default", label: "Default" },
      { value: "more", label: "More (Cards, Tables & ActionChips)" },
      { value: "minimal", label: "Minimal (Plain Text)" },
    ],
  },
  {
    field: "behaviorHeadersLists",
    title: "Headers and lists",
    subtext: "Choose how often replies use headers and lists",
    options: [
      { value: "default", label: "Default" },
      { value: "structured", label: "Structured (Bullet-First)" },
      { value: "prose", label: "Conversational Prose" },
    ],
  },
  {
    field: "browserLaunchDefault",
    title: "Browser launch default",
    subtext: "Choose how your assistant opens websites & apps",
    options: [
      { value: "ask", label: "Ask me every time (Smart)" },
      { value: "docker", label: "Built-in Docker Browser" },
      { value: "external", label: "My Own Browser / App" },
    ],
  },
];

// ---------------------------------------------------------------------------
// Compile behavior prefs → system prompt block
// ---------------------------------------------------------------------------

export function compileBehaviorPrefsBlock(
  prefs: BehaviorPrefs,
  assistantName = "JARVIS",
): string {
  const toneLabel =
    MATRIX_ROWS[0]?.options.find((o) => o.value === prefs.behaviorStyleTone)
      ?.label ?? prefs.behaviorStyleTone;
  const visualLabel =
    MATRIX_ROWS[4]?.options.find((o) => o.value === prefs.behaviorVisualAnswers)
      ?.label ?? prefs.behaviorVisualAnswers;
  const headersLabel =
    MATRIX_ROWS[5]?.options.find((o) => o.value === prefs.behaviorHeadersLists)
      ?.label ?? prefs.behaviorHeadersLists;
  const browserLabel =
    MATRIX_ROWS[6]?.options.find((o) => o.value === prefs.browserLaunchDefault)
      ?.label ?? prefs.browserLaunchDefault;

  return [
    `[COMMUNICATION STYLE & FORMAT PREFERENCES for ${assistantName}]`,
    `- Base tone: ${toneLabel}`,
    `- Warmth: ${prefs.behaviorWarmth}`,
    `- Enthusiasm: ${prefs.behaviorEnthusiasm}`,
    `- Emoji use: ${prefs.behaviorEmoji}`,
    `- Visual answers: ${visualLabel}`,
    `- Headers/lists: ${headersLabel}`,
    `- Browser default: ${browserLabel}`,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Live preview card helpers
// ---------------------------------------------------------------------------

function buildPreviewSample(
  prefs: BehaviorPrefs,
  _assistantName: string,
): string {
  const tone = prefs.behaviorStyleTone;
  const warmth = prefs.behaviorWarmth;
  const enthusiasm = prefs.behaviorEnthusiasm;
  const emoji = prefs.behaviorEmoji;

  const greeting =
    warmth === "more"
      ? `Hey! Great to hear from you${emoji !== "none" ? " 👋" : ""}.`
      : warmth === "less"
        ? "Understood."
        : `Hi${emoji !== "none" ? " —" : "."} `;

  const body =
    tone === "technical"
      ? "Here's the O(n log n) approach: use a sorted merge of the two sets. Time-complexity stays optimal."
      : tone === "strict_coach"
        ? "No shortcuts. Build the habit now — 30 mins deep work before checking messages. Non-negotiable."
        : tone === "candid"
          ? "Honestly, the simpler option is better here. Skip the abstraction."
          : tone === "professional"
            ? "Based on current priorities, I recommend addressing the highest-impact item first."
            : tone === "friendly"
              ? `Sounds good${emoji !== "none" ? " 😊" : ""}! Let me help you sort that out quickly.`
              : "Done. Processed in 142ms — no blockers.";

  const suffix =
    enthusiasm === "more"
      ? ` Let's keep the momentum${emoji !== "none" ? " 🚀" : ""}!`
      : enthusiasm === "less"
        ? ""
        : "";

  return `${greeting}${body}${suffix}`;
}

// ---------------------------------------------------------------------------
// PillSelect sub-component
// ---------------------------------------------------------------------------

interface PillSelectProps {
  id: string;
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
}

function PillSelect({
  id,
  value,
  options,
  onChange,
  disabled,
}: PillSelectProps) {
  return (
    <div className="relative inline-flex">
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="cursor-pointer appearance-none rounded-sm border border-cd-line-strong bg-cd-surface px-3 py-1.5 pr-7 font-mono text-xs text-cd-text transition hover:border-cd-text focus:border-cd-text focus:outline-hidden disabled:cursor-not-allowed disabled:opacity-50"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
      <ChevronDown
        className="pointer-events-none absolute top-1/2 right-2 size-3 -translate-y-1/2 text-cd-muted"
        aria-hidden="true"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

interface BehaviorPreferencesMatrixProps {
  assistantName?: string;
  prefs: BehaviorPrefs;
  onChange: (patch: Partial<BehaviorPrefs>) => void;
  disabled?: boolean;
  showPreview?: boolean;
  saving?: boolean;
}

export function BehaviorPreferencesMatrix({
  assistantName = "JARVIS",
  prefs,
  onChange,
  disabled = false,
  showPreview = true,
  saving = false,
}: BehaviorPreferencesMatrixProps) {
  const matrixId = useId();

  const handleChange = useCallback(
    (field: keyof BehaviorPrefs, value: string) => {
      onChange({ [field]: value });
    },
    [onChange],
  );

  const previewSample = buildPreviewSample(prefs, assistantName);

  return (
    <div className="space-y-5">
      {/* Dropdown matrix */}
      <div
        role="group"
        aria-label="AI behavior and style preferences"
        className="space-y-0 divide-y divide-cd-line rounded-sm border border-cd-line bg-cd-surface"
      >
        {MATRIX_ROWS.map((row) => {
          const selectId = `${matrixId}-${row.field}`;
          return (
            <div
              key={row.field}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="min-w-0 flex-1">
                <label
                  htmlFor={selectId}
                  className="block text-xs font-medium text-cd-text"
                >
                  {row.title}
                </label>
                <p className="mt-0.5 text-xs/relaxed text-cd-faint">
                  {row.subtext}
                </p>
              </div>
              <PillSelect
                id={selectId}
                value={prefs[row.field]}
                options={row.options}
                onChange={(val) => handleChange(row.field, val)}
                disabled={disabled || saving}
              />
            </div>
          );
        })}
      </div>

      {/* Live preview card */}
      {showPreview ? (
        <div className="rounded-sm border border-cd-line bg-cd-bg p-4">
          <p className="mb-2 font-mono text-3xs tracking-wider text-cd-faint uppercase">
            Live preview · {assistantName} sample reply
          </p>
          <p className="text-xs/relaxed text-cd-text">{previewSample}</p>
          <p className="mt-2 font-mono text-3xs text-cd-faint">
            Changes take effect on the next conversation turn.
          </p>
        </div>
      ) : null}

      {saving ? (
        <p className="font-mono text-xs text-cd-muted">Saving preferences…</p>
      ) : null}
    </div>
  );
}

// Re-export option lists for tests and wizard stage validation
export { MATRIX_ROWS };
export type { MatrixRow, DropdownOption };
