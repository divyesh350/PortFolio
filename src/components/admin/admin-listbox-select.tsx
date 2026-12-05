"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";

export interface AdminListboxOption {
  value: string;
  label: string;
  hint?: string;
  group?: string;
}

interface AdminListboxSelectProps {
  id?: string;
  label: string;
  value: string;
  options: AdminListboxOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
  /** Compact trigger (model ids); default is roomier (voice names). */
  variant?: "default" | "compact";
  leadingIcon?: React.ReactNode;
}

function groupOptions(options: AdminListboxOption[]) {
  const groups = new Map<string, AdminListboxOption[]>();
  const ungrouped: AdminListboxOption[] = [];

  for (const opt of options) {
    if (opt.group) {
      const list = groups.get(opt.group) ?? [];
      list.push(opt);
      groups.set(opt.group, list);
    } else {
      ungrouped.push(opt);
    }
  }

  return { groups, ungrouped };
}

function withOptionIndexes(options: AdminListboxOption[], start: number) {
  return options.map((opt, offset) => ({
    opt,
    index: start + offset,
  }));
}

export function AdminListboxSelect({
  id,
  label,
  value,
  options,
  onChange,
  disabled = false,
  className,
  variant = "default",
  leadingIcon,
}: AdminListboxSelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value) ?? options[0] ?? null;

  const optionKey = options.map((option) => option.value).join("\0");
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const indexSource = `${value}\0${optionKey}`;
  const [activeIndex, setActiveIndex] = useState(selectedIndex);
  const [activeSource, setActiveSource] = useState(indexSource);

  if (activeSource !== indexSource) {
    setActiveSource(indexSource);
    setActiveIndex(selectedIndex);
  }

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        return;
      }
      if (!open) return;

      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((i) => Math.min(i + 1, options.length - 1));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((i) => Math.max(i - 1, 0));
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        const pick = options[activeIndex];
        if (pick) {
          onChange(pick.value);
          setOpen(false);
        }
      }
    };

    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, activeIndex, options, onChange]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current.querySelector(
      `[data-option-index="${activeIndex}"]`,
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  const { groups, ungrouped } = groupOptions(options);
  const hasGroups = groups.size > 0;
  const groupedBlocks = [...groups.entries()].map(
    ([groupName, groupOpts], groupIdx, all) => {
      const start = all
        .slice(0, groupIdx)
        .reduce((count, [, opts]) => count + opts.length, 0);
      return {
        groupName,
        items: withOptionIndexes(groupOpts, start),
      };
    },
  );
  const ungroupedStart = groupedBlocks.reduce(
    (count, block) => count + block.items.length,
    0,
  );
  const ungroupedItems = withOptionIndexes(ungrouped, ungroupedStart);

  function renderOption(opt: AdminListboxOption, index: number) {
    const isSelected = opt.value === value;
    const isActive = index === activeIndex;

    return (
      <button
        key={opt.value}
        type="button"
        role="option"
        data-option-index={index}
        aria-selected={isSelected}
        onMouseEnter={() => setActiveIndex(index)}
        onClick={() => {
          onChange(opt.value);
          setOpen(false);
        }}
        className={cn(
          "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left transition-colors",
          "focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ink",
          isActive && "bg-ink/10",
          isSelected && !isActive && "bg-surface/80",
          !isSelected && !isActive && "hover:bg-surface/60",
        )}
      >
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              "block truncate font-mono text-xs",
              isSelected ? "font-semibold text-ink" : "text-ink",
            )}
          >
            {opt.label}
          </span>
          {opt.hint && variant === "default" && (
            <span className="mt-0.5 block truncate font-mono text-3xs text-mute">
              {opt.hint}
            </span>
          )}
        </span>
        {isSelected && (
          <Check className="size-3.5 shrink-0 text-ink" aria-hidden="true" />
        )}
      </button>
    );
  }

  return (
    <div ref={rootRef} className={cn("relative", className)}>
      <button
        type="button"
        id={id}
        disabled={disabled || options.length === 0}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((prev) => !prev)}
        className={cn(
          "group flex w-full items-center justify-between gap-3 rounded-lg border text-left transition-colors",
          "border-line bg-surface/40 hover:border-ink/40 hover:bg-surface/70",
          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
          disabled && "cursor-not-allowed opacity-60",
          variant === "compact" ? "h-10 px-3" : "h-12 px-3 py-2",
        )}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          {leadingIcon && (
            <span className="shrink-0 text-ink">{leadingIcon}</span>
          )}
          <span className="min-w-0">
            <span
              className={cn(
                "block truncate",
                variant === "compact"
                  ? "font-mono text-xs text-ink"
                  : "font-display text-sm font-semibold tracking-tight text-ink",
              )}
            >
              {selected?.label ?? "Select…"}
            </span>
            {selected?.hint && variant === "default" && (
              <span className="mt-0.5 block truncate font-mono text-3xs tracking-wider text-mute uppercase">
                {selected.hint}
              </span>
            )}
          </span>
        </span>
        <ChevronDown
          className={cn(
            "size-4 shrink-0 text-ink transition-transform duration-200",
            open && "rotate-180",
          )}
          aria-hidden="true"
        />
      </button>

      {open && options.length > 0 && (
        <div
          ref={listRef}
          role="listbox"
          aria-label={label}
          className={cn(
            "absolute inset-x-0 z-50 mt-1.5 max-h-64 overflow-y-auto",
            "rounded-lg border border-line bg-surface shadow-[0_16px_48px_rgba(0,0,0,0.45)]",
            "p-1.5 backdrop-blur-md",
          )}
        >
          {hasGroups ? (
            <>
              {groupedBlocks.map((block) => (
                <div key={block.groupName} className="mb-1 last:mb-0">
                  <p className="px-2 py-1.5 font-mono text-3xs font-bold tracking-widest text-mute uppercase">
                    {block.groupName}
                  </p>
                  <div className="space-y-0.5">
                    {block.items.map(({ opt, index }) =>
                      renderOption(opt, index),
                    )}
                  </div>
                </div>
              ))}
              {ungroupedItems.length > 0 && (
                <div className="mt-1 space-y-0.5 border-t border-line pt-1">
                  {ungroupedItems.map(({ opt, index }) =>
                    renderOption(opt, index),
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-0.5">
              {options.map((opt, index) => renderOption(opt, index))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
