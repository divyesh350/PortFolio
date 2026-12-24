"use client";

import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { useMemo, useRef } from "react";
import type {
  ExecutionRunDto,
  ToolCallEventDto,
} from "@/components/jarvis/types";

gsap.registerPlugin(useGSAP);

export interface BrainActivityTag {
  id: string;
  label: string;
  status: string;
  summary: string;
  event?: ToolCallEventDto;
  run?: ExecutionRunDto;
}

const VISIBLE_TAGS = 3;

export function collectBrainActivity({
  events,
  activeRuns,
  skillTitle,
  skillRunning,
}: {
  events: ToolCallEventDto[];
  activeRuns: ExecutionRunDto[];
  skillTitle?: string | null;
  skillRunning?: boolean;
}): BrainActivityTag[] {
  const activeIds = new Set(activeRuns.map((run) => run.id));
  const tags: BrainActivityTag[] = [];
  const seen = new Set<string>();

  if (skillRunning && skillTitle) {
    tags.push({
      id: "skill-local",
      label: skillTitle,
      status: "running",
      summary: "Waiting for the skill result",
    });
    seen.add("skill-local");
  }

  for (const event of [...events].reverse()) {
    if (!activeIds.has(event.runId) || event.status !== "running") continue;
    const key = event.toolName || event.toolId || event.regionId || event.id;
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push({
      id: event.id,
      label: event.toolName || event.regionId || "Agent",
      status: event.status,
      summary: event.summary,
      event,
    });
  }

  for (const run of activeRuns) {
    if (seen.has(run.id)) continue;
    if (skillRunning && run.triggerType === "skill") continue;
    const already = tags.some((tag) => tag.event?.runId === run.id);
    if (already) continue;
    seen.add(run.id);
    tags.push({
      id: run.id,
      label: run.title,
      status: run.status,
      summary: run.summary || "Run in progress",
      run,
    });
  }

  return tags;
}

export function BrainActivityTags({
  tags,
  onSelect,
}: {
  tags: BrainActivityTag[];
  onSelect: (tag: BrainActivityTag) => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const visible = tags.slice(0, VISIBLE_TAGS);
  const extra = Math.max(0, tags.length - VISIBLE_TAGS);
  const signature = useMemo(
    () => visible.map((tag) => `${tag.id}:${tag.summary}`).join("|"),
    [visible],
  );

  useGSAP(
    () => {
      const root = rootRef.current;
      if (!root) return;
      const nodes = root.querySelectorAll<HTMLElement>("[data-brain-tag]");
      if (!nodes.length) return;
      const mm = gsap.matchMedia();
      mm.add(
        {
          reduceMotion: "(prefers-reduced-motion: reduce)",
          motionOk: "(prefers-reduced-motion: no-preference)",
        },
        (context) => {
          const reduce = Boolean(context.conditions?.reduceMotion);
          gsap.fromTo(
            nodes,
            { autoAlpha: 0, y: reduce ? 0 : 10 },
            {
              autoAlpha: 1,
              y: 0,
              duration: reduce ? 0 : 0.28,
              stagger: reduce ? 0 : 0.06,
              ease: "power2.out",
            },
          );
          if (!reduce) {
            const live =
              root.querySelectorAll<HTMLElement>("[data-brain-live]");
            gsap.to(live, {
              autoAlpha: 0.55,
              duration: 0.9,
              yoyo: true,
              repeat: 1,
              ease: "power1.inOut",
            });
          }
        },
      );
      return () => mm.revert();
    },
    { scope: rootRef, dependencies: [signature], revertOnUpdate: true },
  );

  if (!tags.length) return null;

  return (
    <div ref={rootRef} className="ja-brain-tags" aria-live="polite">
      {visible.map((tag) => (
        <button
          key={tag.id}
          type="button"
          data-brain-tag
          className="ja-brain-tag"
          aria-label={`${tag.label} ${tag.status}. ${tag.summary}`}
          onClick={() => onSelect(tag)}
        >
          <span data-brain-live className="ja-brain-tag-node" aria-hidden />
          <span className="ja-brain-tag-copy">
            <span className="ja-brain-tag-label">
              {tag.label} · {tag.status}
            </span>
            <span className="ja-brain-tag-summary">{tag.summary}</span>
          </span>
        </button>
      ))}
      {extra > 0 ? (
        <span className="ja-brain-tag-more" data-brain-tag>
          +{extra} more
        </span>
      ) : null}
    </div>
  );
}
