"use client";

/**
 * @file theme-switcher.tsx
 * @description Light / Dark / System appearance segmented control plus
 *              Opaque accessibility mode toggle for `.jarvis-spatial`.
 */

import { Monitor, Moon, Sun } from "lucide-react";
import type { JarvisThemePref } from "@/lib/jarvis/shell-mode";
import { useShellUiStore } from "@/lib/jarvis/shell-ui-store";
import { cn } from "@/lib/cn";

const OPTIONS: { value: JarvisThemePref; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

export function SpatialThemeSwitcher({
  compact = false,
  className,
}: {
  compact?: boolean;
  className?: string;
}) {
  const themePref = useShellUiStore((s) => s.themePref);
  const setThemePref = useShellUiStore((s) => s.setThemePref);
  const opaqueMode = useShellUiStore((s) => s.opaqueMode);
  const setOpaqueMode = useShellUiStore((s) => s.setOpaqueMode);

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div
        role="radiogroup"
        aria-label="Appearance mode"
        className="jv-d1 inline-flex rounded-full p-1"
      >
        {OPTIONS.map((opt, index) => {
          const Icon = opt.icon;
          const active = themePref === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={active ? 0 : -1}
              onKeyDown={(event) => {
                const direction =
                  event.key === "ArrowRight" || event.key === "ArrowDown"
                    ? 1
                    : event.key === "ArrowLeft" || event.key === "ArrowUp"
                      ? -1
                      : 0;
                if (!direction && event.key !== "Home" && event.key !== "End")
                  return;
                event.preventDefault();
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? OPTIONS.length - 1
                      : (index + direction + OPTIONS.length) % OPTIONS.length;
                const option = OPTIONS[next];
                if (!option) return;
                setThemePref(option.value);
                event.currentTarget.parentElement
                  ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
                  [next]?.focus();
              }}
              onClick={() => setThemePref(opt.value)}
              className={cn(
                "jv-pressable inline-flex min-h-9 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-medium",
                active
                  ? "jv-d2 text-jv-ink"
                  : "text-jv-muted hover:text-jv-ink",
              )}
            >
              <Icon className="size-3.5 shrink-0" aria-hidden="true" />
              {compact ? (
                <span className="sr-only">{opt.label}</span>
              ) : (
                opt.label
              )}
            </button>
          );
        })}
      </div>

      {!compact ? (
        <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-xl px-1 text-sm text-jv-ink">
          <span>Opaque surfaces (disable blur)</span>
          <input
            type="checkbox"
            checked={opaqueMode}
            onChange={(e) => setOpaqueMode(e.target.checked)}
            className="size-4 accent-(--jv-accent)"
          />
        </label>
      ) : null}
    </div>
  );
}
