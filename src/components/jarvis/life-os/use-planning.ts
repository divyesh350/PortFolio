import { writeRecord } from "./records";
import { useState } from "react";
import { Area, Goal, Project } from "./life-os-model";

import type { useLifeData } from "./use-life-data";
export function usePlanning({
  setNotice,
  fetchData,
}: Pick<ReturnType<typeof useLifeData>, "setNotice" | "fetchData">) {
  const [newGoalTitle, setNewGoalTitle] = useState("");
  const [newGoalTarget, setNewGoalTarget] = useState("10");
  const [newGoalKind, setNewGoalKind] = useState("personal");
  const [newGoalHorizon, setNewGoalHorizon] = useState("short");
  const [newGoalType, setNewGoalType] = useState("numeric");
  const [newGoalUnit, setNewGoalUnit] = useState("");
  const [newGoalArea, setNewGoalArea] = useState("");
  const [newProjectTitle, setNewProjectTitle] = useState("");
  const [newProjectSummary, setNewProjectSummary] = useState("");
  const [newProjectStatus, setNewProjectStatus] = useState("active");
  const [newProjectPriority, setNewProjectPriority] = useState("medium");
  const [newProjectArea, setNewProjectArea] = useState("");
  const [newProjectGoal, setNewProjectGoal] = useState("");
  const [newAreaSlug, setNewAreaSlug] = useState("");
  const [newAreaName, setNewAreaName] = useState("");
  const [newAreaIcon, setNewAreaIcon] = useState("compass");
  const [newAreaColor, setNewAreaColor] = useState("gold");
  const [newAreaDescription, setNewAreaDescription] = useState("");

  // ==================== CRUD Operations ====================

  // --- Areas ---
  const createArea = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAreaSlug.trim() || !newAreaName.trim()) return;
    const res = await writeRecord(setNotice, "/api/life-os/areas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slug: newAreaSlug.trim(),
        name: newAreaName.trim(),
        icon: newAreaIcon,
        colorToken: newAreaColor,
        description: newAreaDescription.trim() || undefined,
      }),
    });
    if (res.ok) {
      setNewAreaSlug("");
      setNewAreaName("");
      setNewAreaDescription("");
      setNotice({ tone: "ok", text: "Area created." });
      await fetchData("areas");
    } else {
      setNotice({ tone: "bad", text: "Failed to create area." });
    }
  };

  const updateArea = async (
    area: Area,
    field: keyof Area,
    value: string | number | boolean,
  ) => {
    const res = await writeRecord(setNotice, `/api/life-os/areas/${area.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    });
    if (res.ok) await fetchData("areas");
  };

  const deleteArea = async (id: string) => {
    const res = await writeRecord(setNotice, `/api/life-os/areas/${id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Area deleted." });
      await fetchData("areas", "projects", "goals");
    }
  };

  // --- Goals ---
  const createGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGoalTitle.trim()) return;
    const target = Number(newGoalTarget) || 10;
    const res = await writeRecord(setNotice, "/api/life-os/goals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: newGoalTitle.trim(),
        kind: newGoalKind,
        target,
        current: 0,
        unit: newGoalUnit || undefined,
        horizon: newGoalHorizon,
        goalType: newGoalType,
        areaId: newGoalArea || undefined,
      }),
    });
    if (res.ok) {
      setNewGoalTitle("");
      setNewGoalTarget("10");
      setNewGoalUnit("");
      setNotice({ tone: "ok", text: "Goal added." });
      await fetchData("goals");
    }
  };

  const updateGoal = async (
    goal: Goal,
    field: keyof Goal,
    value: string | number | boolean | null,
  ) => {
    const res = await writeRecord(setNotice, `/api/life-os/goals/${goal.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    });
    if (res.ok) await fetchData("goals");
  };

  const deleteGoal = async (id: string) => {
    const res = await writeRecord(setNotice, `/api/life-os/goals/${id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Goal deleted." });
      await fetchData("goals", "projects", "tasks");
    }
  };

  const stepGoalProgress = async (goal: Goal) => {
    const current = (goal.current ?? 0) + 1;
    await updateGoal(goal, "current", current);
    if (goal.target && current >= goal.target) {
      await updateGoal(goal, "status", "completed");
    }
  };

  // --- Projects ---
  const createProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjectTitle.trim()) return;
    const res = await writeRecord(setNotice, "/api/life-os/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: newProjectTitle.trim(),
        summary: newProjectSummary.trim() || undefined,
        status: newProjectStatus,
        priority: newProjectPriority,
        areaId: newProjectArea || undefined,
        goalId: newProjectGoal || undefined,
      }),
    });
    if (res.ok) {
      setNewProjectTitle("");
      setNewProjectSummary("");
      setNotice({ tone: "ok", text: "Project added." });
      await fetchData("projects");
    }
  };

  const updateProject = async (
    project: Project,
    field: keyof Project,
    value: string | number | boolean | null,
  ) => {
    const res = await writeRecord(
      setNotice,
      `/api/life-os/projects/${project.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: value }),
      },
    );
    if (res.ok) await fetchData("projects");
  };

  const deleteProject = async (id: string) => {
    const res = await writeRecord(setNotice, `/api/life-os/projects/${id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Project deleted." });
      await fetchData("projects", "tasks");
    }
  };
  return {
    createArea,
    newAreaSlug,
    setNewAreaSlug,
    newAreaName,
    setNewAreaName,
    newAreaIcon,
    setNewAreaIcon,
    newAreaColor,
    setNewAreaColor,
    updateArea,
    deleteArea,
    createGoal,
    newGoalTitle,
    setNewGoalTitle,
    newGoalTarget,
    setNewGoalTarget,
    newGoalUnit,
    setNewGoalUnit,
    newGoalKind,
    setNewGoalKind,
    newGoalHorizon,
    setNewGoalHorizon,
    newGoalType,
    setNewGoalType,
    newGoalArea,
    setNewGoalArea,
    stepGoalProgress,
    updateGoal,
    deleteGoal,
    createProject,
    newProjectTitle,
    setNewProjectTitle,
    newProjectSummary,
    setNewProjectSummary,
    newProjectStatus,
    setNewProjectStatus,
    newProjectPriority,
    setNewProjectPriority,
    newProjectArea,
    setNewProjectArea,
    newProjectGoal,
    setNewProjectGoal,
    updateProject,
    deleteProject,
  };
}
