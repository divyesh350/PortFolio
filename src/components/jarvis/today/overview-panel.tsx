import { cn } from "@/lib/cn";
import Link from "next/link";
import { DailyBrief } from "./today-model";
import type { TodayWorkspace } from "./use-today-workspace";
import { SwarmPanel } from "@/components/jarvis/shared/swarm-panel";
import ExecutionPanel from "./execution-panel";
import { FocusList } from "./workspace";
export default function OverviewPanel({
  backgroundVersion,
  swarmVersion,
  mobilePane,
  pulse,
  proactiveItems,
  clocks,
  taskPct,
  habitPct,
  budgetPct,
  memPct,
  memCount,
  snapshot,
  dailyPlan,
}: TodayWorkspace) {
  return (
    <>
      <aside
        className={cn(
          "absolute inset-y-4 left-4 z-20 w-66 flex-col gap-2.5 overflow-y-auto",
          mobilePane === "left"
            ? "top-36 right-4 bottom-28 flex w-auto lg:inset-y-4 lg:right-auto lg:w-66"
            : "hidden lg:flex",
        )}
      >
        <ExecutionPanel version={backgroundVersion} />
        <SwarmPanel version={swarmVersion} compact />
        {/* Micro Apps */}
        <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          <div className="mb-1.5 font-mono text-3xs tracking-label text-cd-muted uppercase">
            Micro apps
          </div>
          <div className="divide-y divide-cd-line/70 text-xs">
            {[
              {
                href: "/career",
                name: "Career",
                hint: "Job Scout",
              },
              { href: "/brain", name: "Second Brain", hint: "memory graph" },
              {
                href: "/life-os",
                name: "Life OS",
                hint: "tasks & goals",
              },
              {
                href: "/obsidian",
                name: "Obsidian Vault",
                hint: `${pulse?.memory.indexedNotes ?? 0} notes`,
              },
              {
                href: "/browser",
                name: "Browser Dock",
                hint: "live CDP",
              },
            ].map((app) => (
              <Link
                key={app.href}
                href={app.href}
                className="flex items-center justify-between py-1.5 text-cd-text no-underline transition-colors hover:text-white"
              >
                <span>{app.name}</span>
                <span className="font-mono text-3xs text-cd-muted uppercase">
                  {app.hint}
                </span>
              </Link>
            ))}
          </div>
        </section>

        {/* Proactive Feed & Nudges */}
        {proactiveItems.length > 0 ? (
          <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
            <div className="mb-1.5 flex items-center justify-between font-mono text-3xs tracking-label text-cd-muted uppercase">
              <span>Proactive feed</span>
              <Link
                href="/settings"
                className="text-cd-faint no-underline hover:text-cd-text"
              >
                Prefs
              </Link>
            </div>
            <div className="space-y-1.5">
              {proactiveItems.slice(0, 3).map((item) => (
                <Link
                  key={item.id}
                  href={item.actionHref || "/life-os"}
                  className="block rounded-lg border border-cd-line bg-cd-bg/60 px-2.5 py-1.5 text-2xs no-underline transition-colors hover:border-cd-text"
                >
                  <div className="truncate font-semibold text-cd-text">
                    {item.title}
                  </div>
                  <div className="truncate text-cd-muted">{item.body}</div>
                </Link>
              ))}
            </div>
          </section>
        ) : null}

        {/* Calendar · Clocks */}
        <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          <div className="font-mono text-3xs tracking-label text-cd-muted uppercase">
            Calendar · clocks
          </div>
          <div
            className="mt-1 font-mono text-2xl font-semibold tracking-tight text-cd-text"
            suppressHydrationWarning
          >
            {clocks.ist}
          </div>
          <div className="font-mono text-3xs tracking-wider text-cd-muted uppercase">
            IST · Bengaluru
          </div>
          <div className="mt-2.5 grid grid-cols-2 gap-2 border-t border-cd-line/70 pt-2">
            {[
              ["PT", clocks.pt],
              ["ET", clocks.et],
            ].map(([label, val]) => (
              <div key={label}>
                <div className="font-mono text-3xs text-cd-faint uppercase">
                  {label}
                </div>
                <div
                  className="font-mono text-xs font-semibold text-cd-text"
                  suppressHydrationWarning
                >
                  {val}
                </div>
              </div>
            ))}
          </div>
        </section>

        <FocusList />
        {/* Today Pulse */}
        <section className="rounded-xl border border-cd-line bg-cd-surface/80 p-3 backdrop-blur-md">
          <div className="mb-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
            Daily progress
          </div>
          <div className="space-y-2">
            {[
              {
                label: "Tasks",
                pct: taskPct,
                value: `${pulse?.tasks.completed ?? 0}/${pulse?.tasks.total ?? 0}`,
              },
              {
                label: "Habits",
                pct: habitPct,
                value: `${pulse?.habits.completed ?? 0}/${pulse?.habits.total ?? 0}`,
              },
              {
                label: "Budget",
                pct: budgetPct,
                value: pulse?.budget.limitPaise ? `${budgetPct}%` : "—",
              },
              {
                label: "Memory",
                pct: memPct,
                value: `${memCount}`,
              },
            ].map((bar) => (
              <div
                key={bar.label}
                className="grid grid-cols-[54px_1fr_42px] items-center gap-2"
              >
                <span className="font-mono text-3xs text-cd-muted uppercase">
                  {bar.label}
                </span>
                <div className="h-1 overflow-hidden rounded-full bg-cd-line">
                  <div
                    className="h-full bg-cd-text transition-all duration-300"
                    style={{ width: `${bar.pct}%` }}
                  />
                </div>
                <span className="text-right font-mono text-2xs text-cd-text">
                  {bar.value}
                </span>
              </div>
            ))}
          </div>
          {pulse && (
            <p className="ja-budget">
              {(pulse.budget.spentPaise / 100).toLocaleString("en-IN", {
                style: "currency",
                currency: "INR",
              })}{" "}
              spent
            </p>
          )}
          {snapshot && <DailyBrief snapshot={snapshot} plan={dailyPlan} />}
        </section>
      </aside>
    </>
  );
}
