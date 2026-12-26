"use client";

import { Command } from "cmdk";
import { useEffect, useMemo, useState } from "react";
import type { FieldDef } from "./use-draft-sync";

const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

const REF_PATHS: Record<string, string> = {
  workspaceProjectId: "projects",
  goalId: "goals",
  areaId: "areas",
  taskId: "tasks",
  parentGoalId: "goals",
  relatedTaskId: "tasks",
};

const KNOWN_TYPES = new Set([
  "text",
  "textarea",
  "enum",
  "bool",
  "datetime",
  "date",
  "money",
  "minutes",
  "ref",
  "list",
  "number",
  "int",
]);

function asList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string" && value.trim())
    return value.split(",").map((item) => item.trim());
  return [];
}

export const DEFAULT_ACCOUNT_TIMEZONE = "Asia/Kolkata";

export function toLocalInput(
  value: unknown,
  withTime: boolean,
  timeZone: string = DEFAULT_ACCOUNT_TIMEZONE,
): string {
  if (value == null || value === "") return "";
  const raw = String(value);
  if (!withTime) return raw.slice(0, 10);
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw.slice(0, 16);
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date);
    const get = (type: string) =>
      parts.find((part) => part.type === type)?.value || "";
    const hour = get("hour") === "24" ? "00" : get("hour");
    return `${get("year")}-${get("month")}-${get("day")}T${hour}:${get("minute")}`;
  } catch {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
  }
}

export function parseRupeeInputToPaise(raw: string): number | string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (!/^[0-9]+(?:\.[0-9]{1,2})?$/.test(trimmed)) return trimmed;
  const [whole, frac = ""] = trimmed.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

function paiseToRupees(value: unknown): string {
  if (value == null || value === "") return "";
  const amount = Number(value);
  if (!Number.isFinite(amount)) return String(value);
  return String(amount / 100);
}

export function FieldRenderer({
  fieldKey,
  spec,
  value,
  readOnly,
  onChange,
}: {
  fieldKey: string;
  spec: FieldDef;
  value: unknown;
  readOnly: boolean;
  onChange: (next: unknown) => void;
}) {
  const type = spec.type || "text";
  const mapped = KNOWN_TYPES.has(type);
  const disabled = readOnly || !mapped;
  const controlClass =
    "min-h-11 w-full rounded-md border border-cd-line bg-cd-bg px-2 text-xs";

  if (!mapped) {
    return (
      <p className="min-h-11 rounded-md border border-cd-line bg-cd-bg p-2 text-xs text-cd-muted">
        {value == null || value === "" ? "Unmapped field" : String(value)}
      </p>
    );
  }

  if (type === "textarea") {
    return (
      <textarea
        className="min-h-16 w-full rounded-md border border-cd-line bg-cd-bg px-2 py-1 text-xs"
        value={value == null ? "" : String(value)}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }

  if (type === "enum") {
    return (
      <select
        className={controlClass}
        value={value == null ? "" : String(value)}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {(spec.choices || []).map((choice) => (
          <option key={choice} value={choice}>
            {choice}
          </option>
        ))}
      </select>
    );
  }

  if (type === "bool") {
    return (
      <input
        type="checkbox"
        className="min-h-11"
        checked={Boolean(value)}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    );
  }

  if (type === "datetime" || type === "date") {
    return (
      <input
        type={type === "date" ? "date" : "datetime-local"}
        className={controlClass}
        value={toLocalInput(value, type === "datetime")}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }

  if (type === "minutes") {
    const total = Number(value || 0);
    const hours = Number.isFinite(total) ? Math.floor(total / 60) : 0;
    const minutes = Number.isFinite(total) ? total % 60 : 0;
    return (
      <div className="flex gap-2">
        <input
          aria-label="Hours"
          type="number"
          min={0}
          className={controlClass}
          value={hours}
          disabled={disabled}
          onChange={(event) =>
            onChange(Number(event.target.value || 0) * 60 + minutes)
          }
        />
        <input
          aria-label="Minutes"
          type="number"
          min={0}
          max={59}
          className={controlClass}
          value={minutes}
          disabled={disabled}
          onChange={(event) =>
            onChange(hours * 60 + Number(event.target.value || 0))
          }
        />
      </div>
    );
  }

  if (type === "money") {
    const storesPaise = /paise/i.test(fieldKey);
    return (
      <label className="flex items-center gap-2">
        <span className="font-mono text-3xs text-cd-muted">₹</span>
        <input
          inputMode="decimal"
          className={controlClass}
          value={
            storesPaise
              ? paiseToRupees(value)
              : value == null
                ? ""
                : String(value)
          }
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value;
            if (!storesPaise) {
              onChange(next);
              return;
            }
            onChange(parseRupeeInputToPaise(next));
          }}
        />
      </label>
    );
  }

  if (type === "list") {
    const selected = new Set(asList(value));
    const weekdayField = /day/i.test(fieldKey) || fieldKey === "weekdays";
    if (weekdayField) {
      return (
        <div className="flex flex-wrap gap-2">
          {WEEKDAYS.map((day) => (
            <label
              key={day}
              className="flex min-h-11 items-center gap-1 text-xs"
            >
              <input
                type="checkbox"
                checked={selected.has(day)}
                disabled={disabled}
                onChange={(event) => {
                  const next = new Set(selected);
                  if (event.target.checked) next.add(day);
                  else next.delete(day);
                  onChange(WEEKDAYS.filter((item) => next.has(item)));
                }}
              />
              {day}
            </label>
          ))}
        </div>
      );
    }
    return (
      <input
        className={controlClass}
        value={asList(value).join(", ")}
        disabled={disabled}
        onChange={(event) =>
          onChange(
            event.target.value
              .split(",")
              .map((item) => item.trim())
              .filter(Boolean),
          )
        }
      />
    );
  }

  if (type === "ref") {
    return (
      <RefSearchField
        fieldKey={fieldKey}
        value={value == null ? "" : String(value)}
        disabled={disabled}
        onChange={onChange}
      />
    );
  }

  if (fieldKey === "recurrenceRule" || fieldKey === "recurrence") {
    return (
      <select
        className={controlClass}
        value={value == null ? "" : String(value)}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {["", "once", "daily", "weekly", "monthly"].map((choice) => (
          <option key={choice || "none"} value={choice}>
            {choice || "None"}
          </option>
        ))}
      </select>
    );
  }

  return (
    <input
      className={controlClass}
      value={value == null ? "" : String(value)}
      disabled={disabled}
      onChange={(event) =>
        onChange(
          type === "int" || type === "number"
            ? Number(event.target.value)
            : event.target.value,
        )
      }
    />
  );
}

