"use client";

const MODES = [
  { id: "auto", label: "Auto" },
  { id: "fast", label: "Fast" },
  { id: "deep", label: "Deep" },
  { id: "code", label: "Code" },
] as const;

interface RuntimeModePillProps {
  value: string;
  onChange: (mode: string) => void;
  allowCode?: boolean;
}

export function RuntimeModePill({
  value,
  onChange,
  allowCode = false,
}: RuntimeModePillProps) {
  const visible = MODES.filter((m) => m.id !== "code" || allowCode);
  return (
    <div
      className="inline-flex rounded-sm border border-line p-0.5 text-3xs tracking-wide uppercase"
      role="group"
      aria-label="Runtime mode"
    >
      {visible.map((mode) => (
        <button
          key={mode.id}
          type="button"
          className={
            value === mode.id
              ? "bg-cd-ink rounded-sm px-2 py-1 text-cd-bg"
              : "px-2 py-1 text-cd-muted"
          }
          onClick={() => onChange(mode.id)}
        >
          {mode.label}
        </button>
      ))}
    </div>
  );
}
