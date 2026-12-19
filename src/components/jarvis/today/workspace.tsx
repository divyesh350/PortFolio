"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import {
  Brain,
  BriefcaseBusiness,
  Globe,
  Layers,
  Library,
  MessageCircle,
  NotebookPen,
  Settings2,
} from "lucide-react";

const apps = [
  ["/chat", "Chat", MessageCircle],
  ["/browser", "Browser", Globe],
  ["/career", "Career", BriefcaseBusiness],
  ["/skills", "Skills", Layers],
  ["/artifacts", "Artifacts", Library],
  ["/obsidian", "Vault", NotebookPen],
  ["/brain", "Brain", Brain],
  ["/settings", "Settings", Settings2],
] as const;

export function AppOrbit() {
  return (
    <nav aria-label="Application orbit" className="ja-orbit">
      {apps.map(([href, name, Icon], index) => {
        const angle = ((index + 0.5) * Math.PI) / 4;
        return (
          <Link
            key={href}
            href={href}
            aria-label={name}
            style={{
              left: 50 + 50 * Math.cos(angle) + "%",
              top: 50 + 50 * Math.sin(angle) + "%",
            }}
          >
            <Icon size={16} aria-hidden="true" />
            <span>{name}</span>
          </Link>
        );
      })}
    </nav>
  );
}

type Row = {
  id: string;
  title: string;
  status: string;
  dueDate?: string | null;
  progressPct?: number;
};
type Job = { id: string; status: string };
export function FocusList() {
  const [rows, setRows] = useState<{
    tasks: Row[] | null;
    goals: Row[] | null;
    jobs: Job[] | null;
  }>();
  useEffect(() => {
    const ctrl = new AbortController();
    async function read(url: string) {
      try {
        const res = await fetch(url, {
          cache: "no-store",
          signal: ctrl.signal,
        });
        return res.ok ? await res.json() : null;
      } catch {
        return null;
      }
    }
    async function load() {
      if (document.hidden) return;
      const [tasks, goals, career] = await Promise.all([
        read("/api/life-os/tasks"),
        read("/api/life-os/goals/tree"),
        read("/api/browser/jobs"),
      ]);
      if (!ctrl.signal.aborted)
        setRows({
          tasks: Array.isArray(tasks) ? tasks : null,
          goals: Array.isArray(goals?.flatGoals) ? goals.flatGoals : null,
          jobs: Array.isArray(career?.jobs) ? career.jobs : null,
        });
    }
    void load();
    const id = setInterval(load, 60000);
    window.addEventListener("focus", load);
    return () => {
      ctrl.abort();
      clearInterval(id);
      window.removeEventListener("focus", load);
    };
  }, []);
  const tasks = rows?.tasks
    ?.filter((t) => !["completed", "cancelled", "archived"].includes(t.status))
    .sort((a, b) => (a.dueDate || "z").localeCompare(b.dueDate || "z"))
    .slice(0, 3);
  const goals = rows?.goals?.filter((g) => g.status === "active").slice(0, 2);
  return (
    <section className="ja-focus">
      <h2>
        Priority list <Link href="/life-os">Life OS ↗</Link>
      </h2>
      {tasks?.length ? (
        tasks.map((t) => (
          <Link href="/life-os" key={t.id}>
            <span>{t.title}</span>
            <small>
              {t.dueDate
                ? new Date(t.dueDate).toLocaleDateString("en-IN", {
                    day: "numeric",
                    month: "short",
                    timeZone: "Asia/Kolkata",
                  })
                : "No date"}
            </small>
          </Link>
        ))
      ) : (
        <p>
          {!rows ? "Loading…" : tasks ? "No open tasks" : "Tasks unavailable"}
        </p>
      )}
      <h2>Active goals</h2>
      {goals?.length ? (
        goals.map((g) => (
          <Link href="/life-os" key={g.id}>
            <span>{g.title}</span>
            <small>
              {g.progressPct != null
                ? Math.round(g.progressPct) + "%"
                : "Active"}
            </small>
          </Link>
        ))
      ) : (
        <p>
          {!rows ? "Loading…" : goals ? "No active goals" : "Goals unavailable"}
        </p>
      )}
      <h2>
        Career <Link href="/career">Open ↗</Link>
      </h2>
      <p>
        {rows?.jobs
          ? rows.jobs.filter((j) => j.status === "drafting").length +
            " drafts · " +
            rows.jobs.filter((j) => j.status === "interview").length +
            " interviews in recent jobs"
          : rows
            ? "Tracker unavailable"
            : "Loading…"}
      </p>
    </section>
  );
}
