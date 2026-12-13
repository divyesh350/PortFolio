"use client";

import { useCallback, useMemo } from "react";
import { ResponsiveGridLayout, type Layout } from "react-grid-layout/react";
import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";

interface EditableGridProps {
  width: number;
  layouts: Record<string, unknown>;
  onLayoutsChange: (next: Record<string, unknown>) => void;
  widgetMap: Record<string, React.ReactNode>;
}

/** Edit-mode only grid. Dynamically imported so view mode never loads react-grid-layout. */
export default function EditableGrid({
  width,
  layouts,
  onLayoutsChange,
  widgetMap,
}: EditableGridProps) {
  const gridLayouts = useMemo(
    () => ({
      lg: (layouts.lg as Layout) ?? [],
      md: (layouts.md as Layout) ?? [],
      sm: (layouts.sm as Layout) ?? [],
    }),
    [layouts],
  );

  const onLayoutChange = useCallback(
    (current: Layout) => onLayoutsChange({ ...layouts, lg: [...current] }),
    [layouts, onLayoutsChange],
  );

  return (
    <ResponsiveGridLayout
      width={width}
      breakpoints={{ lg: 1280, md: 1024, sm: 640 }}
      cols={{ lg: 12, md: 12, sm: 12 }}
      rowHeight={28}
      margin={[8, 8] as [number, number]}
      layouts={gridLayouts}
      onLayoutChange={onLayoutChange}
      dragConfig={{ enabled: true }}
      resizeConfig={{ enabled: true }}
    >
      {((layouts.lg as Array<{ i: string }>) ?? []).map((item) => (
        <div
          key={item.i}
          className="overflow-hidden rounded-sm border border-line bg-surface p-3"
        >
          {widgetMap[item.i]}
        </div>
      ))}
    </ResponsiveGridLayout>
  );
}
