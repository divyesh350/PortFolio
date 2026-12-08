/**
 * @file persona-manager.tsx
 * @description Admin UI for JARVIS system prompt engineering, plain-English mutations,
 *              interactive diff preview, and one-click version rollback.
 *
 * @responsibilities
 * - Display active system prompt with version metadata.
 * - Accept plain-English prompt revision instructions.
 * - Show line-by-line diff and change summary before commit.
 * - Save new versions with automatic deactivation of previous active version.
 * - Provide one-click rollback to any historic version.
 *
 * @dependencies
 * - src/components/ui/card.tsx: Container card
 * - src/components/ui/button.tsx: Button UI
 * - src/components/ui/textarea.tsx: Input textarea
 * - src/components/ui/badge.tsx: Status badge
 * - src/components/admin/brain/prompt-diff.tsx: Line diff component
 * - src/server/actions/jarvis.actions.ts: Server actions
 *
 * @usedBy
 * - src/components/admin/brain/brain-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { useAssistantName } from "@/context/assistant-name-context";
import { formatIstDate, formatIstDateTime } from "@/lib/ist-format";
import {
  proposePromptMutationAction,
  rollbackPersonaVersionAction,
  savePersonaVersionAction,
} from "@/server/actions/jarvis.actions";
import type { PersonaConfigItem } from "@/server/jarvis/persona-repository";
import type { MetaPromptProposal } from "@/server/jarvis/types";
import { PromptDiff } from "./prompt-diff";

interface PersonaManagerProps {
  activePersona: PersonaConfigItem;
  personaHistory: PersonaConfigItem[];
  onPersonaUpdated: (
    active: PersonaConfigItem,
    history: PersonaConfigItem[],
  ) => void;
}

export function PersonaManager({
  activePersona,
  personaHistory,
  onPersonaUpdated,
}: PersonaManagerProps) {
  const { assistantName } = useAssistantName();
  const [instruction, setInstruction] = useState("");
  const [proposal, setProposal] = useState<MetaPromptProposal | null>(null);
  const [showFullPrompt, setShowFullPrompt] = useState(false);
  const [viewingVersionPrompt, setViewingVersionPrompt] = useState<
    string | null
  >(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [isProposing, startProposing] = useTransition();
  const [isSaving, startSaving] = useTransition();
  const [isRollingBack, startRollingBack] = useTransition();

  const handlePropose = () => {
    if (!instruction.trim()) {
      setErrorMessage("Please enter an instruction for the prompt change.");
      return;
    }

    setErrorMessage(null);
    setSuccessMessage(null);

    startProposing(async () => {
      const res = await proposePromptMutationAction({
        instruction: instruction.trim(),
      });

      if (!res.success || !res.proposal) {
        setErrorMessage(res.error || "Failed to generate prompt mutation.");
        return;
      }

      setProposal(res.proposal);
      setSuccessMessage(
        "Proposal generated! Review the diff below and confirm to activate.",
      );
    });
  };

  const handleSaveProposal = () => {
    if (!proposal) return;

    setErrorMessage(null);
    setSuccessMessage(null);

    startSaving(async () => {
      const res = await savePersonaVersionAction({
        systemPrompt: proposal.systemPrompt,
        changeSummary: proposal.changeSummary,
      });

      if (!res.success || !res.activePersona || !res.personaHistory) {
        setErrorMessage(res.error || "Failed to save persona version.");
        return;
      }

      onPersonaUpdated(res.activePersona, res.personaHistory);
      setProposal(null);
      setInstruction("");
      setSuccessMessage(`Activated Persona v${res.activePersona.version}!`);
    });
  };

  const handleRollback = (version: number) => {
    setErrorMessage(null);
    setSuccessMessage(null);

    startRollingBack(async () => {
      const res = await rollbackPersonaVersionAction({ version });

      if (!res.success || !res.activePersona || !res.personaHistory) {
        setErrorMessage(res.error || "Rollback failed.");
        return;
      }

      onPersonaUpdated(res.activePersona, res.personaHistory);
      setProposal(null);
      setSuccessMessage(`Successfully rolled back to Persona v${version}!`);
    });
  };

  return (
    <div className="space-y-6">
      {/* Notifications */}
      {errorMessage && (
        <div className="rounded-lg border border-red/40 bg-red/10 px-4 py-3 text-sm text-red">
          {errorMessage}
        </div>
      )}
      {successMessage && (
        <div className="rounded-lg border border-arc/40 bg-arc/10 px-4 py-3 text-sm text-arc">
          {successMessage}
        </div>
      )}

      {/* Active Persona Header Card */}
      <Card className="space-y-4 border-line">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-2xl font-black text-ink uppercase">
                {assistantName} Persona v{activePersona.version}
              </h2>
              <Badge className="border-arc/50 bg-arc/10 font-bold text-arc">
                ACTIVE
              </Badge>
            </div>
            <p className="text-xs text-mute">
              Activated: {formatIstDateTime(activePersona.createdAt)} • Summary:{" "}
              {activePersona.changeSummary}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setShowFullPrompt(!showFullPrompt)}
          >
            {showFullPrompt ? "Hide System Prompt" : "View System Prompt"}
          </Button>
        </div>

        {showFullPrompt && (
          <div className="rounded-md border border-line bg-bg p-4">
            <pre className="max-h-72 overflow-y-auto font-mono text-xs/relaxed whitespace-pre-wrap text-ink/90">
              {activePersona.systemPrompt}
            </pre>
          </div>
        )}

        {/* Plain-English Mutation Box */}
        <div className="space-y-3 pt-2">
          <label
            htmlFor="prompt-instruction"
            className="block text-sm font-semibold tracking-wider text-ink uppercase"
          >
            Revise Persona with Plain-English Instruction
          </label>
          <Textarea
            id="prompt-instruction"
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder="e.g. Add strict rule: When analyzing investments or equipment purchases, enforce a 48-hour cooling-off threshold."
            rows={3}
            disabled={isProposing || isSaving}
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              onClick={handlePropose}
              disabled={isProposing || !instruction.trim()}
              className="bg-cd-btn-bg font-bold text-bg hover:bg-white"
            >
              {isProposing ? "Synthesizing Diff..." : "Propose Changes"}
            </Button>
          </div>
        </div>
      </Card>

      {/* Proposal & Diff Review Panel */}
      {proposal && (
        <Card className="space-y-4 border-arc/40 bg-arc/5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
            <div>
              <p className="font-display text-lg font-bold text-arc uppercase">
                Proposed Revision Draft
              </p>
              <p className="mt-1 text-xs text-ink/80">
                <strong>Change Summary:</strong> {proposal.changeSummary}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setProposal(null)}
                disabled={isSaving}
              >
                Discard
              </Button>
              <Button
                type="button"
                onClick={handleSaveProposal}
                disabled={isSaving}
                className="bg-arc font-bold text-bg hover:bg-arc/90"
              >
                {isSaving
                  ? "Saving & Activating..."
                  : "Confirm & Save New Version"}
              </Button>
            </div>
          </div>

          <PromptDiff
            currentPrompt={activePersona.systemPrompt}
            proposedPrompt={proposal.systemPrompt}
          />
        </Card>
      )}

      {/* Version History & Rollback Panel */}
      <Card className="space-y-4 border-line">
        <h3 className="font-display text-xl font-bold text-ink uppercase">
          Persona Version History
        </h3>
        <p className="text-xs text-mute">
          One-click rollback restores prior persona configurations instantly
          without deleting historical records.
        </p>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-ink">
            <thead className="border-b border-line bg-surface font-mono text-mute uppercase">
              <tr>
                <th className="px-3 py-2.5">Version</th>
                <th className="px-3 py-2.5">Created</th>
                <th className="px-3 py-2.5">Summary</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/60">
              {personaHistory.map((v) => (
                <tr key={v.id} className="hover:bg-surface/50">
                  <td className="p-3 font-mono font-bold text-ink">
                    v{v.version}
                  </td>
                  <td className="p-3 text-mute">
                    {formatIstDate(v.createdAt)}
                  </td>
                  <td className="max-w-md truncate p-3 text-ink/90">
                    {v.changeSummary}
                  </td>
                  <td className="p-3">
                    {v.isActive ? (
                      <Badge className="border-arc/50 bg-arc/10 font-bold text-arc">
                        ACTIVE
                      </Badge>
                    ) : (
                      <span className="font-mono text-mute">Archived</span>
                    )}
                  </td>
                  <td className="space-x-2 p-3 text-right">
                    <button
                      type="button"
                      onClick={() =>
                        setViewingVersionPrompt(
                          viewingVersionPrompt === v.id ? null : v.id,
                        )
                      }
                      className="text-xs text-mute underline hover:text-ink"
                    >
                      {viewingVersionPrompt === v.id ? "Close" : "Inspect"}
                    </button>
                    {!v.isActive && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => handleRollback(v.version)}
                        disabled={isRollingBack}
                        className="text-xs hover:text-ink"
                      >
                        Rollback
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {viewingVersionPrompt && (
          <div className="mt-2 rounded-md border border-line bg-bg p-4">
            <div className="flex items-center justify-between border-b border-line pb-2 font-mono text-xs text-mute">
              <span>Inspect Prompt Archive</span>
              <button
                type="button"
                onClick={() => setViewingVersionPrompt(null)}
                className="hover:text-ink"
              >
                ✕
              </button>
            </div>
            <pre className="mt-2 max-h-56 overflow-y-auto font-mono text-xs/relaxed whitespace-pre-wrap text-ink/80">
              {
                personaHistory.find((v) => v.id === viewingVersionPrompt)
                  ?.systemPrompt
              }
            </pre>
          </div>
        )}
      </Card>
    </div>
  );
}
