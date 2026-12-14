/**
 * @file admin-shell.tsx
 * @description Authenticated Command Deck v9 outer shell wrapping QueryProvider, ToastProvider,
 *              NotificationCenterProvider, desktop-first 232px Sidebar, CommandPalette (`⌘K`),
 *              ShortcutsModal (`?`), QuickCaptureModal, and global keyboard chord routing.
 *
 * @responsibilities
 * - Mount persistent desktop sidebar & narrow-viewport collapsible menu (no bottom tab bar).
 * - Host `@tanstack/react-query` QueryClient and global `ToastProvider`.
 * - Listen for `ADMIN_KEYS_UPDATED_EVENT` to invalidate cached shell status queries cleanly.
 * - Handle `⌘K`, `?`, `/`, `n`, and `g <key>` keyboard navigation chords.
 *
 * @dependencies
 * - next/navigation: useRouter
 * - src/components/shell/Sidebar.tsx
 * - src/components/shell/ShortcutsModal.tsx
 * - src/components/ui/command-palette.tsx
 * - src/components/ui/query-provider.tsx
 * - src/components/ui/toast.tsx
 * - src/components/admin/notifications/notification-center.tsx
 * - src/components/admin/quick-capture-modal.tsx
 * - src/lib/hotkeys.ts
 *
 * @usedBy
 * - src/app/admin/(dashboard)/layout.tsx
 * - src/components/admin/settings/settings-dashboard.tsx (ADMIN_KEYS_UPDATED_EVENT)
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { NotificationCenterProvider } from "@/components/admin/notifications/notification-center";
import { QuickCaptureModal } from "@/components/admin/quick-capture-modal";
import { ShortcutsModal } from "@/components/shell/ShortcutsModal";
import { Sidebar } from "@/components/shell/Sidebar";
import { CommandPalette } from "@/components/ui/command-palette";
import { QueryProvider } from "@/components/ui/query-provider";
import { ToastProvider } from "@/components/ui/toast";
import { useAssistantName } from "@/context/assistant-name-context";
import { resolveAssistantName } from "@/lib/assistant-name";
import { useAdminHotkeys } from "@/lib/hotkeys";

export const ADMIN_KEYS_UPDATED_EVENT = "jarvis:keys-updated";

interface AdminShellProps {
  userNameSlot: React.ReactNode;
  assistantName?: string;
  children: React.ReactNode;
}

function AdminShellInner({
  userNameSlot,
  assistantName: assistantNameProp,
  children,
}: AdminShellProps) {
  const { assistantName: contextAssistantName } = useAssistantName();
  const resolvedAssistantName = resolveAssistantName(
    assistantNameProp ?? contextAssistantName,
  );
  const router = useRouter();
  const pathname = usePathname();
  const isFullViewport =
    pathname === "/admin/chat" ||
    pathname === "/admin" ||
    pathname === "/admin/brain";
  const queryClient = useQueryClient();
  const [commandOpen, setCommandOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);

  const handleNavigate = useCallback(
    (href: string) => {
      router.push(href);
    },
    [router],
  );

  useAdminHotkeys({
    onNavigate: handleNavigate,
    onToggleCommandPalette: () => setCommandOpen((prev) => !prev),
    onToggleShortcutsModal: () => setShortcutsOpen((prev) => !prev),
    onNewTask: () => {
      // Allow Today screen listener to handle `n` if mounted; fallback opens QuickCapture
      const isTodayActive = window.location.pathname === "/admin";
      if (!isTodayActive) {
        setQuickCaptureOpen(true);
      }
    },
  });

  useEffect(() => {
    const onKeysUpdated = () => {
      void queryClient.invalidateQueries({ queryKey: ["admin-state-summary"] });
    };
    window.addEventListener(ADMIN_KEYS_UPDATED_EVENT, onKeysUpdated);
    return () =>
      window.removeEventListener(ADMIN_KEYS_UPDATED_EVENT, onKeysUpdated);
  }, [queryClient]);

  return (
    <div className="admin-command-deck flex min-h-screen flex-col bg-cd-bg text-cd-text lg:flex-row">
      <Sidebar
        userNameSlot={userNameSlot}
        assistantName={resolvedAssistantName}
        onOpenCommandPalette={() => setCommandOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />

      <main className="min-w-0 flex-1">
        {isFullViewport ? (
          <div className="h-[calc(100dvh-3rem)] w-full overflow-hidden lg:h-screen">
            {children}
          </div>
        ) : (
          <div className="mx-auto w-full max-w-deck px-4 py-6 sm:px-6 lg:p-8">
            {children}
          </div>
        )}
      </main>

      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        onNavigate={handleNavigate}
        assistantName={resolvedAssistantName}
        onOpenNewTask={() => setQuickCaptureOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />

      <ShortcutsModal open={shortcutsOpen} onOpenChange={setShortcutsOpen} />

      <QuickCaptureModal
        open={quickCaptureOpen}
        onOpenChange={setQuickCaptureOpen}
      />
    </div>
  );
}

export function AdminShell({
  userNameSlot,
  assistantName,
  children,
}: AdminShellProps) {
  return (
    <QueryProvider>
      <ToastProvider>
        <NotificationCenterProvider>
          <AdminShellInner
            userNameSlot={userNameSlot}
            assistantName={assistantName}
          >
            {children}
          </AdminShellInner>
        </NotificationCenterProvider>
      </ToastProvider>
    </QueryProvider>
  );
}
