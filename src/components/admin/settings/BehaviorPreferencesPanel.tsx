"use client";

/**
 * @file BehaviorPreferencesPanel.tsx
 * @description Auto-persisting wrapper around BehaviorPreferencesMatrix for
 *              the /admin/preferences page. Calls PATCH /api/admin/preferences/behavior
 *              on every dropdown change with 500ms debounce.
 *
 * @monochrome All cd-* tokens, zero raw hex / yellow / gold classes.
 */

import { useCallback, useRef, useState } from "react";
import {
  BehaviorPreferencesMatrix,
  type BehaviorPrefs,
} from "@/components/admin/BehaviorPreferencesMatrix";

interface BehaviorPreferencesPanelProps {
  assistantName: string;
  initialPrefs: BehaviorPrefs;
}

const DEBOUNCE_MS = 500;

export function BehaviorPreferencesPanel({
  assistantName,
  initialPrefs,
}: BehaviorPreferencesPanelProps) {
  const [prefs, setPrefs] = useState<BehaviorPrefs>(initialPrefs);
  const [saving, setSaving] = useState(false);
  const [lastSaved, setLastSaved] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const persist = useCallback(async (newPrefs: BehaviorPrefs) => {
    setSaving(true);
    setSaveError(null);
    try {
      const res = await fetch("/api/admin/preferences/behavior", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newPrefs),
      });
      if (res.ok) {
        setLastSaved(new Date().toLocaleTimeString());
      } else {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        setSaveError(body.error ?? "Failed to save preferences.");
      }
    } catch {
      setSaveError("Network error saving preferences.");
    } finally {
      setSaving(false);
    }
  }, []);

  function handleChange(patch: Partial<BehaviorPrefs>) {
    const updated = { ...prefs, ...patch };
    setPrefs(updated);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void persist(updated), DEBOUNCE_MS);
  }

  return (
    <div className="space-y-4">
      <BehaviorPreferencesMatrix
        assistantName={assistantName}
        prefs={prefs}
        onChange={handleChange}
        saving={saving}
      />

      <div className="flex items-center gap-3 font-mono text-xs">
        {lastSaved ? (
          <span className="text-cd-ok">Saved at {lastSaved}</span>
        ) : null}
        {saveError ? (
          <span className="text-cd-bad" role="alert">
            {saveError}
          </span>
        ) : null}
      </div>
    </div>
  );
}
