/**
 * @file toast.tsx
 * @description Quiet bottom-right toast feedback stack matching Command Deck v9 hairline tokens.
 *
 * @dependencies
 * - react: createContext, useCallback, useContext, useState
 * - lucide-react: X, CheckCircle2, AlertTriangle
 * - src/lib/cn.ts
 *
 * @usedBy
 * - src/components/admin/admin-shell.tsx
 * - Today / Chat / Settings actions
 *
 * @author Divyesh
 * @created 2026-12-02
 */

"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import { AlertTriangle, CheckCircle2, X } from "lucide-react";
import { cn } from "@/lib/cn";

export type ToastTone = "default" | "ok" | "bad" | "signal";

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  tone?: ToastTone;
}

interface ToastContextValue {
  pushToast: (toast: Omit<ToastItem, "id">) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback((toast: Omit<ToastItem, "id">) => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const value = useMemo(() => ({ pushToast }), [pushToast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed right-4 bottom-4 z-[90] flex w-[min(360px,calc(100vw-2rem))] flex-col gap-2"
      >
        {toasts.map((item) => (
          <div
            key={item.id}
            role="status"
            className={cn(
              "pointer-events-auto flex items-start gap-2.5 rounded-lg border bg-[var(--cd-surface,#111113)] px-3.5 py-2.5 text-sm text-[var(--cd-text,#e9e9e7)] shadow-xl",
              item.tone === "bad"
                ? "border-[var(--cd-bad,#f87171)]/45"
                : item.tone === "ok"
                  ? "border-[var(--cd-ok,#4ade80)]/45"
                  : item.tone === "signal"
                    ? "border-[var(--cd-signal,#f5a524)]/45"
                    : "border-[var(--cd-line-strong,#2e2e33)]",
            )}
          >
            {item.tone === "ok" ? (
              <CheckCircle2
                className="mt-0.5 size-4 shrink-0 text-[var(--cd-ok,#4ade80)]"
                aria-hidden="true"
              />
            ) : item.tone === "bad" || item.tone === "signal" ? (
              <AlertTriangle
                className={cn(
                  "mt-0.5 size-4 shrink-0",
                  item.tone === "bad"
                    ? "text-[var(--cd-bad,#f87171)]"
                    : "text-[var(--cd-signal,#f5a524)]",
                )}
                aria-hidden="true"
              />
            ) : null}
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium leading-snug">
                {item.title}
              </p>
              {item.description ? (
                <p className="mt-0.5 text-xs text-[var(--cd-muted,#9b9ba3)]">
                  {item.description}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              aria-label="Dismiss notification"
              className="rounded p-0.5 text-[var(--cd-muted,#9b9ba3)] hover:text-[var(--cd-text,#e9e9e7)]"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    return {
      pushToast: () => {},
    };
  }
  return ctx;
}
