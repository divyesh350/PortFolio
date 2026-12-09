/**
 * @file goals-dashboard.tsx
 * @description Interactive client dashboard for `/admin/goals` (Life OS Goals Command).
 *              Displays horizon tabs, LifeArea filter pills (+ New Area modal),
 *              nested parent-to-child goal cards with SVG progress rings, goalType badges,
 *              drift status pills, linked WorkspaceProject chips, + New Goal modal,
 *              and the right slide-over Goal Inspector drawer.
 *
 * @responsibilities
 * - Fetch nested goal hierarchy and active LifeAreas from `/api/admin/life-os/goals`.
 * - Filter cleanly across horizon tabs (`All`, `Long-Term`, `Mid-Term`, `Short-Term`)
 *   and dynamic LifeArea pills without ever rendering raw database IDs.
 * - Create LifeAreas and LifeGoals (`kind: "custom"`) via native accessible `<dialog>` modals.
 * - Inspect and mutate goals via GoalDetailDrawer.
 *
 * @dependencies
 * - react: useCallback, useEffect, useMemo, useState
 * - lucide-react: ChevronDown, ChevronRight, FolderKanban, Plus, Target
 * - src/components/admin/page-header.tsx
 * - src/components/admin/life-os/*
 * - src/components/ui/*
 * - src/lib/ist-format.ts
 *
 * @usedBy
 * - src/app/admin/(dashboard)/goals/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FolderKanban,
  Plus,
  Target,
} from "lucide-react";
import { PageHeader } from "@/components/admin/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { handleTabListKeyDown } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { formatIstDate } from "@/lib/ist-format";
import type { LifeAreaRecord } from "@/server/jarvis/life-os/life-os-repository";
import {
  GOAL_HORIZONS,
  GOAL_TYPES,
  LIFE_AREA_COLOR_TOKENS,
  type GoalHorizon,
  type LifeAreaColorToken,
} from "@/server/jarvis/life-os/life-os-schemas";
import type {
  HydratedGoalNode,
  HydratedGoalSummary,
} from "@/server/jarvis/life-os/life-os-service";
import { GoalDetailDrawer } from "./goal-detail-drawer";
import { GoalProgressRing } from "./goal-progress-ring";
import {
  formatDriftBadge,
  formatGoalMetricValue,
  getAreaColorTheme,
  GOAL_TYPE_LABELS,
  HORIZON_LABELS,
  HORIZON_TABS,
  LIFE_AREA_ICON_OPTIONS,
} from "./life-os-tokens";
import { NativeOverlayDialog } from "./native-dialog";

function findGoalNodeById(
  nodes: ReadonlyArray<HydratedGoalNode>,
  targetId: string,
): HydratedGoalNode | null {
  for (const node of nodes) {
    if (node.id === targetId) return node;
    const children = node.childGoals ?? [];
    if (children.length > 0) {
      const found = findGoalNodeById(children, targetId);
      if (found) return found;
    }
  }
  return null;
}

async function fetchGoalsSnapshot(
  horizonFilter: "all" | GoalHorizon,
  areaFilter: string,
  signal?: AbortSignal,
): Promise<{
  goals?: HydratedGoalNode[];
  flatGoals?: HydratedGoalSummary[];
  areas?: LifeAreaRecord[];
  error?: string;
}> {
  const params = new URLSearchParams();
  if (horizonFilter !== "all") params.set("horizon", horizonFilter);
  if (areaFilter) params.set("areaId", areaFilter);
  const qs = params.toString();

  const res = await fetch(`/api/admin/life-os/goals${qs ? `?${qs}` : ""}`, {
    cache: "no-store",
    signal,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return { error: body.error || "Failed to load goals." };
  }
  return (await res.json()) as {
    goals: HydratedGoalNode[];
    flatGoals: HydratedGoalSummary[];
    areas: LifeAreaRecord[];
  };
}

interface GoalCardItemProps {
  goal: HydratedGoalNode;
  depth?: number;
  expandedIds: Record<string, boolean>;
  onToggleExpand: (goalId: string) => void;
  onSelectGoal: (goal: HydratedGoalNode) => void;
}

function GoalCardItem({
  goal,
  depth = 0,
  expandedIds,
  onToggleExpand,
  onSelectGoal,
}: GoalCardItemProps) {
  const childGoals = goal.childGoals ?? [];
  const habits = goal.habits ?? [];
  const projects = goal.projects ?? [];
  const hasChildren = childGoals.length > 0;
  const isExpanded = expandedIds[goal.id] ?? true;
  const areaTheme = getAreaColorTheme(goal.area?.colorToken);
  const driftBadge = formatDriftBadge(goal.status, goal.driftDays);
  const targetLabel = formatIstDate(goal.targetDate);
  const hasNumericMetric =
    (goal.goalType === "numeric" || goal.goalType === "financial") &&
    goal.target != null;

  return (
    <article
      className={cn(
        "rounded-xl border border-line transition-colors",
        depth === 0
          ? "space-y-4 bg-surface/85 p-4 sm:p-5"
          : "space-y-3 bg-bg/55 p-3.5",
      )}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-1 items-start gap-3.5">
          <GoalProgressRing
            progressPct={goal.progressPct}
            accentCssVar={areaTheme.cssVar}
            size={depth === 0 ? "md" : "sm"}
          />

          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge className="border-line-strong bg-ink/10 font-mono text-3xs text-ink uppercase">
                {GOAL_TYPE_LABELS[goal.goalType] ?? goal.goalType}
              </Badge>
              <span className="font-mono text-3xs tracking-wider text-mute uppercase">
                {HORIZON_LABELS[goal.horizon] ?? goal.horizon}
              </span>
              {goal.area && (
                <span
                  className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-3xs"
                  style={areaTheme.badgeStyle}
                >
                  <span
                    className="size-1.5 shrink-0 rounded-full"
                    style={areaTheme.dotStyle}
                    aria-hidden="true"
                  />
                  {goal.area.name}
                </span>
              )}
              {depth === 0 && goal.parentGoalTitle && (
                <span className="font-mono text-3xs text-mute">
                  under {goal.parentGoalTitle}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => onSelectGoal(goal)}
              className="group block w-full cursor-pointer rounded-sm text-left focus-visible:outline-2 focus-visible:outline-ink"
            >
              <h2
                className={cn(
                  "font-display font-bold tracking-tight text-ink transition-colors group-hover:text-ink",
                  depth === 0 ? "text-xl sm:text-2xl" : "text-base sm:text-lg",
                )}
              >
                {goal.title}
              </h2>
            </button>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs text-mute tabular-nums">
              {hasNumericMetric && (
                <span>
                  Metric:{" "}
                  <span className="text-ink-soft">
                    {formatGoalMetricValue(goal.current ?? 0, goal.unit)} /{" "}
                    {formatGoalMetricValue(goal.target, goal.unit)}
                  </span>
                </span>
              )}
              {targetLabel && (
                <span>
                  Target: <span className="text-ink-soft">{targetLabel}</span>
                </span>
              )}
              {habits.length > 0 && (
                <span>
                  Habits:{" "}
                  <span className="text-ink-soft">
                    {habits.map((h) => h.name).join(" · ")}
                  </span>
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 self-start">
          <Badge className={cn("font-mono text-3xs", driftBadge.classes)}>
            {driftBadge.label}
          </Badge>
          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={() => onSelectGoal(goal)}
            className="h-8 px-2.5 font-mono text-xs"
          >
            Inspect
          </Button>
          {hasChildren && (
            <button
              type="button"
              onClick={() => onToggleExpand(goal.id)}
              aria-expanded={isExpanded}
              aria-label={
                isExpanded
                  ? `Collapse child goals of ${goal.title}`
                  : `Expand child goals of ${goal.title}`
              }
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-md border border-line bg-surface text-mute hover:border-ink/40 hover:text-ink focus-visible:outline-2 focus-visible:outline-ink"
            >
              {isExpanded ? (
                <ChevronDown className="size-4" aria-hidden="true" />
              ) : (
                <ChevronRight className="size-4" aria-hidden="true" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Linked WorkspaceProject chips */}
      {projects.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {projects.map((proj) => (
            <button
              key={proj.id}
              type="button"
              onClick={() => onSelectGoal(goal)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-line bg-bg/70 px-2.5 py-1 font-mono text-2xs text-ink-soft transition-colors hover:border-ink/40"
            >
              <FolderKanban
                className="size-3 shrink-0 text-ink"
                aria-hidden="true"
              />
              <span className="max-w-48 truncate">{proj.title}</span>
              <span className="text-mute tabular-nums">
                {proj.progressPct}%
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Nested Child Goals */}
      {hasChildren && isExpanded && (
        <div className="space-y-2.5 border-l-2 border-line pl-3 sm:pl-4">
          {childGoals.map((child) => (
            <GoalCardItem
              key={child.id}
              goal={child}
              depth={depth + 1}
              expandedIds={expandedIds}
              onToggleExpand={onToggleExpand}
              onSelectGoal={onSelectGoal}
            />
          ))}
        </div>
      )}
    </article>
  );
}

export function GoalsDashboard() {
  const [horizonFilter, setHorizonFilter] = useState<"all" | GoalHorizon>(
    "all",
  );
  const [areaFilter, setAreaFilter] = useState<string>("");

  const [goals, setGoals] = useState<HydratedGoalNode[]>([]);
  const [flatGoals, setFlatGoals] = useState<HydratedGoalSummary[]>([]);
  const [areas, setAreas] = useState<LifeAreaRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [selectedGoalId, setSelectedGoalId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);

  // New Area Modal State
  const [newAreaOpen, setNewAreaOpen] = useState(false);
  const [areaName, setAreaName] = useState("");
  const [areaColor, setAreaColor] = useState<LifeAreaColorToken>("gold");
  const [areaIcon, setAreaIcon] = useState("compass");
  const [areaDescription, setAreaDescription] = useState("");
  const [areaSubmitting, setAreaSubmitting] = useState(false);
  const [areaError, setAreaError] = useState<string | null>(null);

  // New Goal Modal State
  const [newGoalOpen, setNewGoalOpen] = useState(false);
  const [goalTitle, setGoalTitle] = useState("");
  const [goalHorizon, setGoalHorizon] = useState<GoalHorizon>("long");
  const [goalType, setGoalType] = useState("vision");
  const [goalAreaId, setGoalAreaId] = useState("");
  const [goalParentId, setGoalParentId] = useState("");
  const [goalTarget, setGoalTarget] = useState("");
  const [goalCurrent, setGoalCurrent] = useState("");
  const [goalUnit, setGoalUnit] = useState("");
  const [goalDate, setGoalDate] = useState("");
  const [goalNote, setGoalNote] = useState("");
  const [goalSubmitting, setGoalSubmitting] = useState(false);
  const [goalError, setGoalError] = useState<string | null>(null);

  const applyGoalsSnapshot = useCallback(
    (data: Awaited<ReturnType<typeof fetchGoalsSnapshot>>) => {
      if (data.error) {
        setError(data.error);
        return;
      }
      setError(null);
      setGoals(data.goals ?? []);
      setFlatGoals(data.flatGoals ?? []);
      setAreas(data.areas ?? []);
    },
    [],
  );

  const loadGoals = useCallback(async () => {
    try {
      const data = await fetchGoalsSnapshot(horizonFilter, areaFilter);
      applyGoalsSnapshot(data);
    } catch {
      setError("Network error while loading goals.");
    } finally {
      setLoading(false);
    }
  }, [horizonFilter, areaFilter, applyGoalsSnapshot]);

  useEffect(() => {
    const controller = new AbortController();
    fetchGoalsSnapshot(horizonFilter, areaFilter, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        applyGoalsSnapshot(data);
        setLoading(false);
      })
      .catch((err) => {
        if (
          controller.signal.aborted ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          return;
        }
        setError("Network error while loading goals.");
        setLoading(false);
      });
    return () => controller.abort();
  }, [horizonFilter, areaFilter, applyGoalsSnapshot]);

  const selectedGoal = useMemo(() => {
    if (!selectedGoalId) return null;
    return findGoalNodeById(goals, selectedGoalId);
  }, [goals, selectedGoalId]);

  const handleToggleExpand = (goalId: string) => {
    setExpandedIds((prev) => ({
      ...prev,
      [goalId]: !(prev[goalId] ?? true),
    }));
  };

  const handleSelectGoal = (goal: HydratedGoalNode) => {
    setSelectedGoalId(goal.id);
    setInspectorOpen(true);
  };

  const handleCreateArea = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!areaName.trim()) {
      setAreaError("Area name is required.");
      return;
    }

    setAreaSubmitting(true);
    setAreaError(null);
    try {
      const res = await fetch("/api/admin/life-os/areas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: areaName.trim(),
          colorToken: areaColor,
          icon: areaIcon,
          description: areaDescription.trim() || null,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!res.ok) {
        setAreaError(payload.error || "Could not create area.");
        setAreaSubmitting(false);
        return;
      }
      setAreaName("");
      setAreaDescription("");
      setAreaColor("gold");
      setAreaIcon("compass");
      setNewAreaOpen(false);
      await loadGoals();
    } catch {
      setAreaError("Network error while creating area.");
    } finally {
      setAreaSubmitting(false);
    }
  };

  const handleCreateGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!goalTitle.trim()) {
      setGoalError("Goal title is required.");
      return;
    }

    setGoalSubmitting(true);
    setGoalError(null);

    try {
      const parsedTarget =
        goalTarget.trim() === "" ? null : Number(goalTarget.trim());
      const parsedCurrent =
        goalCurrent.trim() === "" ? null : Number(goalCurrent.trim());

      if (parsedTarget !== null && !Number.isFinite(parsedTarget)) {
        setGoalError("Target must be a valid number.");
        setGoalSubmitting(false);
        return;
      }
      if (parsedCurrent !== null && !Number.isFinite(parsedCurrent)) {
        setGoalError("Current value must be a valid number.");
        setGoalSubmitting(false);
        return;
      }

      const res = await fetch("/api/admin/life-os/goals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: goalTitle.trim(),
          horizon: goalHorizon,
          goalType,
          areaId: goalAreaId || null,
          parentGoalId: goalParentId || null,
          target: parsedTarget,
          current: parsedCurrent,
          unit: goalUnit.trim() || null,
          targetDate: goalDate.trim() || null,
          note: goalNote.trim() || null,
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        goal?: { id: string };
      };
      if (!res.ok) {
        setGoalError(payload.error || "Failed to create goal.");
        setGoalSubmitting(false);
        return;
      }

      setGoalTitle("");
      setGoalTarget("");
      setGoalCurrent("");
      setGoalUnit("");
      setGoalDate("");
      setGoalNote("");
      setGoalParentId("");
      setNewGoalOpen(false);
      await loadGoals();
    } catch {
      setGoalError("Network error while creating goal.");
    } finally {
      setGoalSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="LIFE OS"
        title="Goals"
        description="Long-term visions, quarterly milestones, and nested execution rollups."
        actions={
          <>
            <Button
              type="button"
              variant="default"
              size="sm"
              onClick={() => {
                setAreaError(null);
                setNewAreaOpen(true);
              }}
              className="font-mono text-xs"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              New Area
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setGoalError(null);
                setGoalAreaId(areaFilter);
                setGoalHorizon(
                  horizonFilter === "all" ? "long" : horizonFilter,
                );
                setNewGoalOpen(true);
              }}
              className="bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              New Goal
            </Button>
          </>
        }
      />

      {/* Horizon Tabs */}
      <div className="space-y-3">
        <div
          role="tablist"
          aria-label="Goal horizon filter"
          onKeyDown={(e) =>
            handleTabListKeyDown(
              e,
              HORIZON_TABS.map((t) => t.value),
              horizonFilter,
              setHorizonFilter,
            )
          }
          className="no-scrollbar flex items-center gap-1 overflow-x-auto border-b border-line"
        >
          {HORIZON_TABS.map((tab) => {
            const selected = horizonFilter === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => setHorizonFilter(tab.value)}
                className={cn(
                  "life-os-tab shrink-0 cursor-pointer px-3.5 py-2.5 font-mono text-xs tracking-wider uppercase transition-colors focus-visible:outline-2 focus-visible:outline-ink",
                  selected ? "font-bold text-ink" : "text-mute hover:text-ink",
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* LifeArea Pills */}
        <div
          className="flex flex-wrap items-center gap-2"
          aria-label="Life area filters"
        >
          <button
            type="button"
            onClick={() => setAreaFilter("")}
            aria-pressed={areaFilter === ""}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ink",
              areaFilter === ""
                ? "border-line-strong bg-ink/10 font-bold text-ink"
                : "border-line bg-surface/60 text-mute hover:text-ink",
            )}
          >
            All Areas
          </button>

          {areas.map((area) => {
            const theme = getAreaColorTheme(area.colorToken);
            const active = areaFilter === area.id;
            return (
              <button
                key={area.id}
                type="button"
                onClick={() => setAreaFilter(active ? "" : area.id)}
                aria-pressed={active}
                style={active ? theme.activePillStyle : undefined}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1 font-mono text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ink",
                  !active &&
                    "border-line bg-surface/60 text-ink-soft hover:border-ink/40",
                )}
              >
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={theme.dotStyle}
                  aria-hidden="true"
                />
                <span>{area.name}</span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => {
              setAreaError(null);
              setNewAreaOpen(true);
            }}
            className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-dashed border-line px-3 py-1 font-mono text-xs text-mute transition-colors hover:border-ink/40 hover:text-ink focus-visible:outline-2 focus-visible:outline-ink"
          >
            <Plus className="size-3" aria-hidden="true" />
            New Area
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-danger/45 bg-danger/10 px-4 py-3 text-xs text-danger"
        >
          {error}
        </div>
      )}

      {/* Goal Hierarchy Cards */}
      {loading ? (
        <div className="space-y-4">
          {[1, 2, 3].map((item) => (
            <div
              key={item}
              className="h-28 animate-pulse rounded-xl border border-line bg-surface/60 motion-reduce:animate-none"
            />
          ))}
        </div>
      ) : goals.length === 0 ? (
        <section className="space-y-3 rounded-xl border border-dashed border-line bg-surface/50 p-8 text-center">
          <div className="mx-auto inline-flex size-10 items-center justify-center rounded-full border border-line-strong bg-ink/10 text-ink">
            <Target className="size-5" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h2 className="font-display text-xl font-bold text-ink uppercase">
              No goals in this view yet
            </h2>
            <p className="mx-auto max-w-md font-mono text-xs text-mute">
              Create a Life Area (Career, Wealth, Health) and add a Long-Term
              Vision or Short-Term Goal to start automatic rollup tracking.
            </p>
          </div>
          <div className="flex justify-center gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setGoalError(null);
                setNewGoalOpen(true);
              }}
              className="bg-cd-btn-bg font-mono font-bold text-bg hover:bg-white"
            >
              + New Goal
            </Button>
          </div>
        </section>
      ) : (
        <div className="space-y-4">
          {goals.map((goal) => (
            <GoalCardItem
              key={goal.id}
              goal={goal}
              expandedIds={expandedIds}
              onToggleExpand={handleToggleExpand}
              onSelectGoal={handleSelectGoal}
            />
          ))}
        </div>
      )}

      {/* Slide-Over Goal Inspector */}
      <GoalDetailDrawer
        goal={selectedGoal}
        areas={areas}
        allGoals={flatGoals}
        open={inspectorOpen && selectedGoal !== null}
        onClose={() => setInspectorOpen(false)}
        onSaved={loadGoals}
      />

      {/* New Area Modal */}
      <NativeOverlayDialog
        open={newAreaOpen}
        onClose={() => setNewAreaOpen(false)}
        title="New Life Area"
        eyebrow="LIFE OS"
        variant="modal"
        footer={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setNewAreaOpen(false)}
              className="font-mono text-xs"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="create-area-form"
              size="sm"
              disabled={areaSubmitting}
              className="bg-cd-btn-bg font-mono font-bold text-bg hover:bg-white"
            >
              {areaSubmitting ? "Creating..." : "Create Area"}
            </Button>
          </div>
        }
      >
        <form
          id="create-area-form"
          onSubmit={handleCreateArea}
          className="space-y-4"
        >
          {areaError && (
            <div
              role="alert"
              className="rounded-lg border border-danger/45 bg-danger/10 px-3 py-2 text-xs text-danger"
            >
              {areaError}
            </div>
          )}

          <div className="space-y-1">
            <label
              htmlFor="new-area-name"
              className="block font-mono text-3xs tracking-wider text-mute uppercase"
            >
              Area Name
            </label>
            <Input
              id="new-area-name"
              name="name"
              required
              autoFocus
              value={areaName}
              onChange={(e) => setAreaName(e.target.value)}
              placeholder="e.g. Career & AI, Wealth, Health"
            />
          </div>

          <fieldset className="space-y-2">
            <legend className="font-mono text-3xs tracking-wider text-mute uppercase">
              Accent Token
            </legend>
            <div className="grid grid-cols-3 gap-2">
              {LIFE_AREA_COLOR_TOKENS.map((token) => {
                const theme = getAreaColorTheme(token);
                const checked = areaColor === token;
                return (
                  <label
                    key={token}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 font-mono text-xs transition-colors",
                      checked
                        ? "border-line-strong bg-bg font-semibold text-ink"
                        : "border-line bg-bg/40 text-mute hover:text-ink",
                    )}
                  >
                    <input
                      type="radio"
                      name="colorToken"
                      value={token}
                      checked={checked}
                      onChange={() => setAreaColor(token)}
                      className="sr-only"
                    />
                    <span
                      className="size-2.5 shrink-0 rounded-full"
                      style={theme.dotStyle}
                      aria-hidden="true"
                    />
                    <span>{theme.label}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          <div className="space-y-1">
            <label
              htmlFor="new-area-icon"
              className="block font-mono text-3xs tracking-wider text-mute uppercase"
            >
              Icon Key
            </label>
            <select
              id="new-area-icon"
              name="icon"
              value={areaIcon}
              onChange={(e) => setAreaIcon(e.target.value)}
              className="jarvis-select h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink"
            >
              {LIFE_AREA_ICON_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="new-area-description"
              className="block font-mono text-3xs tracking-wider text-mute uppercase"
            >
              Description
            </label>
            <Textarea
              id="new-area-description"
              name="description"
              rows={2}
              value={areaDescription}
              onChange={(e) => setAreaDescription(e.target.value)}
              placeholder="Optional scope for this life pillar"
              className="min-h-16 text-xs"
            />
          </div>
        </form>
      </NativeOverlayDialog>

      {/* New Goal Modal */}
      <NativeOverlayDialog
        open={newGoalOpen}
        onClose={() => setNewGoalOpen(false)}
        title="New Goal"
        eyebrow="LIFE OS"
        variant="modal"
        footer={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setNewGoalOpen(false)}
              className="font-mono text-xs"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="create-goal-form"
              size="sm"
              disabled={goalSubmitting}
              className="bg-cd-btn-bg font-mono font-bold text-bg hover:bg-white"
            >
              {goalSubmitting ? "Creating..." : "Create Goal"}
            </Button>
          </div>
        }
      >
        <form
          id="create-goal-form"
          onSubmit={handleCreateGoal}
          className="space-y-3.5"
        >
          {goalError && (
            <div
              role="alert"
              className="rounded-lg border border-danger/45 bg-danger/10 px-3 py-2 text-xs text-danger"
            >
              {goalError}
            </div>
          )}

          <div className="space-y-1">
            <label
              htmlFor="new-goal-title"
              className="block font-mono text-3xs tracking-wider text-mute uppercase"
            >
              Goal Title
            </label>
            <Input
              id="new-goal-title"
              name="title"
              required
              autoFocus
              value={goalTitle}
              onChange={(e) => setGoalTitle(e.target.value)}
              placeholder="e.g. Reach Staff AI Engineer role in Bengaluru"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor="new-goal-horizon"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Horizon
              </label>
              <select
                id="new-goal-horizon"
                name="horizon"
                value={goalHorizon}
                onChange={(e) => setGoalHorizon(e.target.value as GoalHorizon)}
                className="jarvis-select h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink"
              >
                {GOAL_HORIZONS.map((h) => (
                  <option key={h} value={h}>
                    {HORIZON_LABELS[h]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="new-goal-type"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Goal Type
              </label>
              <select
                id="new-goal-type"
                name="goalType"
                value={goalType}
                onChange={(e) => setGoalType(e.target.value)}
                className="jarvis-select h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink"
              >
                {GOAL_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {GOAL_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor="new-goal-area"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Life Area
              </label>
              <select
                id="new-goal-area"
                name="areaId"
                value={goalAreaId}
                onChange={(e) => setGoalAreaId(e.target.value)}
                className="jarvis-select h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink"
              >
                <option value="">Unassigned</option>
                {areas.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="new-goal-parent"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Parent Goal
              </label>
              <select
                id="new-goal-parent"
                name="parentGoalId"
                value={goalParentId}
                onChange={(e) => setGoalParentId(e.target.value)}
                className="jarvis-select h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink"
              >
                <option value="">Top-Level (No Parent)</option>
                {flatGoals.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div className="space-y-1">
              <label
                htmlFor="new-goal-current"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Current
              </label>
              <Input
                id="new-goal-current"
                type="number"
                step="any"
                value={goalCurrent}
                onChange={(e) => setGoalCurrent(e.target.value)}
                placeholder="0"
                className="font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="new-goal-target"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Target
              </label>
              <Input
                id="new-goal-target"
                type="number"
                step="any"
                value={goalTarget}
                onChange={(e) => setGoalTarget(e.target.value)}
                placeholder="100"
                className="font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="new-goal-unit"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Unit
              </label>
              <Input
                id="new-goal-unit"
                value={goalUnit}
                onChange={(e) => setGoalUnit(e.target.value)}
                placeholder="INR / %"
                className="font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="new-goal-date"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Deadline
              </label>
              <input
                id="new-goal-date"
                type="date"
                value={goalDate}
                onChange={(e) => setGoalDate(e.target.value)}
                className="h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink focus-visible:outline-2 focus-visible:outline-ink"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="new-goal-note"
              className="block font-mono text-3xs tracking-wider text-mute uppercase"
            >
              Notes
            </label>
            <Textarea
              id="new-goal-note"
              rows={2}
              value={goalNote}
              onChange={(e) => setGoalNote(e.target.value)}
              placeholder="Optional target context..."
              className="min-h-16 text-xs"
            />
          </div>
        </form>
      </NativeOverlayDialog>
    </div>
  );
}
