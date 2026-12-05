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
        className="pointer-events-none fixed right-4 bottom-4 z-90 flex w-[min(360px,calc(100vw-2rem))] flex-col gap-2"
      >
        {toasts.map((item) => (
          <div
            key={item.id}
            role="status"
            className={cn(
              "pointer-events-auto flex items-start gap-2.5 rounded-lg border bg-cd-surface px-3.5 py-2.5 text-sm text-cd-text shadow-xl",
              item.tone === "bad"
                ? "border-cd-bad/45"
                : item.tone === "ok"
                  ? "border-cd-ok/45"
                  : item.tone === "signal"
                    ? "border-cd-line-strong"
                    : "border-cd-line-strong",
            )}
          >
            {item.tone === "ok" ? (
              <CheckCircle2
                className="mt-0.5 size-4 shrink-0 text-cd-ok"
                aria-hidden="true"
              />
            ) : item.tone === "bad" || item.tone === "signal" ? (
              <AlertTriangle
                className={cn(
                  "mt-0.5 size-4 shrink-0",
                  item.tone === "bad" ? "text-cd-bad" : "text-cd-text",
                )}
                aria-hidden="true"
              />
            ) : null}
            <div className="min-w-0 flex-1">
              <p className="text-compact/snug font-medium">{item.title}</p>
              {item.description ? (
                <p className="mt-0.5 text-xs text-cd-muted">
                  {item.description}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              aria-label="Dismiss notification"
              className="rounded-sm p-0.5 text-cd-muted hover:text-cd-text"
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
