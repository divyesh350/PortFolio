import { writeRecord } from "./records";
import { useState } from "react";
import { Task } from "./life-os-model";

import type { useLifeData } from "./use-life-data";
export function useTasks({
  setNotice,
  fetchData,
}: Pick<ReturnType<typeof useLifeData>, "setNotice" | "fetchData">) {
  // Quick-add form states
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskDescription, setNewTaskDescription] = useState("");
  const [newTaskDueDate, setNewTaskDueDate] = useState("");
  const [newTaskProject, setNewTaskProject] = useState("");
  const [newTaskGoal, setNewTaskGoal] = useState("");
  const [newTaskPriority, setNewTaskPriority] = useState("medium");

  // --- Tasks ---
  const createTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    const res = await writeRecord(setNotice, "/api/life-os/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: newTaskTitle.trim(),
        description: newTaskDescription.trim() || undefined,
        priority: newTaskPriority,
        status: "pending",
        dueDate: newTaskDueDate || undefined,
        workspaceProjectId: newTaskProject || undefined,
        goalId: newTaskGoal || undefined,
      }),
    });
    if (res.ok) {
      setNewTaskTitle("");
      setNewTaskDescription("");
      setNewTaskDueDate("");
      setNewTaskProject("");
      setNewTaskGoal("");
      setNotice({ tone: "ok", text: "Task created." });
      await fetchData("tasks");
    } else {
      setNotice({ tone: "bad", text: "Failed to create task." });
    }
  };

  const updateTask = async (
    task: Task,
    field: keyof Task,
    value: string | number | boolean | null,
  ) => {
    const res = await writeRecord(setNotice, `/api/life-os/tasks/${task.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    });
    if (res.ok) await fetchData("tasks");
  };

  const deleteTask = async (id: string) => {
    const res = await writeRecord(setNotice, `/api/life-os/tasks/${id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Task deleted." });
      await fetchData("tasks", "goals");
    }
  };
  return {
    createTask,
    newTaskTitle,
    setNewTaskTitle,
    newTaskDescription,
    setNewTaskDescription,
    newTaskDueDate,
    setNewTaskDueDate,
    newTaskPriority,
    setNewTaskPriority,
    newTaskProject,
    setNewTaskProject,
    newTaskGoal,
    setNewTaskGoal,
    updateTask,
    deleteTask,
  };
}
