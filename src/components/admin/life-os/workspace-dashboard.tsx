/**
 * @file workspace-dashboard.tsx
 * @description Interactive client dashboard for `/admin/workspace` (Life OS Projects & Tasks Pro).
 *              Renders Active WorkspaceProject cards at top, New Project modal & Project drawer,
 *              and a 3-view Task Manager (Today Focus, 4-column Kanban with 1-click moves,
 *              and Grouped List with IME-safe Enter quick-add per group) plus Task Detail Drawer.
 *
 * @responsibilities
 * - Fetch hydrated WorkspaceProjects, JarvisTasks (with subtasks), Goals, and Areas.
 * - Filter tasks by active project selection without mutating public CMS Project rows.
 * - Support 1-click status moves across Backlog, To Do, In Progress, and Done (zero DnD libs).
 * - Create tasks under exact group attributes when pressing Enter in Grouped List.
 * - Edit tasks and check/add/delete subtasks in TaskDetailDrawer.
 *
 * @dependencies
 * - react: useCallback, useEffect, useMemo, useState
 * - lucide-react: ArrowLeft, ArrowRight, Calendar, Check, Clock, FolderKanban, ListChecks, Plus, Settings2, Target
 * - src/components/admin/page-header.tsx
 * - src/components/admin/life-os/*
 * - src/components/ui/*
 * - src/lib/ist-format.ts
 * - src/server/jarvis/life-os/progress-engine.ts: getIstCalendarDayKey
 *
 * @usedBy
 * - src/app/admin/(dashboard)/workspace/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  Clock,
  FolderKanban,
  ListChecks,
  Plus,
  RefreshCw,
  Settings2,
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
  WORKSPACE_PROJECT_PRIORITIES,
  WORKSPACE_PROJECT_STATUSES,
  type NormalizedTaskStatus,
} from "@/server/jarvis/life-os/life-os-schemas";
import type {
  HydratedGoalSummary,
  HydratedWorkspaceProject,
  HydratedWorkspaceTask,
} from "@/server/jarvis/life-os/life-os-service";
import { getIstCalendarDayKey } from "@/server/jarvis/life-os/progress-engine";
import {
  formatEstimatedMinutes,
  getAreaColorTheme,
  PRIORITY_META,
  PROJECT_STATUS_META,
  TASK_STATUS_BADGES,
  TASK_STATUS_COLUMNS,
} from "./life-os-tokens";
import { NativeOverlayDialog } from "./native-dialog";
import { ProjectDetailDrawer } from "./project-detail-drawer";
import { TaskDetailDrawer } from "./task-detail-drawer";

type WorkspaceView = "today" | "kanban" | "list";
type ListGroupBy = "project" | "goal" | "priority" | "dueDate";

interface TaskGroupBucket {
  key: string;
  label: string;
  tasks: HydratedWorkspaceTask[];
  createDefaults: {
    workspaceProjectId?: string | null;
    goalId?: string | null;
    priority?: string;
    dueDate?: string | null;
  };
}

function getAdjacentStatus(
  status: NormalizedTaskStatus,
  dir: "prev" | "next",
): { status: NormalizedTaskStatus; label: string } | null {
  const idx = TASK_STATUS_COLUMNS.findIndex((c) => c.status === status);
  if (idx === -1) return null;
  const targetIdx = dir === "prev" ? idx - 1 : idx + 1;
  const col = TASK_STATUS_COLUMNS[targetIdx];
  return col ? { status: col.status, label: col.shortLabel } : null;
}

function addDaysToIstKey(dayKey: string, deltaDays: number): string {
  const [y, m, d] = dayKey.split("-").map((n) => Number.parseInt(n, 10));
  const date = new Date(Date.UTC(y!, m! - 1, d! + deltaDays));
  const yy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

async function fetchWorkspaceSnapshot(signal?: AbortSignal): Promise<{
  projects?: HydratedWorkspaceProject[];
  tasks?: HydratedWorkspaceTask[];
  goals?: HydratedGoalSummary[];
  areas?: LifeAreaRecord[];
  error?: string;
}> {
  const [projRes, taskRes, goalRes, areaRes] = await Promise.all([
    fetch("/api/admin/life-os/projects", { cache: "no-store", signal }),
    fetch("/api/admin/life-os/tasks", { cache: "no-store", signal }),
    fetch("/api/admin/life-os/goals", { cache: "no-store", signal }),
    fetch("/api/admin/life-os/areas", { cache: "no-store", signal }),
  ]);

  if (!projRes.ok || !taskRes.ok) {
    return { error: "Failed to load workspace data." };
  }

  const projJson = (await projRes.json()) as {
    projects?: HydratedWorkspaceProject[];
  };
  const taskJson = (await taskRes.json()) as {
    tasks?: HydratedWorkspaceTask[];
  };
  const goalJson = goalRes.ok
    ? ((await goalRes.json()) as { flatGoals?: HydratedGoalSummary[] })
    : { flatGoals: [] };
  const areaJson = areaRes.ok
    ? ((await areaRes.json()) as { areas?: LifeAreaRecord[] })
    : { areas: [] };

  return {
    projects: projJson.projects ?? [],
    tasks: taskJson.tasks ?? [],
    goals: goalJson.flatGoals ?? [],
    areas: areaJson.areas ?? [],
  };
}

export function WorkspaceDashboard() {
  const [projects, setProjects] = useState<HydratedWorkspaceProject[]>([]);
  const [tasks, setTasks] = useState<HydratedWorkspaceTask[]>([]);
  const [goals, setGoals] = useState<HydratedGoalSummary[]>([]);
  const [areas, setAreas] = useState<LifeAreaRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showAllProjects, setShowAllProjects] = useState(false);
  const [selectedProjectFilterId, setSelectedProjectFilterId] = useState<
    string | null
  >(null);

  const [activeView, setActiveView] = useState<WorkspaceView>("kanban");
  const [groupBy, setGroupBy] = useState<ListGroupBy>("project");

  // Drawers
  const [inspectedProjectId, setInspectedProjectId] = useState<string | null>(
    null,
  );
  const [projectDrawerOpen, setProjectDrawerOpen] = useState(false);

  const [inspectedTaskId, setInspectedTaskId] = useState<string | null>(null);
  const [taskDrawerOpen, setTaskDrawerOpen] = useState(false);

  // Grouped List inline add inputs keyed by bucket key
  const [groupDrafts, setGroupDrafts] = useState<Record<string, string>>({});
  const [mutatingTaskId, setMutatingTaskId] = useState<string | null>(null);
  const [syncingGoogleTasks, setSyncingGoogleTasks] = useState(false);
  const [googleSyncBanner, setGoogleSyncBanner] = useState<string | null>(null);

  // New Project Modal
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [projTitle, setProjTitle] = useState("");
  const [projSummary, setProjSummary] = useState("");
  const [projStatus, setProjStatus] = useState("active");
  const [projPriority, setProjPriority] = useState("medium");
  const [projDate, setProjDate] = useState("");
  const [projAreaId, setProjAreaId] = useState("");
  const [projGoalId, setProjGoalId] = useState("");
  const [projSubmitting, setProjSubmitting] = useState(false);
  const [projError, setProjError] = useState<string | null>(null);

  // New Task Modal
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDesc, setTaskDesc] = useState("");
  const [taskStatus, setTaskStatus] = useState<NormalizedTaskStatus>("todo");
  const [taskPriority, setTaskPriority] = useState("medium");
  const [taskDueDate, setTaskDueDate] = useState("");
  const [taskEstimate, setTaskEstimate] = useState("");
  const [taskProjectId, setTaskProjectId] = useState("");
  const [taskGoalId, setTaskGoalId] = useState("");
  const [taskSubmitting, setTaskSubmitting] = useState(false);
  const [taskError, setTaskError] = useState<string | null>(null);

  const applyWorkspaceSnapshot = useCallback(
    (data: Awaited<ReturnType<typeof fetchWorkspaceSnapshot>>) => {
      if (data.error) {
        setError(data.error);
        return;
      }
      setError(null);
      setProjects(data.projects ?? []);
      setTasks(data.tasks ?? []);
      setGoals(data.goals ?? []);
      setAreas(data.areas ?? []);
    },
    [],
  );

  const loadWorkspace = useCallback(async () => {
    try {
      const data = await fetchWorkspaceSnapshot();
      applyWorkspaceSnapshot(data);
    } catch {
      setError("Network error while loading workspace.");
    } finally {
      setLoading(false);
    }
  }, [applyWorkspaceSnapshot]);

  useEffect(() => {
    const controller = new AbortController();
    fetchWorkspaceSnapshot(controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        applyWorkspaceSnapshot(data);
        setLoading(false);
      })
      .catch((err) => {
        if (
          controller.signal.aborted ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          return;
        }
        setError("Network error while loading workspace.");
        setLoading(false);
      });
    return () => controller.abort();
  }, [applyWorkspaceSnapshot]);

  const visibleProjects = useMemo(() => {
    if (showAllProjects) return projects;
    return projects.filter(
      (p) =>
        p.status === "active" ||
        p.status === "planning" ||
        p.id === selectedProjectFilterId,
    );
  }, [projects, showAllProjects, selectedProjectFilterId]);

  const filteredTasks = useMemo(() => {
    if (!selectedProjectFilterId) return tasks;
    return tasks.filter(
      (t) => t.workspaceProjectId === selectedProjectFilterId,
    );
  }, [tasks, selectedProjectFilterId]);

  const selectedProjectFilter = useMemo(
    () => projects.find((p) => p.id === selectedProjectFilterId) ?? null,
    [projects, selectedProjectFilterId],
  );

  const inspectedProject = useMemo(
    () => projects.find((p) => p.id === inspectedProjectId) ?? null,
    [projects, inspectedProjectId],
  );

  const inspectedProjectTasks = useMemo(() => {
    if (!inspectedProjectId) return [];
    return tasks.filter((t) => t.workspaceProjectId === inspectedProjectId);
  }, [tasks, inspectedProjectId]);

  const inspectedTask = useMemo(
    () => tasks.find((t) => t.id === inspectedTaskId) ?? null,
    [tasks, inspectedTaskId],
  );

  // Today Focus computation in IST
  const todayIstKey = useMemo(() => getIstCalendarDayKey(new Date()) ?? "", []);

  const todayBuckets = useMemo(() => {
    const activeTasks = filteredTasks.filter((t) => t.status !== "completed");
    const overdue: HydratedWorkspaceTask[] = [];
    const dueToday: HydratedWorkspaceTask[] = [];
    const highPriority: HydratedWorkspaceTask[] = [];

    for (const task of activeTasks) {
      const dueKey = getIstCalendarDayKey(task.dueDate);
      if (dueKey && todayIstKey && dueKey < todayIstKey) {
        overdue.push(task);
      } else if (dueKey && todayIstKey && dueKey === todayIstKey) {
        dueToday.push(task);
      } else if (task.priority === "high" || task.priority === "urgent") {
        highPriority.push(task);
      }
    }

    const combined = [...overdue, ...dueToday, ...highPriority];
    const totalEstimatedMinutes = combined.reduce(
      (sum, t) => sum + (t.estimatedMinutes ?? 0),
      0,
    );

    return {
      overdue,
      dueToday,
      highPriority,
      totalCount: combined.length,
      totalEstimatedMinutes,
    };
  }, [filteredTasks, todayIstKey]);

  // Grouped List buckets
  const groupedListBuckets = useMemo<TaskGroupBucket[]>(() => {
    if (groupBy === "project") {
      const buckets: TaskGroupBucket[] = projects.map((proj) => ({
        key: `proj:${proj.id}`,
        label: proj.title,
        tasks: filteredTasks.filter((t) => t.workspaceProjectId === proj.id),
        createDefaults: {
          workspaceProjectId: proj.id,
          goalId: proj.goalId,
        },
      }));
      const unassigned = filteredTasks.filter((t) => !t.workspaceProjectId);
      if (!selectedProjectFilterId) {
        buckets.push({
          key: "proj:none",
          label: "Inbox / Unassigned Project",
          tasks: unassigned,
          createDefaults: { workspaceProjectId: null },
        });
      }
      return buckets;
    }

    if (groupBy === "goal") {
      const buckets: TaskGroupBucket[] = goals.map((goal) => ({
        key: `goal:${goal.id}`,
        label: goal.title,
        tasks: filteredTasks.filter((t) => t.goalId === goal.id),
        createDefaults: {
          goalId: goal.id,
          workspaceProjectId: selectedProjectFilterId,
        },
      }));
      buckets.push({
        key: "goal:none",
        label: "No Linked Goal",
        tasks: filteredTasks.filter((t) => !t.goalId),
        createDefaults: {
          goalId: null,
          workspaceProjectId: selectedProjectFilterId,
        },
      });
      return buckets;
    }

    if (groupBy === "priority") {
      const ordered = ["urgent", "high", "medium", "low"] as const;
      return ordered.map((p) => ({
        key: `prio:${p}`,
        label: `${PRIORITY_META[p]?.label ?? p} Priority`,
        tasks: filteredTasks.filter((t) => t.priority === p),
        createDefaults: {
          priority: p,
          workspaceProjectId: selectedProjectFilterId,
        },
      }));
    }

    // Group by Due Date (Overdue, Today, Upcoming, No Due Date)
    const tomorrowKey = todayIstKey ? addDaysToIstKey(todayIstKey, 1) : "";
    const overdueTasks: HydratedWorkspaceTask[] = [];
    const todayTasks: HydratedWorkspaceTask[] = [];
    const upcomingTasks: HydratedWorkspaceTask[] = [];
    const unscheduledTasks: HydratedWorkspaceTask[] = [];

    for (const task of filteredTasks) {
      const key = getIstCalendarDayKey(task.dueDate);
      if (!key) {
        unscheduledTasks.push(task);
      } else if (todayIstKey && key < todayIstKey) {
        overdueTasks.push(task);
      } else if (todayIstKey && key === todayIstKey) {
        todayTasks.push(task);
      } else {
        upcomingTasks.push(task);
      }
    }

    return [
      {
        key: "due:overdue",
        label: "Overdue",
        tasks: overdueTasks,
        createDefaults: {
          dueDate: todayIstKey || null,
          workspaceProjectId: selectedProjectFilterId,
        },
      },
      {
        key: "due:today",
        label: "Due Today",
        tasks: todayTasks,
        createDefaults: {
          dueDate: todayIstKey || null,
          workspaceProjectId: selectedProjectFilterId,
        },
      },
      {
        key: "due:upcoming",
        label: "Upcoming",
        tasks: upcomingTasks,
        createDefaults: {
          dueDate: tomorrowKey || null,
          workspaceProjectId: selectedProjectFilterId,
        },
      },
      {
        key: "due:none",
        label: "No Due Date",
        tasks: unscheduledTasks,
        createDefaults: {
          dueDate: null,
          workspaceProjectId: selectedProjectFilterId,
        },
      },
    ];
  }, [
    groupBy,
    projects,
    goals,
    filteredTasks,
    selectedProjectFilterId,
    todayIstKey,
  ]);

  const handleMoveTaskStatus = async (
    taskId: string,
    nextStatus: NormalizedTaskStatus,
  ) => {
    setMutatingTaskId(taskId);
    setError(null);
    // Optimistic state update for snappy board moves
    setTasks((prev) =>
      prev.map((t) => (t.id === taskId ? { ...t, status: nextStatus } : t)),
    );

    try {
      const res = await fetch(`/api/admin/life-os/tasks/${taskId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) {
        setError("Failed to update task status.");
      }
      await loadWorkspace();
    } catch {
      setError("Network error while updating task status.");
      await loadWorkspace();
    } finally {
      setMutatingTaskId(null);
    }
  };

  const handleGroupQuickAdd = async (
    bucket: TaskGroupBucket,
    e?: React.FormEvent,
  ) => {
    e?.preventDefault();
    const draft = (groupDrafts[bucket.key] ?? "").trim();
    if (!draft) return;

    setGroupDrafts((prev) => ({ ...prev, [bucket.key]: "" }));
    setError(null);

    try {
      const res = await fetch("/api/admin/life-os/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: draft,
          status: "todo",
          priority: bucket.createDefaults.priority ?? "medium",
          dueDate: bucket.createDefaults.dueDate ?? null,
          workspaceProjectId: bucket.createDefaults.workspaceProjectId ?? null,
          goalId: bucket.createDefaults.goalId ?? null,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        setError(body.error || "Could not create task.");
        return;
      }
      await loadWorkspace();
    } catch {
      setError("Network error while creating task.");
    }
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projTitle.trim()) {
      setProjError("Project title is required.");
      return;
    }

    setProjSubmitting(true);
    setProjError(null);

    try {
      const res = await fetch("/api/admin/life-os/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: projTitle.trim(),
          summary: projSummary.trim() || null,
          status: projStatus,
          priority: projPriority,
          targetDate: projDate.trim() || null,
          areaId: projAreaId || null,
          goalId: projGoalId || null,
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!res.ok) {
        setProjError(payload.error || "Failed to create project.");
        setProjSubmitting(false);
        return;
      }

      setProjTitle("");
      setProjSummary("");
      setProjStatus("active");
      setProjPriority("medium");
      setProjDate("");
      setProjAreaId("");
      setProjGoalId("");
      setNewProjectOpen(false);
      await loadWorkspace();
    } catch {
      setProjError("Network error while creating project.");
    } finally {
      setProjSubmitting(false);
    }
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskTitle.trim()) {
      setTaskError("Task title is required.");
      return;
    }

    let parsedEstimate: number | null = null;
    if (taskEstimate.trim() !== "") {
      parsedEstimate = Number.parseInt(taskEstimate.trim(), 10);
      if (
        !Number.isFinite(parsedEstimate) ||
        parsedEstimate < 1 ||
        parsedEstimate > 1440
      ) {
        setTaskError("Estimate must be between 1 and 1440 minutes.");
        return;
      }
    }

    setTaskSubmitting(true);
    setTaskError(null);

    try {
      const res = await fetch("/api/admin/life-os/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: taskTitle.trim(),
          description: taskDesc.trim() || null,
          status: taskStatus,
          priority: taskPriority,
          dueDate: taskDueDate.trim() || null,
          estimatedMinutes: parsedEstimate,
          workspaceProjectId: taskProjectId || null,
          goalId: taskGoalId || null,
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!res.ok) {
        setTaskError(payload.error || "Failed to create task.");
        setTaskSubmitting(false);
        return;
      }

      setTaskTitle("");
      setTaskDesc("");
      setTaskStatus("todo");
      setTaskPriority("medium");
      setTaskDueDate("");
      setTaskEstimate("");
      setNewTaskOpen(false);
      await loadWorkspace();
    } catch {
      setTaskError("Network error while creating task.");
    } finally {
      setTaskSubmitting(false);
    }
  };

  const openTaskInspector = (task: HydratedWorkspaceTask) => {
    setInspectedTaskId(task.id);
    setTaskDrawerOpen(true);
  };

  const handleSyncGoogleTasks = async () => {
    setSyncingGoogleTasks(true);
    setGoogleSyncBanner(null);
    try {
      const res = await fetch("/api/admin/life-os/tasks/sync", {
        method: "POST",
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        connected?: boolean;
        pushed?: number;
        pulled?: number;
        created?: number;
        updated?: number;
        error?: string;
      };
      if (!res.ok) {
        setGoogleSyncBanner(json.error || "Google Tasks sync failed.");
        return;
      }
      if (json.connected === false) {
        setGoogleSyncBanner(
          "Google Workspace is not connected yet. Link Google in /admin/settings.",
        );
        return;
      }
      await loadWorkspace();
      setGoogleSyncBanner(
        `Google Tasks synced (pushed ${json.pushed ?? 0}, pulled ${json.pulled ?? 0}, new ${json.created ?? 0}, updated ${json.updated ?? 0}).`,
      );
    } catch {
      setGoogleSyncBanner("Network error during Google Tasks sync.");
    } finally {
      setSyncingGoogleTasks(false);
    }
  };

  return (
    <div className="space-y-7">
      <PageHeader
        eyebrow="LIFE OS"
        title="Workspace"
        description="Private execution studio: active projects, daily focus queue, board flow, and subtasks."
        actions={
          <>
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={syncingGoogleTasks}
              onClick={() => void handleSyncGoogleTasks()}
              className="border-line bg-surface font-mono text-xs text-ink"
            >
              <RefreshCw
                className={`size-3.5 ${syncingGoogleTasks ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              {syncingGoogleTasks ? "Syncing..." : "Sync Tasks Now"}
            </Button>
            <Button
              type="button"
              variant="default"
              size="sm"
              onClick={() => {
                setProjError(null);
                setNewProjectOpen(true);
              }}
              className="font-mono text-xs"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              New Project
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setTaskError(null);
                setTaskProjectId(selectedProjectFilterId ?? "");
                setNewTaskOpen(true);
              }}
              className="bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              New Task
            </Button>
          </>
        }
      />

      {googleSyncBanner && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-line-strong bg-surface/80 px-4 py-2.5 font-mono text-xs text-ink"
        >
          {googleSyncBanner}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-danger/45 bg-danger/10 px-4 py-3 text-xs text-danger"
        >
          {error}
        </div>
      )}

      {/* Top Strip: Active Workspace Projects */}
      <section aria-label="Workspace projects" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FolderKanban className="size-4 text-ink" aria-hidden="true" />
            <h2 className="font-display text-lg font-bold tracking-tight text-ink uppercase">
              Projects ({visibleProjects.length})
            </h2>
            {selectedProjectFilter && (
              <button
                type="button"
                onClick={() => setSelectedProjectFilterId(null)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-line-strong bg-ink/10 px-2.5 py-0.5 font-mono text-2xs text-ink hover:bg-white/10"
              >
                Filtered: {selectedProjectFilter.title} ×
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setShowAllProjects((v) => !v)}
            className="cursor-pointer font-mono text-xs text-mute hover:text-ink"
          >
            {showAllProjects ? "Show active only" : "Show all statuses"}
          </button>
        </div>

        {loading ? (
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="h-32 animate-pulse rounded-xl border border-line bg-surface/60 motion-reduce:animate-none"
              />
            ))}
          </div>
        ) : visibleProjects.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-line bg-surface/40 px-4 py-5">
            <p className="font-mono text-xs text-mute">
              No active workspace projects yet. Create one to group tasks under
              a goal.
            </p>
            <Button
              type="button"
              size="sm"
              variant="default"
              onClick={() => {
                setProjError(null);
                setNewProjectOpen(true);
              }}
              className="font-mono text-xs"
            >
              + New Project
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
            {visibleProjects.map((project) => {
              const isFiltered = selectedProjectFilterId === project.id;
              const areaTheme = getAreaColorTheme(project.area?.colorToken);
              const statusMeta =
                PROJECT_STATUS_META[project.status] ??
                PROJECT_STATUS_META.active!;
              const dueLabel = formatIstDate(project.targetDate);

              return (
                <article
                  key={project.id}
                  className={cn(
                    "space-y-3 rounded-xl border bg-surface/85 p-4 transition-colors",
                    isFiltered
                      ? "border-line-strong bg-surface"
                      : "border-line hover:border-ink/40",
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="size-2.5 shrink-0 rounded-full"
                        style={areaTheme.dotStyle}
                        aria-hidden="true"
                      />
                      <span className="truncate font-mono text-2xs text-mute">
                        {project.area?.name ?? "General"}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <Badge
                        className={cn("font-mono text-3xs", statusMeta.classes)}
                      >
                        {statusMeta.label}
                      </Badge>
                      <button
                        type="button"
                        onClick={() => {
                          setInspectedProjectId(project.id);
                          setProjectDrawerOpen(true);
                        }}
                        aria-label={`Inspect project ${project.title}`}
                        className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-line bg-bg/60 text-mute hover:border-ink/40 hover:text-ink focus-visible:outline-2 focus-visible:outline-ink"
                      >
                        <Settings2 className="size-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      setSelectedProjectFilterId((prev) =>
                        prev === project.id ? null : project.id,
                      )
                    }
                    className="block w-full cursor-pointer space-y-1 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-ink"
                  >
                    <h3 className="truncate font-display text-xl font-bold tracking-tight text-ink">
                      {project.title}
                    </h3>
                    {project.goal && (
                      <p className="inline-flex max-w-full items-center gap-1 truncate font-mono text-2xs text-arc">
                        <Target
                          className="size-3 shrink-0"
                          aria-hidden="true"
                        />
                        <span className="truncate">{project.goal.title}</span>
                      </p>
                    )}
                  </button>

                  <div className="space-y-1.5">
                    <progress
                      className="jarvis-progress h-1.5"
                      value={project.progressPct}
                      max={100}
                      aria-label={`${project.title} completion`}
                    />
                    <div className="flex items-center justify-between font-mono text-2xs text-mute tabular-nums">
                      <span>
                        {project.completedTaskCount}/{project.taskCount} done ·{" "}
                        {project.progressPct}%
                      </span>
                      <span>{dueLabel ?? "No due date"}</span>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Pro Task Manager */}
      <section aria-label="Task manager" className="space-y-4">
        <div className="flex flex-col gap-3 border-b border-line sm:flex-row sm:items-center sm:justify-between">
          <div
            role="tablist"
            aria-label="Workspace task views"
            onKeyDown={(e) =>
              handleTabListKeyDown(
                e,
                ["today", "kanban", "list"] as const,
                activeView,
                setActiveView,
              )
            }
            className="no-scrollbar flex items-center gap-1 overflow-x-auto"
          >
            {(
              [
                { id: "today", label: "Today" },
                { id: "kanban", label: "Kanban" },
                { id: "list", label: "Grouped List" },
              ] as const
            ).map((tab) => {
              const selected = activeView === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setActiveView(tab.id)}
                  className={cn(
                    "life-os-tab shrink-0 cursor-pointer px-3.5 py-2.5 font-mono text-xs tracking-wider uppercase transition-colors focus-visible:outline-2 focus-visible:outline-ink",
                    selected
                      ? "font-bold text-ink"
                      : "text-mute hover:text-ink",
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 pb-2 font-mono text-xs text-mute tabular-nums sm:pb-0">
            <span>{filteredTasks.length} tasks</span>
            {activeView === "today" && (
              <span className="inline-flex items-center gap-1 rounded-full border border-arc/35 bg-arc/10 px-2.5 py-0.5 text-2xs text-arc">
                <Clock className="size-3" aria-hidden="true" />
                {formatEstimatedMinutes(
                  todayBuckets.totalEstimatedMinutes,
                )}{" "}
                planned
              </span>
            )}
          </div>
        </div>

        {/* View 1: Today Focus */}
        {activeView === "today" && (
          <div className="space-y-5">
            {todayBuckets.totalCount === 0 ? (
              <div className="space-y-2 rounded-xl border border-dashed border-line bg-surface/40 p-8 text-center">
                <p className="font-display text-xl font-bold text-ink uppercase">
                  Clear Today Focus Queue
                </p>
                <p className="font-mono text-xs text-mute">
                  No overdue, due-today, or high-priority tasks pending.
                </p>
              </div>
            ) : (
              (
                [
                  {
                    key: "overdue",
                    title: "Overdue",
                    items: todayBuckets.overdue,
                    accent: "text-danger",
                  },
                  {
                    key: "due-today",
                    title: "Due Today",
                    items: todayBuckets.dueToday,
                    accent: "text-ink",
                  },
                  {
                    key: "high-prio",
                    title: "High & Urgent Priority",
                    items: todayBuckets.highPriority,
                    accent: "text-ink",
                  },
                ] as const
              )
                .filter((section) => section.items.length > 0)
                .map((section) => (
                  <div key={section.key} className="space-y-2">
                    <h3
                      className={cn(
                        "font-mono text-xs font-bold tracking-wider uppercase",
                        section.accent,
                      )}
                    >
                      {section.title} ({section.items.length})
                    </h3>
                    <div className="space-y-2">
                      {section.items.map((task) => {
                        const prioMeta =
                          PRIORITY_META[task.priority] ?? PRIORITY_META.medium!;
                        const dueLabel = formatIstDate(task.dueDate);
                        return (
                          <div
                            key={task.id}
                            className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface/80 px-3.5 py-2.5 transition-colors hover:border-ink/40"
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-3">
                              <input
                                type="checkbox"
                                checked={task.status === "completed"}
                                disabled={mutatingTaskId === task.id}
                                onChange={() =>
                                  handleMoveTaskStatus(
                                    task.id,
                                    task.status === "completed"
                                      ? "todo"
                                      : "completed",
                                  )
                                }
                                aria-label={`Complete task ${task.title}`}
                                className="size-4 shrink-0 cursor-pointer rounded-sm border-line accent-ink"
                              />
                              <button
                                type="button"
                                onClick={() => openTaskInspector(task)}
                                className="min-w-0 flex-1 cursor-pointer rounded-sm text-left focus-visible:outline-2 focus-visible:outline-ink"
                              >
                                <span className="block truncate text-sm font-medium text-ink">
                                  {task.title}
                                </span>
                                <span className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-2xs text-mute">
                                  {task.project && (
                                    <span className="text-ink">
                                      {task.project.title}
                                    </span>
                                  )}
                                  {task.goal && (
                                    <span className="text-arc">
                                      {task.goal.title}
                                    </span>
                                  )}
                                  {dueLabel && <span>Due {dueLabel}</span>}
                                  {task.estimatedMinutes && (
                                    <span>
                                      {formatEstimatedMinutes(
                                        task.estimatedMinutes,
                                      )}
                                    </span>
                                  )}
                                  {task.subtaskCount > 0 && (
                                    <span>
                                      {task.completedSubtaskCount}/
                                      {task.subtaskCount} subtasks
                                    </span>
                                  )}
                                </span>
                              </button>
                            </div>

                            <Badge
                              className={cn(
                                "shrink-0 font-mono text-3xs",
                                prioMeta.classes,
                              )}
                            >
                              {prioMeta.label}
                            </Badge>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))
            )}
          </div>
        )}

        {/* View 2: 4-Column Kanban Board (1-click moves, zero DnD lib) */}
        {activeView === "kanban" && (
          <div className="grid grid-cols-1 items-start gap-3.5 md:grid-cols-2 xl:grid-cols-4">
            {TASK_STATUS_COLUMNS.map((col) => {
              const colTasks = filteredTasks.filter(
                (t) => t.status === col.status,
              );
              const badgeMeta = TASK_STATUS_BADGES[col.status];

              return (
                <section
                  key={col.status}
                  aria-label={`${col.label} column`}
                  className="min-h-48 space-y-2.5 rounded-xl border border-line bg-surface/55 p-3"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-line/60 pb-1">
                    <Badge
                      className={cn(
                        "font-mono text-3xs uppercase",
                        badgeMeta.classes,
                      )}
                    >
                      {col.label}
                    </Badge>
                    <span className="font-mono text-2xs text-mute tabular-nums">
                      {colTasks.length}
                    </span>
                  </div>

                  {colTasks.length === 0 ? (
                    <p className="py-6 text-center font-mono text-2xs text-mute">
                      Empty
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {colTasks.map((task) => {
                        const prev = getAdjacentStatus(task.status, "prev");
                        const next = getAdjacentStatus(task.status, "next");
                        const prioMeta =
                          PRIORITY_META[task.priority] ?? PRIORITY_META.medium!;
                        const dueLabel = formatIstDate(task.dueDate);

                        return (
                          <article
                            key={task.id}
                            className="space-y-2.5 rounded-lg border border-line bg-bg/75 p-3 transition-colors hover:border-ink/40"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => openTaskInspector(task)}
                                className="min-w-0 flex-1 cursor-pointer rounded-sm text-left focus-visible:outline-2 focus-visible:outline-ink"
                              >
                                <h4
                                  className={cn(
                                    "text-xs/snug font-medium",
                                    task.status === "completed"
                                      ? "text-mute line-through"
                                      : "text-ink",
                                  )}
                                >
                                  {task.title}
                                </h4>
                              </button>

                              <button
                                type="button"
                                disabled={mutatingTaskId === task.id}
                                onClick={() =>
                                  handleMoveTaskStatus(
                                    task.id,
                                    task.status === "completed"
                                      ? "todo"
                                      : "completed",
                                  )
                                }
                                aria-label={
                                  task.status === "completed"
                                    ? `Reopen ${task.title}`
                                    : `Complete ${task.title}`
                                }
                                className={cn(
                                  "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm border transition-colors",
                                  task.status === "completed"
                                    ? "border-emerald/50 bg-emerald/15 text-emerald"
                                    : "border-line text-mute hover:border-ink/40 hover:text-ink",
                                )}
                              >
                                <Check
                                  className="size-3.5"
                                  aria-hidden="true"
                                />
                              </button>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 font-mono text-3xs">
                              <Badge
                                className={cn(
                                  "px-1.5 py-0 text-3xs",
                                  prioMeta.classes,
                                )}
                              >
                                {prioMeta.label}
                              </Badge>
                              {task.project && (
                                <span className="max-w-32 truncate rounded-sm border border-line-strong bg-ink/10 px-1.5 py-0.5 text-ink">
                                  {task.project.title}
                                </span>
                              )}
                              {task.goal && (
                                <span className="max-w-32 truncate rounded-sm border border-arc/30 bg-arc/10 px-1.5 py-0.5 text-arc">
                                  {task.goal.title}
                                </span>
                              )}
                            </div>

                            {(dueLabel ||
                              task.estimatedMinutes ||
                              task.subtaskCount > 0) && (
                              <div className="flex flex-wrap items-center gap-2.5 font-mono text-3xs text-mute tabular-nums">
                                {dueLabel && (
                                  <span className="inline-flex items-center gap-1">
                                    <Calendar
                                      className="size-2.5"
                                      aria-hidden="true"
                                    />
                                    {dueLabel}
                                  </span>
                                )}
                                {task.estimatedMinutes && (
                                  <span>
                                    {formatEstimatedMinutes(
                                      task.estimatedMinutes,
                                    )}
                                  </span>
                                )}
                                {task.subtaskCount > 0 && (
                                  <span className="inline-flex items-center gap-1">
                                    <ListChecks
                                      className="size-2.5"
                                      aria-hidden="true"
                                    />
                                    {task.completedSubtaskCount}/
                                    {task.subtaskCount}
                                  </span>
                                )}
                              </div>
                            )}

                            {/* 1-Click Status Step Controls */}
                            <div className="flex items-center justify-between gap-1.5 border-t border-line/50 pt-1">
                              {prev ? (
                                <button
                                  type="button"
                                  disabled={mutatingTaskId === task.id}
                                  onClick={() =>
                                    handleMoveTaskStatus(task.id, prev.status)
                                  }
                                  aria-label={`Move ${task.title} to ${prev.label}`}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-sm border border-line bg-surface px-2 py-1 font-mono text-3xs text-mute hover:border-ink/40 hover:text-ink"
                                >
                                  <ArrowLeft
                                    className="size-2.5"
                                    aria-hidden="true"
                                  />
                                  {prev.label}
                                </button>
                              ) : (
                                <span />
                              )}

                              {next && (
                                <button
                                  type="button"
                                  disabled={mutatingTaskId === task.id}
                                  onClick={() =>
                                    handleMoveTaskStatus(task.id, next.status)
                                  }
                                  aria-label={`Move ${task.title} to ${next.label}`}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-sm border border-line bg-surface px-2 py-1 font-mono text-3xs text-ink-soft hover:border-ink/40 hover:text-ink"
                                >
                                  {next.label}
                                  <ArrowRight
                                    className="size-2.5"
                                    aria-hidden="true"
                                  />
                                </button>
                              )}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}

        {/* View 3: Grouped List with Inline Enter Quick-Add */}
        {activeView === "list" && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-2xs tracking-wider text-mute uppercase">
                Group by:
              </span>
              {(
                [
                  { id: "project", label: "Project" },
                  { id: "goal", label: "Goal" },
                  { id: "priority", label: "Priority" },
                  { id: "dueDate", label: "Due Date" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setGroupBy(opt.id)}
                  aria-pressed={groupBy === opt.id}
                  className={cn(
                    "cursor-pointer rounded-full border px-3 py-1 font-mono text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ink",
                    groupBy === opt.id
                      ? "border-line-strong bg-ink/10 font-bold text-ink"
                      : "border-line bg-surface/60 text-mute hover:text-ink",
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="space-y-4">
              {groupedListBuckets.map((bucket) => (
                <section
                  key={bucket.key}
                  className="space-y-3 rounded-xl border border-line bg-surface/75 p-4"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-line/60 pb-2">
                    <h3 className="font-display text-lg font-bold tracking-tight text-ink uppercase">
                      {bucket.label}
                    </h3>
                    <span className="font-mono text-xs text-mute tabular-nums">
                      {bucket.tasks.length}
                    </span>
                  </div>

                  {bucket.tasks.length > 0 && (
                    <div className="space-y-1.5">
                      {bucket.tasks.map((task) => {
                        const statusBadge = TASK_STATUS_BADGES[task.status];
                        const prioMeta =
                          PRIORITY_META[task.priority] ?? PRIORITY_META.medium!;
                        const dueLabel = formatIstDate(task.dueDate);

                        return (
                          <div
                            key={task.id}
                            className="flex items-center justify-between gap-3 rounded-lg border border-line bg-bg/55 px-3 py-2 transition-colors hover:border-ink/40"
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2.5">
                              <input
                                type="checkbox"
                                checked={task.status === "completed"}
                                disabled={mutatingTaskId === task.id}
                                onChange={() =>
                                  handleMoveTaskStatus(
                                    task.id,
                                    task.status === "completed"
                                      ? "todo"
                                      : "completed",
                                  )
                                }
                                aria-label={`Complete task ${task.title}`}
                                className="size-4 shrink-0 cursor-pointer rounded-sm border-line accent-ink"
                              />
                              <button
                                type="button"
                                onClick={() => openTaskInspector(task)}
                                className="min-w-0 flex-1 cursor-pointer rounded-sm text-left focus-visible:outline-2 focus-visible:outline-ink"
                              >
                                <span
                                  className={cn(
                                    "block truncate text-xs font-medium sm:text-sm",
                                    task.status === "completed"
                                      ? "text-mute line-through"
                                      : "text-ink",
                                  )}
                                >
                                  {task.title}
                                </span>
                              </button>
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              {dueLabel && (
                                <span className="hidden font-mono text-2xs text-mute tabular-nums sm:inline">
                                  {dueLabel}
                                </span>
                              )}
                              {task.subtaskCount > 0 && (
                                <span className="font-mono text-2xs text-mute tabular-nums">
                                  {task.completedSubtaskCount}/
                                  {task.subtaskCount}
                                </span>
                              )}
                              <Badge
                                className={cn(
                                  "font-mono text-3xs",
                                  prioMeta.classes,
                                )}
                              >
                                {prioMeta.label}
                              </Badge>
                              <Badge
                                className={cn(
                                  "font-mono text-3xs",
                                  statusBadge.classes,
                                )}
                              >
                                {statusBadge.label}
                              </Badge>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Inline Enter Quick-Add for this group */}
                  <form
                    onSubmit={(e) => handleGroupQuickAdd(bucket, e)}
                    className="flex gap-2 pt-1"
                  >
                    <label
                      htmlFor={`group-add-${bucket.key}`}
                      className="sr-only"
                    >
                      Add task in {bucket.label}
                    </label>
                    <Input
                      id={`group-add-${bucket.key}`}
                      value={groupDrafts[bucket.key] ?? ""}
                      onChange={(e) =>
                        setGroupDrafts((prev) => ({
                          ...prev,
                          [bucket.key]: e.target.value,
                        }))
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) {
                            return;
                          }
                          e.preventDefault();
                          void handleGroupQuickAdd(bucket);
                        }
                      }}
                      placeholder={`Add task in ${bucket.label} — press Enter`}
                      className="h-9 text-xs"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      variant="default"
                      disabled={!(groupDrafts[bucket.key] ?? "").trim()}
                      className="h-9 shrink-0 px-3 font-mono text-xs"
                    >
                      Add
                    </Button>
                  </form>
                </section>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Project Slide-Over Drawer */}
      <ProjectDetailDrawer
        project={inspectedProject}
        projectTasks={inspectedProjectTasks}
        areas={areas}
        goals={goals}
        open={projectDrawerOpen && inspectedProject !== null}
        onClose={() => setProjectDrawerOpen(false)}
        onUpdated={loadWorkspace}
      />

      {/* Task Slide-Over Drawer */}
      <TaskDetailDrawer
        task={inspectedTask}
        projects={projects}
        goals={goals}
        open={taskDrawerOpen && inspectedTask !== null}
        onClose={() => setTaskDrawerOpen(false)}
        onUpdated={loadWorkspace}
      />

      {/* New Project Modal */}
      <NativeOverlayDialog
        open={newProjectOpen}
        onClose={() => setNewProjectOpen(false)}
        title="New Workspace Project"
        eyebrow="WORKSPACE"
        variant="modal"
        footer={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setNewProjectOpen(false)}
              className="font-mono text-xs"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="create-project-form"
              size="sm"
              disabled={projSubmitting}
              className="bg-cd-btn-bg font-mono font-bold text-bg hover:bg-white"
            >
              {projSubmitting ? "Creating..." : "Create Project"}
            </Button>
          </div>
        }
      >
        <form
          id="create-project-form"
          onSubmit={handleCreateProject}
          className="space-y-3.5"
        >
          {projError && (
            <div
              role="alert"
              className="rounded-lg border border-danger/45 bg-danger/10 px-3 py-2 text-xs text-danger"
            >
              {projError}
            </div>
          )}

          <div className="space-y-1">
            <label
              htmlFor="new-proj-title"
              className="block font-mono text-3xs tracking-wider text-mute uppercase"
            >
              Project Title
            </label>
            <Input
              id="new-proj-title"
              required
              autoFocus
              value={projTitle}
              onChange={(e) => setProjTitle(e.target.value)}
              placeholder="e.g. Q4 System Design Sprint"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="new-proj-summary"
              className="block font-mono text-3xs tracking-wider text-mute uppercase"
            >
              Summary
            </label>
            <Textarea
              id="new-proj-summary"
              rows={2}
              value={projSummary}
              onChange={(e) => setProjSummary(e.target.value)}
              placeholder="Scope and deliverable..."
              className="min-h-16 text-xs"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <label
                htmlFor="new-proj-status"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Status
              </label>
              <select
                id="new-proj-status"
                value={projStatus}
                onChange={(e) => setProjStatus(e.target.value)}
                className="jarvis-select h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink"
              >
                {WORKSPACE_PROJECT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {PROJECT_STATUS_META[s]?.label ?? s}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="new-proj-priority"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Priority
              </label>
              <select
                id="new-proj-priority"
                value={projPriority}
                onChange={(e) => setProjPriority(e.target.value)}
                className="jarvis-select h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink"
              >
                {WORKSPACE_PROJECT_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_META[p]?.label ?? p}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="new-proj-date"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Due Date
              </label>
              <input
                id="new-proj-date"
                type="date"
                value={projDate}
                onChange={(e) => setProjDate(e.target.value)}
                className="h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink focus-visible:outline-2 focus-visible:outline-ink"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor="new-proj-area"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Life Area
              </label>
              <select
                id="new-proj-area"
                value={projAreaId}
                onChange={(e) => setProjAreaId(e.target.value)}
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
                htmlFor="new-proj-goal"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Parent Goal
              </label>
              <select
                id="new-proj-goal"
                value={projGoalId}
                onChange={(e) => setProjGoalId(e.target.value)}
                className="jarvis-select h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink"
              >
                <option value="">No Linked Goal</option>
                {goals.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </form>
      </NativeOverlayDialog>

      {/* New Task Modal */}
      <NativeOverlayDialog
        open={newTaskOpen}
        onClose={() => setNewTaskOpen(false)}
        title="New Task"
        eyebrow="WORKSPACE"
        variant="modal"
        footer={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setNewTaskOpen(false)}
              className="font-mono text-xs"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="create-task-form"
              size="sm"
              disabled={taskSubmitting}
              className="bg-cd-btn-bg font-mono font-bold text-bg hover:bg-white"
            >
              {taskSubmitting ? "Creating..." : "Create Task"}
            </Button>
          </div>
        }
      >
        <form
          id="create-task-form"
          onSubmit={handleCreateTask}
          className="space-y-3.5"
        >
          {taskError && (
            <div
              role="alert"
              className="rounded-lg border border-danger/45 bg-danger/10 px-3 py-2 text-xs text-danger"
            >
              {taskError}
            </div>
          )}

          <div className="space-y-1">
            <label
              htmlFor="new-ws-task-title"
              className="block font-mono text-3xs tracking-wider text-mute uppercase"
            >
              Task Title
            </label>
            <Input
              id="new-ws-task-title"
              required
              autoFocus
              value={taskTitle}
              onChange={(e) => setTaskTitle(e.target.value)}
              placeholder="e.g. Draft caching design doc"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="new-ws-task-desc"
              className="block font-mono text-3xs tracking-wider text-mute uppercase"
            >
              Description
            </label>
            <Textarea
              id="new-ws-task-desc"
              rows={2}
              value={taskDesc}
              onChange={(e) => setTaskDesc(e.target.value)}
              placeholder="Context or steps..."
              className="min-h-16 text-xs"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor="new-ws-task-status"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Column / Status
              </label>
              <select
                id="new-ws-task-status"
                value={taskStatus}
                onChange={(e) =>
                  setTaskStatus(e.target.value as NormalizedTaskStatus)
                }
                className="jarvis-select h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink"
              >
                {TASK_STATUS_COLUMNS.map((c) => (
                  <option key={c.status} value={c.status}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="new-ws-task-priority"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Priority
              </label>
              <select
                id="new-ws-task-priority"
                value={taskPriority}
                onChange={(e) => setTaskPriority(e.target.value)}
                className="jarvis-select h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink"
              >
                {WORKSPACE_PROJECT_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_META[p]?.label ?? p}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor="new-ws-task-date"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Due Date
              </label>
              <input
                id="new-ws-task-date"
                type="date"
                value={taskDueDate}
                onChange={(e) => setTaskDueDate(e.target.value)}
                className="h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink focus-visible:outline-2 focus-visible:outline-ink"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="new-ws-task-est"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Estimate (min)
              </label>
              <Input
                id="new-ws-task-est"
                type="number"
                min={1}
                max={1440}
                value={taskEstimate}
                onChange={(e) => setTaskEstimate(e.target.value)}
                placeholder="45"
                className="font-mono text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor="new-ws-task-proj"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Workspace Project
              </label>
              <select
                id="new-ws-task-proj"
                value={taskProjectId}
                onChange={(e) => setTaskProjectId(e.target.value)}
                className="jarvis-select h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink"
              >
                <option value="">No Project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="new-ws-task-goal"
                className="block font-mono text-3xs tracking-wider text-mute uppercase"
              >
                Linked Goal
              </label>
              <select
                id="new-ws-task-goal"
                value={taskGoalId}
                onChange={(e) => setTaskGoalId(e.target.value)}
                className="jarvis-select h-10 w-full rounded-md border border-line bg-surface px-2.5 font-mono text-xs text-ink"
              >
                <option value="">No Linked Goal</option>
                {goals.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </form>
      </NativeOverlayDialog>
    </div>
  );
}
