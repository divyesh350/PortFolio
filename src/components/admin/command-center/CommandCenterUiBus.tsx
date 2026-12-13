"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  type ReactNode,
} from "react";

const ALLOWED_ACTIONS = new Set([
  "open_artifact",
  "open_briefing",
  "open_schedule",
  "open_browser_dock",
  "open_route",
  "focus_widget",
  "close_modal",
]);

const ROUTE_RE =
  /^\/(chat|brain|goals|workspace|habits|finance|career|schedules|settings|usage)$/;

export interface UiCommandPayload {
  commandId: string;
  action: string;
  artifactId?: string;
  route?: string;
  widgetId?: string;
  label?: string;
}

interface UiBusContextValue {
  dispatchUiCommand: (payload: UiCommandPayload) => boolean;
  openArtifactById: (artifactId: string) => void;
}

const UiBusContext = createContext<UiBusContextValue | null>(null);

export function CommandCenterUiBusProvider({
  children,
  onOpenArtifact,
}: {
  children: ReactNode;
  onOpenArtifact: (artifactId: string) => void;
}) {
  const router = useRouter();

  const dispatchUiCommand = useCallback(
    (payload: UiCommandPayload) => {
      if (!ALLOWED_ACTIONS.has(payload.action)) return false;
      if (payload.route && !ROUTE_RE.test(payload.route)) return false;
      switch (payload.action) {
        case "open_artifact":
          if (payload.artifactId) {
            onOpenArtifact(payload.artifactId);
            return true;
          }
          return false;
        case "open_route":
          if (payload.route) {
            router.push(`/admin${payload.route}`);
            return true;
          }
          return false;
        case "open_schedule":
          router.push("/admin/schedules");
          return true;
        case "open_browser_dock":
          router.push("/admin/chat?browser=dock");
          return true;
        case "close_modal":
          return true;
        default:
          return false;
      }
    },
    [onOpenArtifact, router],
  );

  const value = useMemo(
    () => ({
      dispatchUiCommand,
      openArtifactById: onOpenArtifact,
    }),
    [dispatchUiCommand, onOpenArtifact],
  );

  return (
    <UiBusContext.Provider value={value}>{children}</UiBusContext.Provider>
  );
}

export function useCommandCenterUiBus() {
  const ctx = useContext(UiBusContext);
  if (!ctx) {
    throw new Error("CommandCenterUiBusProvider required");
  }
  return ctx;
}

export function parseUiCommandEvent(data: unknown): UiCommandPayload | null {
  if (!data || typeof data !== "object") return null;
  const rec = data as Record<string, unknown>;
  const action = String(rec.action ?? "");
  if (!ALLOWED_ACTIONS.has(action)) return null;
  const route = rec.route ? String(rec.route) : undefined;
  if (route && !ROUTE_RE.test(route)) return null;
  return {
    commandId: String(rec.commandId ?? "uic_unknown"),
    action,
    artifactId: rec.artifactId ? String(rec.artifactId) : undefined,
    route,
    widgetId: rec.widgetId ? String(rec.widgetId) : undefined,
    label: rec.label ? String(rec.label) : undefined,
  };
}
