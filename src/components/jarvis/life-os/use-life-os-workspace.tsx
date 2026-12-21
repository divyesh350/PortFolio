import { type StatStripItem } from "@/components/ui/stat-strip";

import { useFinance } from "./use-finance";
import { useHabits } from "./use-habits";
import { useLifeData } from "./use-life-data";
import { usePlanning } from "./use-planning";
import { useReminders } from "./use-reminders";
import { useTasks } from "./use-tasks";
export function useLifeOsWorkspace() {
  const lifeData = useLifeData();
  const planning = usePlanning(lifeData);
  const tasks = useTasks(lifeData);
  const habits = useHabits(lifeData);
  const finance = useFinance(lifeData);
  const reminders = useReminders(lifeData);
  const openTasks = lifeData.tasks.filter(
    (t) => t.status !== "completed",
  ).length;

  const completedTasks = lifeData.tasks.length - openTasks;

  const totalSpentRupees = lifeData.entries
    .filter((e) => e.type === "expense")
    .reduce((s, e) => s + (e.amountPaise ? e.amountPaise / 100 : e.amount), 0);

  const totalIncomeRupees = lifeData.entries
    .filter((e) => e.type === "income")
    .reduce((s, e) => s + (e.amountPaise ? e.amountPaise / 100 : e.amount), 0);

  const stats: StatStripItem[] = [
    {
      id: "tasks",
      label: "Tasks",
      value: `${completedTasks}/${lifeData.tasks.length}`,
      sublabel: `${openTasks} open`,
      tone: openTasks === 0 && lifeData.tasks.length > 0 ? "ok" : "default",
    },
    {
      id: "habits",
      label: "Habits",
      value: lifeData.habits.filter((h) => h.isActive).length,
      sublabel: `${lifeData.habits.length} defined`,
    },
    {
      id: "goals",
      label: "Goals",
      value: lifeData.goals.filter((g) => g.status === "active").length,
      sublabel: `${lifeData.projects.length} projects`,
    },
    {
      id: "finance",
      label: "Net",
      value: `₹${(totalIncomeRupees - totalSpentRupees).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`,
      sublabel: `Income: ₹${totalIncomeRupees.toLocaleString("en-IN")} · Expense: ₹${totalSpentRupees.toLocaleString("en-IN")}`,
    },
  ];

  // ==================== Render ====================

  return {
    ...lifeData,
    ...planning,
    ...tasks,
    ...habits,
    ...finance,
    ...reminders,
    stats,
    openTasks,
    completedTasks,
    totalSpentRupees,
    totalIncomeRupees,
  };
}
export type LifeOsWorkspace = ReturnType<typeof useLifeOsWorkspace>;
