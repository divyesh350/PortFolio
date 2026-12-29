"use client";

import { Button } from "@/components/ui/button";
import { SpatialThemeSwitcher } from "@/components/jarvis/spatial/primitives/theme-switcher";
import { useIsSpatial } from "@/components/jarvis/spatial/use-is-spatial";

export default function AppearancePanel() {
  const spatial = useIsSpatial();
  return (
    <section
      aria-label="Appearance"
      className="mb-6 space-y-4 rounded-2xl border border-cd-line bg-cd-surface p-4 sm:p-5"
    >
      <div>
        <h2 className="text-lg font-semibold text-cd-text">Appearance</h2>
        <p className="mt-1 text-sm text-cd-muted">
          Choose your workspace design. This changes the presentation only, not
          your data or settings.
        </p>
      </div>
      {spatial ? (
        <div className="max-w-sm">
          <SpatialThemeSwitcher />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <form action="/settings" method="get">
          <Button
            variant={spatial ? "outline" : "primary"}
            type="submit"
            name="shell"
            value={spatial ? "legacy" : "spatial"}
          >
            {spatial ? "Use legacy layout" : "Try Spatial layout"}
          </Button>
        </form>
        <span className="text-xs text-cd-muted">
          Current: {spatial ? "Spatial" : "Legacy"}
        </span>
      </div>
    </section>
  );
}
