/**
 * @file page.tsx
 * @description JARVIS Life OS Dashboard.
 */

"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";

interface Goal {
  id: string;
  title: string;
  kind: string;
  target: number | null;
  current: number | null;
  horizon: string;
  status: string;
}

interface Project {
  id: string;
  title: string;
  status: string;
  priority: string;
}

interface Habit {
  id: string;
  name: string;
  cadence: string;
  isActive: boolean;
}

interface Task {
  id: string;
  title: string;
  status: string;
  priority: string;
}

export default function LifeOsPage() {
  const [goals, setGoals] = useState<Goal[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [habits, setHabits] = useState<Habit[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<
    "goals" | "projects" | "habits" | "tasks" | "finance"
  >("goals");

  const fetchData = useCallback(async () => {
    try {
      const [goalsRes, projectsRes, habitsRes, tasksRes] = await Promise.all([
        fetch("/api/life-os/goals"),
        fetch("/api/life-os/projects"),
        fetch("/api/life-os/habits"),
        fetch("/api/life-os/tasks"),
      ]);
      if (goalsRes.ok) setGoals(await goalsRes.json());
      if (projectsRes.ok) setProjects(await projectsRes.json());
      if (habitsRes.ok) setHabits(await habitsRes.json());
      if (tasksRes.ok) setTasks(await tasksRes.json());
    } catch (error) {
      console.error("Failed to fetch Life OS data:", error);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await fetchData();
    })();
  }, [fetchData]);

  const getStatusColor = (status: string) => {
    switch (status) {
      case "active":
        return "bg-green-900/30 text-green-400";
      case "completed":
        return "bg-blue-900/30 text-blue-400";
      case "pending":
        return "bg-yellow-900/30 text-yellow-400";
      default:
        return "bg-gray-700 text-gray-400";
    }
  };

  const getPriorityColor = (priority: string) => {
    switch (priority) {
      case "high":
        return "bg-red-900/30 text-red-400";
      case "medium":
        return "bg-yellow-900/30 text-yellow-400";
      case "low":
        return "bg-green-900/30 text-green-400";
      default:
        return "bg-gray-700 text-gray-400";
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-gray-950 text-gray-100">
      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-gray-800 bg-gray-900/80 backdrop-blur-sm">
        <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-16 items-center justify-between">
            <div className="flex items-center gap-4">
              <Link href="/chat" className="text-xl font-bold text-white">
                JARVIS
              </Link>
              <nav className="hidden items-center gap-6 text-sm md:flex">
                <Link href="/chat" className="text-gray-400 hover:text-white">
                  Chat
                </Link>
                <Link href="/skills" className="text-gray-400 hover:text-white">
                  Skills
                </Link>
                <Link
                  href="/artifacts"
                  className="text-gray-400 hover:text-white"
                >
                  Artifacts
                </Link>
                <Link href="/life-os" className="font-medium text-emerald-400">
                  Life OS
                </Link>
                <Link
                  href="/obsidian"
                  className="text-gray-400 hover:text-white"
                >
                  Obsidian
                </Link>
                <Link
                  href="/browser"
                  className="text-gray-400 hover:text-white"
                >
                  Browser
                </Link>
                <Link
                  href="/recruiter"
                  className="text-gray-400 hover:text-white"
                >
                  Recruiter
                </Link>
                <Link
                  href="/settings"
                  className="text-gray-400 hover:text-white"
                >
                  Settings
                </Link>
              </nav>
            </div>
            <form action="/api/auth/logout" method="POST">
              <button
                type="submit"
                className="text-sm text-gray-400 hover:text-white"
              >
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8">
        <div className="mb-8">
          <h1 className="text-3xl font-bold text-white">Life OS</h1>
          <p className="mt-1 text-gray-400">
            Goals, Projects, Habits, Tasks & Finance
          </p>
        </div>

        <Tabs
          value={activeTab}
          onValueChange={(v) =>
            setActiveTab(
              v as "goals" | "projects" | "habits" | "tasks" | "finance",
            )
          }
        >
          <TabsList className="mb-6 grid w-full grid-cols-5">
            <TabsTrigger value="goals">Goals</TabsTrigger>
            <TabsTrigger value="projects">Projects</TabsTrigger>
            <TabsTrigger value="habits">Habits</TabsTrigger>
            <TabsTrigger value="tasks">Tasks</TabsTrigger>
            <TabsTrigger value="finance">Finance</TabsTrigger>
          </TabsList>

          {/* Goals */}
          <TabsContent value="goals">
            <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900">
              {isLoading ? (
                <div className="p-8 text-center text-gray-400">Loading...</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="border-b border-gray-800 bg-gray-950">
                      <tr>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Title
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Kind
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Progress
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Horizon
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Status
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-800">
                      {goals.length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="px-6 py-12 text-center text-gray-400"
                          >
                            No goals yet.
                          </td>
                        </tr>
                      ) : (
                        goals.map((goal) => (
                          <tr key={goal.id} className="hover:bg-gray-950">
                            <td className="px-6 py-4 font-medium text-white">
                              {goal.title}
                            </td>
                            <td className="px-6 py-4 text-sm text-gray-300">
                              {goal.kind}
                            </td>
                            <td className="px-6 py-4">
                              {goal.target && goal.current !== null && (
                                <div className="h-2 w-32 overflow-hidden rounded-full bg-gray-800">
                                  <div
                                    className="h-full bg-emerald-500 transition-all"
                                    style={{
                                      width: `${Math.min(100, (goal.current / goal.target) * 100)}%`,
                                    }}
                                  />
                                </div>
                              )}
                              <span className="text-sm text-gray-400">
                                {goal.current !== null && goal.target
                                  ? `${goal.current}/${goal.target}`
                                  : "—"}
                              </span>
                            </td>
                            <td className="px-6 py-4 text-sm text-gray-300 capitalize">
                              {goal.horizon}
                            </td>
                            <td className="px-6 py-4">
                              <span
                                className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${getStatusColor(goal.status)}`}
                              >
                                {goal.status}
                              </span>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </TabsContent>

          {/* Projects */}
          <TabsContent value="projects">
            <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900">
              {isLoading ? (
                <div className="p-8 text-center text-gray-400">Loading...</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="border-b border-gray-800 bg-gray-950">
                      <tr>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Title
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Status
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Priority
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-800">
                      {projects.length === 0 ? (
                        <tr>
                          <td
                            colSpan={3}
                            className="px-6 py-12 text-center text-gray-400"
                          >
                            No projects yet.
                          </td>
                        </tr>
                      ) : (
                        projects.map((project) => (
                          <tr key={project.id} className="hover:bg-gray-950">
                            <td className="px-6 py-4 font-medium text-white">
                              {project.title}
                            </td>
                            <td className="px-6 py-4">
                              <span
                                className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${getStatusColor(project.status)}`}
                              >
                                {project.status}
                              </span>
                            </td>
                            <td className="px-6 py-4">
                              <span
                                className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${getPriorityColor(project.priority)}`}
                              >
                                {project.priority}
                              </span>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </TabsContent>

          {/* Habits */}
          <TabsContent value="habits">
            <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900">
              {isLoading ? (
                <div className="p-8 text-center text-gray-400">Loading...</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="border-b border-gray-800 bg-gray-950">
                      <tr>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Name
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Cadence
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Status
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-800">
                      {habits.length === 0 ? (
                        <tr>
                          <td
                            colSpan={3}
                            className="px-6 py-12 text-center text-gray-400"
                          >
                            No habits yet.
                          </td>
                        </tr>
                      ) : (
                        habits.map((habit) => (
                          <tr key={habit.id} className="hover:bg-gray-950">
                            <td className="px-6 py-4 font-medium text-white">
                              {habit.name}
                            </td>
                            <td className="px-6 py-4 text-sm text-gray-300">
                              {habit.cadence}
                            </td>
                            <td className="px-6 py-4">
                              <span
                                className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${habit.isActive ? "bg-green-900/30 text-green-400" : "bg-gray-700 text-gray-400"}`}
                              >
                                {habit.isActive ? "Active" : "Inactive"}
                              </span>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </TabsContent>

          {/* Tasks */}
          <TabsContent value="tasks">
            <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900">
              {isLoading ? (
                <div className="p-8 text-center text-gray-400">Loading...</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="border-b border-gray-800 bg-gray-950">
                      <tr>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Title
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Status
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-400 uppercase">
                          Priority
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-800">
                      {tasks.length === 0 ? (
                        <tr>
                          <td
                            colSpan={3}
                            className="px-6 py-12 text-center text-gray-400"
                          >
                            No tasks yet.
                          </td>
                        </tr>
                      ) : (
                        tasks.map((task) => (
                          <tr key={task.id} className="hover:bg-gray-950">
                            <td className="px-6 py-4 font-medium text-white">
                              {task.title}
                            </td>
                            <td className="px-6 py-4">
                              <span
                                className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${getStatusColor(task.status)}`}
                              >
                                {task.status}
                              </span>
                            </td>
                            <td className="px-6 py-4">
                              <span
                                className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${getPriorityColor(task.priority)}`}
                              >
                                {task.priority}
                              </span>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </TabsContent>

          {/* Finance */}
          <TabsContent value="finance">
            <div className="rounded-xl border border-gray-800 bg-gray-900 p-6">
              <h3 className="mb-4 text-lg font-semibold text-white">
                Finance Overview
              </h3>
              <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
                <div className="rounded-lg border border-gray-700 bg-gray-800 p-4">
                  <h4 className="mb-2 text-sm font-medium text-gray-400">
                    Budgets
                  </h4>
                  <p className="text-gray-500">
                    Configure budgets at /api/life-os/finance/budgets
                  </p>
                </div>
                <div className="rounded-lg border border-gray-700 bg-gray-800 p-4">
                  <h4 className="mb-2 text-sm font-medium text-gray-400">
                    Entries
                  </h4>
                  <p className="text-gray-500">
                    Track income/expenses at /api/life-os/finance/entries
                  </p>
                </div>
                <div className="rounded-lg border border-gray-700 bg-gray-800 p-4">
                  <h4 className="mb-2 text-sm font-medium text-gray-400">
                    Commitments
                  </h4>
                  <p className="text-gray-500">
                    Recurring payments at /api/life-os/finance/commitments
                  </p>
                </div>
              </div>
            </div>
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}
