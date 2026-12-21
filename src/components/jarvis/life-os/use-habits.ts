import { writeRecord } from "./records";
import { useState } from "react";
import { Habit } from "./life-os-model";

import type { useLifeData } from "./use-life-data";
export function useHabits({
  setNotice,
  fetchData,
}: Pick<ReturnType<typeof useLifeData>, "setNotice" | "fetchData">) {
  const [newHabitName, setNewHabitName] = useState("");
  const [newHabitDescription, setNewHabitDescription] = useState("");
  const [newHabitCadence, setNewHabitCadence] = useState("daily");
  const [newHabitTargetDays, setNewHabitTargetDays] = useState("7");
  const [newHabitTargetPerWeek, setNewHabitTargetPerWeek] = useState("7");

  // --- Habits ---
  const createHabit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newHabitName.trim()) return;
    const res = await writeRecord(setNotice, "/api/life-os/habits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newHabitName.trim(),
        description: newHabitDescription.trim() || undefined,
        cadence: newHabitCadence,
        targetDays: Number(newHabitTargetDays) || 7,
        targetPerWeek: Number(newHabitTargetPerWeek) || 7,
      }),
    });
    if (res.ok) {
      setNewHabitName("");
      setNewHabitDescription("");
      setNewHabitTargetDays("7");
      setNewHabitTargetPerWeek("7");
      setNotice({ tone: "ok", text: "Habit created." });
      await fetchData("habits");
    } else {
      setNotice({ tone: "bad", text: "Could not create habit." });
    }
  };

  const updateHabit = async (
    habit: Habit,
    field: keyof Habit,
    value: string | number | boolean | string[],
  ) => {
    const res = await writeRecord(
      setNotice,
      `/api/life-os/habits/${habit.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: value }),
      },
    );
    if (res.ok) await fetchData("habits");
  };

  const deleteHabit = async (id: string) => {
    const res = await writeRecord(setNotice, `/api/life-os/habits/${id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Habit deleted." });
      await fetchData("habits");
    }
  };

  const logHabitToday = async (habitId: string, name: string) => {
    const now = new Date();
    const istOffset = 5.5 * 60 * 60 * 1000;
    const istDate = new Date(now.getTime() + istOffset);
    const logDate = istDate.toISOString().split("T")[0];

    const res = await writeRecord(
      setNotice,
      `/api/life-os/habits/${habitId}/log`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ logDate, completed: true }),
      },
    );
    if (res.ok) {
      setNotice({ tone: "ok", text: `Checked in: ${name}` });
      await fetchData("habits");
    } else {
      setNotice({ tone: "bad", text: "Failed to log habit check-in." });
    }
  };
  return {
    createHabit,
    newHabitName,
    setNewHabitName,
    newHabitDescription,
    setNewHabitDescription,
    newHabitCadence,
    setNewHabitCadence,
    newHabitTargetDays,
    setNewHabitTargetDays,
    newHabitTargetPerWeek,
    setNewHabitTargetPerWeek,
    logHabitToday,
    updateHabit,
    deleteHabit,
  };
}
