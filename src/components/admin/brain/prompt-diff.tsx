/**
 * @file prompt-diff.tsx
 * @description Visual line-by-line diff viewer comparing active prompt with proposed mutation.
 *
 * @responsibilities
 * - Compute line additions, deletions, and unchanged segments.
 * - Render formatted diff blocks using admin color tokens.
 *
 * @dependencies
 * - src/lib/cn.ts: Class name utility
 *
 * @usedBy
 * - src/components/admin/brain/persona-manager.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { useMemo } from "react";
import { cn } from "@/lib/cn";

interface PromptDiffProps {
  currentPrompt: string;
  proposedPrompt: string;
}

interface DiffLine {
  type: "added" | "removed" | "unchanged";
  text: string;
}

/**
 * Computes a standard line-level difference between two text blocks.
 */
function computeDiff(oldText: string, newText: string): DiffLine[] {
  const oldLines = oldText.split("\n");
  const newLines = newText.split("\n");

  const diff: DiffLine[] = [];
  let i = 0;
  let j = 0;

  while (i < oldLines.length || j < newLines.length) {
    if (i < oldLines.length && j < newLines.length) {
      if (oldLines[i] === newLines[j]) {
        diff.push({ type: "unchanged", text: oldLines[i] });
        i++;
        j++;
      } else {
        // Lookahead check to distinguish replacement vs addition/removal
        const nextMatchInNew = newLines.indexOf(oldLines[i], j);
        const nextMatchInOld = oldLines.indexOf(newLines[j], i);

        if (
          nextMatchInNew !== -1 &&
          (nextMatchInOld === -1 || nextMatchInNew - j <= nextMatchInOld - i)
        ) {
          // Lines were added in new
          while (j < nextMatchInNew) {
            diff.push({ type: "added", text: newLines[j] });
            j++;
          }
        } else if (nextMatchInOld !== -1) {
          // Lines were removed in old
          while (i < nextMatchInOld) {
            diff.push({ type: "removed", text: oldLines[i] });
            i++;
          }
        } else {
          // Replaced line
          diff.push({ type: "removed", text: oldLines[i] });
          diff.push({ type: "added", text: newLines[j] });
          i++;
          j++;
        }
      }
    } else if (i < oldLines.length) {
      diff.push({ type: "removed", text: oldLines[i] });
      i++;
    } else {
      diff.push({ type: "added", text: newLines[j] });
      j++;
    }
  }

  return diff;
}

export function PromptDiff({ currentPrompt, proposedPrompt }: PromptDiffProps) {
  const diffLines = useMemo(
    () => computeDiff(currentPrompt, proposedPrompt),
    [currentPrompt, proposedPrompt],
  );

  const stats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const line of diffLines) {
      if (line.type === "added") added++;
      if (line.type === "removed") removed++;
    }
    return { added, removed };
  }, [diffLines]);

  return (
    <div className="rounded-lg border border-line bg-surface/90 overflow-hidden text-xs font-mono">
      <div className="flex items-center justify-between border-b border-line bg-surface px-4 py-2 text-mute">
        <span className="font-semibold text-ink">Prompt Change Diff</span>
        <div className="flex items-center gap-3">
          <span className="text-arc font-medium">+{stats.added} additions</span>
          <span className="text-red font-medium">
            -{stats.removed} deletions
          </span>
        </div>
      </div>
      <div className="max-h-[420px] overflow-y-auto p-2 space-y-0.5">
        {diffLines.map((line, idx) => (
          <div
            key={idx}
            className={cn(
              "flex items-start gap-2 px-2 py-0.5 rounded leading-relaxed",
              line.type === "added" && "bg-arc/10 text-arc",
              line.type === "removed" &&
                "bg-red/10 text-red line-through opacity-80",
              line.type === "unchanged" && "text-mute/80",
            )}
          >
            <span className="select-none font-bold w-4 shrink-0 text-center">
              {line.type === "added"
                ? "+"
                : line.type === "removed"
                  ? "-"
                  : " "}
            </span>
            <span className="whitespace-pre-wrap break-all flex-1">
              {line.text || " "}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
