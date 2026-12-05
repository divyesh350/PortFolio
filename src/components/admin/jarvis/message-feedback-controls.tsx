/**
 * @file message-feedback-controls.tsx
 * @description Layer 3 Continual Adaptation UI: Compact thumbs-up / thumbs-down +
 *              "Correct JARVIS" popover rendered underneath assistant messages in Command Center.
 *
 * @responsibilities
 * - Submit positive rating (1) on click with immediate confirmation badge.
 * - Toggle inline correction popover on thumbs-down (-1) allowing plain-English correction text.
 * - Map orchestrator route labels cleanly to canonical specialist agent names.
 *
 * @dependencies
 * - react: useState
 *
 * @usedBy
 * - src/components/admin/jarvis/command-chat.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

"use client";

import React, { useState } from "react";

interface MessageFeedbackControlsProps {
  messageId: string;
  routeAgentLabel?: string | null;
}

type AgentChoice =
  | "OpsAgent"
  | "FinanceAgent"
  | "VoiceAgent"
  | "ResearchAgent"
  | "StrategyAgent";

function mapLabelToAgent(raw?: string | null): AgentChoice {
  const lower = (raw ?? "").toLowerCase();
  if (lower.includes("finance")) return "FinanceAgent";
  if (lower.includes("voice")) return "VoiceAgent";
  if (lower.includes("research")) return "ResearchAgent";
  if (lower.includes("strategy")) return "StrategyAgent";
  return "OpsAgent";
}

export function MessageFeedbackControls({
  messageId,
  routeAgentLabel,
}: MessageFeedbackControlsProps) {
  const [submittedRating, setSubmittedRating] = useState<1 | -1 | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [correction, setCorrection] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const agentName = mapLabelToAgent(routeAgentLabel);

  async function sendFeedback(rating: 1 | -1, note?: string) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messageId,
          agentName,
          rating,
          correction: note?.trim() || null,
        }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || "Failed to save feedback.");
      }
      setSubmittedRating(rating);
      setPopoverOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error saving feedback.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-1 flex flex-col items-start gap-1.5 pl-1">
      <div className="flex items-center gap-1.5 font-mono text-3xs text-mute">
        {submittedRating === null ? (
          <>
            <button
              type="button"
              disabled={saving}
              onClick={() => void sendFeedback(1)}
              title="Helpful response"
              aria-label="Thumbs up response"
              className="rounded-sm border border-transparent px-1.5 py-0.5 text-mute transition hover:border-emerald-500/40 hover:bg-emerald-500/10 hover:text-emerald-300"
            >
              👍
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => setPopoverOpen((v) => !v)}
              title="Correct JARVIS"
              aria-label="Thumbs down and correct response"
              className={`rounded-sm border px-1.5 py-0.5 transition ${
                popoverOpen
                  ? "bg-surface-2 border-line-strong text-ink"
                  : "border-transparent text-mute hover:border-red/40 hover:bg-red/10 hover:text-red"
              }`}
            >
              👎 Correct
            </button>
          </>
        ) : (
          <span
            className={`rounded-sm border px-2 py-0.5 text-3xs ${
              submittedRating === 1
                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                : "border-line-strong bg-ink/10 text-ink"
            }`}
          >
            {submittedRating === 1
              ? `Feedback noted (${agentName})`
              : `Correction saved (${agentName})`}
          </span>
        )}
      </div>

      {popoverOpen && submittedRating === null && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendFeedback(-1, correction);
          }}
          className="bg-bg-elev flex w-full max-w-md flex-col gap-2 rounded-lg border border-line p-2.5 shadow-lg"
        >
          <div className="flex items-center justify-between font-mono text-3xs text-ink">
            <span>Teach {agentName} what to fix next time</span>
            <button
              type="button"
              onClick={() => setPopoverOpen(false)}
              className="text-mute hover:text-ink"
            >
              Close
            </button>
          </div>
          <input
            type="text"
            value={correction}
            onChange={(e) => setCorrection(e.target.value)}
            placeholder="e.g., Always log amounts in INR without rounding"
            maxLength={400}
            className="w-full rounded-sm border border-line bg-bg px-2.5 py-1.5 text-xs text-ink outline-hidden focus:border-ink"
          />
          {error && <p className="text-3xs text-red">{error}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="submit"
              disabled={saving}
              className="rounded-sm bg-cd-btn-bg px-2.5 py-1 font-mono text-3xs font-bold text-bg uppercase hover:opacity-90 disabled:opacity-50"
            >
              {saving ? "Saving..." : "Submit Correction"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
