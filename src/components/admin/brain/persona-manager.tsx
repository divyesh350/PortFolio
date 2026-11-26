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
              <h2 className="font-display text-2xl font-black uppercase text-gold">
                JARVIS Persona v{activePersona.version}
              </h2>
              <Badge className="border-arc/50 bg-arc/10 text-arc font-bold">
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
            <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap text-xs text-ink/90 font-mono leading-relaxed">
              {activePersona.systemPrompt}
            </pre>
          </div>
        )}

        {/* Plain-English Mutation Box */}
        <div className="space-y-3 pt-2">
          <label
            htmlFor="prompt-instruction"
            className="block text-sm font-semibold uppercase tracking-wider text-ink"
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
              className="bg-gold text-bg font-bold hover:bg-gold/90"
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
              <p className="font-display text-lg font-bold uppercase text-arc">
                Proposed Revision Draft
              </p>
              <p className="text-xs text-ink/80 mt-1">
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
                className="bg-arc text-bg font-bold hover:bg-arc/90"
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
        <h3 className="font-display text-xl font-bold uppercase text-ink">
          Persona Version History
        </h3>
        <p className="text-xs text-mute">
          One-click rollback restores prior persona configurations instantly
          without deleting historical records.
        </p>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-ink">
            <thead className="border-b border-line bg-surface text-mute uppercase font-mono">
              <tr>
                <th className="py-2.5 px-3">Version</th>
                <th className="py-2.5 px-3">Created</th>
                <th className="py-2.5 px-3">Summary</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/60">
              {personaHistory.map((v) => (
                <tr key={v.id} className="hover:bg-surface/50">
                  <td className="py-3 px-3 font-mono font-bold text-gold">
                    v{v.version}
                  </td>
                  <td className="py-3 px-3 text-mute">
                    {formatIstDate(v.createdAt)}
                  </td>
                  <td className="py-3 px-3 max-w-md truncate text-ink/90">
                    {v.changeSummary}
                  </td>
                  <td className="py-3 px-3">
                    {v.isActive ? (
                      <Badge className="border-arc/50 bg-arc/10 text-arc font-bold">
                        ACTIVE
                      </Badge>
                    ) : (
                      <span className="text-mute font-mono">Archived</span>
                    )}
                  </td>
                  <td className="py-3 px-3 text-right space-x-2">
                    <button
                      type="button"
                      onClick={() =>
                        setViewingVersionPrompt(
                          viewingVersionPrompt === v.id ? null : v.id,
                        )
                      }
                      className="text-xs text-mute hover:text-ink underline"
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
                        className="text-xs hover:text-gold"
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
          <div className="rounded-md border border-line bg-bg p-4 mt-2">
            <div className="flex items-center justify-between pb-2 border-b border-line text-xs text-mute font-mono">
              <span>Inspect Prompt Archive</span>
              <button
                type="button"
                onClick={() => setViewingVersionPrompt(null)}
                className="hover:text-ink"
              >
                ✕
              </button>
            </div>
            <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap text-xs text-ink/80 font-mono mt-2 leading-relaxed">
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
