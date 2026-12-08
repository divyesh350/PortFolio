/**
 * @file assistant-name-context.tsx
 * @description Client React Context providing the active AI assistant display name
 *              (`assistantName`, default: "JARVIS") from `src/app/admin/layout.tsx`
 *              to `AdminShell` and all child `/admin/**` views, with instant updates
 *              when changed during onboarding or in `/admin/preferences`.
 *
 * @responsibilities
 * - Provide `assistantName` and `setAssistantName` to client components under `/admin/**`.
 * - Sync with server-rendered `initialAssistantName` prop updates (`router.refresh()`).
 * - Listen for `ADMIN_ASSISTANT_NAME_UPDATED_EVENT` for cross-component instant updates.
 *
 * @dependencies
 * - react: createContext, useCallback, useContext, useEffect, useMemo, useState
 * - src/lib/assistant-name: ADMIN_ASSISTANT_NAME_UPDATED_EVENT, DEFAULT_ASSISTANT_NAME, resolveAssistantName
 *
 * @usedBy
 * - src/app/admin/layout.tsx
 * - src/components/admin/admin-shell.tsx
 * - src/components/admin/OnboardingWizard.tsx
 * - src/components/admin/settings/preferences-dashboard.tsx
 * - src/components/admin/chat/CommandChatV9.tsx
 *
 * @author Divyesh
 * @created 2026-12-08
 */

"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  ADMIN_ASSISTANT_NAME_UPDATED_EVENT,
  DEFAULT_ASSISTANT_NAME,
  resolveAssistantName,
} from "@/lib/assistant-name";

interface AssistantNameContextValue {
  assistantName: string;
  setAssistantName: (nextName: string) => void;
}

const AssistantNameContext = createContext<AssistantNameContextValue>({
  assistantName: DEFAULT_ASSISTANT_NAME,
  setAssistantName: () => {},
});

interface AssistantNameProviderProps {
  initialAssistantName?: string | null;
  children: ReactNode;
}

export function AssistantNameProvider({
  initialAssistantName,
  children,
}: AssistantNameProviderProps) {
  const resolvedInitial = resolveAssistantName(initialAssistantName);
  const [override, setOverride] = useState<{
    base: string;
    value: string;
  } | null>(null);
  const assistantName =
    override && override.base === resolvedInitial
      ? override.value
      : resolvedInitial;

  useEffect(() => {
    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ assistantName?: string }>).detail;
      if (detail?.assistantName) {
        setOverride({
          base: resolvedInitial,
          value: resolveAssistantName(detail.assistantName),
        });
      }
    };
    window.addEventListener(ADMIN_ASSISTANT_NAME_UPDATED_EVENT, onUpdated);
    return () =>
      window.removeEventListener(ADMIN_ASSISTANT_NAME_UPDATED_EVENT, onUpdated);
  }, [resolvedInitial]);

  const setAssistantName = useCallback(
    (nextName: string) => {
      const clean = resolveAssistantName(nextName);
      setOverride({ base: resolvedInitial, value: clean });
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent(ADMIN_ASSISTANT_NAME_UPDATED_EVENT, {
            detail: { assistantName: clean },
          }),
        );
      }
    },
    [resolvedInitial],
  );

  const value = useMemo(
    () => ({ assistantName, setAssistantName }),
    [assistantName, setAssistantName],
  );

  return (
    <AssistantNameContext.Provider value={value}>
      {children}
    </AssistantNameContext.Provider>
  );
}

export function useAssistantName(): AssistantNameContextValue {
  return useContext(AssistantNameContext);
}