function RefSearchField({
  fieldKey,
  value,
  disabled,
  onChange,
}: {
  fieldKey: string;
  value: string;
  disabled: boolean;
  onChange: (next: unknown) => void;
}) {
  const path = REF_PATHS[fieldKey];
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Array<{ id: string; label: string }>>([]);

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    void fetch(`/api/life-os/${path}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as unknown;
        const list = Array.isArray(data)
          ? data
          : data && typeof data === "object" && "flatGoals" in data
            ? ((data as { flatGoals?: unknown[] }).flatGoals ?? [])
            : [];
        setRows(
          list
            .filter((row): row is Record<string, unknown> =>
              Boolean(row && typeof row === "object"),
            )
            .map((row) => ({
              id: String(row.id || ""),
              label: String(row.title || row.name || row.id || ""),
            }))
            .filter((row) => row.id),
        );
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [path]);

  const selected = useMemo(
    () => rows.find((row) => row.id === value)?.label || value,
    [rows, value],
  );

  if (!path) {
    return (
      <input
        className="min-h-11 w-full rounded-md border border-cd-line bg-cd-bg px-2 text-xs"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }

  return (
    <div className="space-y-1">
      <button
        type="button"
        className="min-h-11 w-full rounded-md border border-cd-line bg-cd-bg px-2 text-left text-xs"
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
      >
        {selected || "Search by name"}
      </button>
      {open && !disabled ? (
        <Command className="rounded-md border border-cd-line bg-cd-bg p-2">
          <Command.Input
            value={query}
            onValueChange={setQuery}
            placeholder="Search by name"
            className="min-h-11 w-full bg-transparent text-xs outline-none"
          />
          <Command.List>
            <Command.Empty>No matching records</Command.Empty>
            {rows.map((row) => (
              <Command.Item
                key={row.id}
                value={row.label}
                onSelect={() => {
                  onChange(row.id);
                  setOpen(false);
                }}
              >
                {row.label}
              </Command.Item>
            ))}
          </Command.List>
        </Command>
      ) : null}
    </div>
  );
}
