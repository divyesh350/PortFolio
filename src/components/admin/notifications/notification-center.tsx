/**
 * @file notification-center.tsx
 * @description Global JARVIS Notification Center mounted in AdminShell across all `/admin/*` pages.
 *              Provides a persistent unread bell trigger, a native top-layer `<dialog>` slide-over
 *              drawer (`Alerts` feed + `Reminders Log` responsive table with inline add/complete/delete),
 *              bottom-right live toast stack, and opt-in OS Browser Notification alerts.
 *
 * @responsibilities
 * - Poll `/api/admin/notifications` every 30s while visible, on tab focus, and on `jarvis:notifications-updated`.
 * - Manage native `<dialog>` open/close state via `showModal()`, `closedby="any"`, and light-dismiss fallback.
 * - Render `Alerts` feed with channel status pills (`Web`, `Telegram`, `AI`) and quick Task/Habit actions.
 * - Render semantic responsive `Reminders Log` table (`Pending` vs `Completed`) and inline `+ Add Reminder` form.
 * - Surface live bottom-right toast alerts for newly arrived notifications (suppressed while modal is open).
 * - Support opt-in Web `Notification` API desktop alerts without requesting permission unprompted.
 *
 * @dependencies
 * - react: Context, hooks
 * - next/link: Navigation from notification action links
 * - lucide-react: Icons
 * - @/components/ui/badge, button, input, switch, tabs
 * - @/server/actions/notification.actions
 *
 * @usedBy
 * - src/components/admin/admin-shell.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";
import Link from "next/link";
import { useAssistantName } from "@/context/assistant-name-context";
import {
  Bell,
  BellRing,
  Check,
  CheckCheck,
  Clock,
  ExternalLink,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/cn";
import { formatIstDateTimeShort } from "@/lib/ist-format";
import {
  completeReminderFromUiAction,
  completeTaskFromNotificationAction,
  createReminderFromUiAction,
  deleteReminderFromUiAction,
  dismissNotificationAction,
  logHabitFromNotificationAction,
  markAllNotificationsReadAction,
  markNotificationReadAction,
} from "@/server/actions/notification.actions";
import type { JarvisNotificationRecord } from "@/server/jarvis/notification-repository";
import type { ReminderRecord } from "@/server/jarvis/reminder-repository";

export const ADMIN_NOTIFICATIONS_UPDATED_EVENT = "jarvis:notifications-updated";
export const ADMIN_DOMAINS_UPDATED_EVENT = "jarvis:domains-updated";

const BROWSER_ALERTS_STORAGE_KEY = "jarvis:browser-notifications-enabled";
const BROWSER_ALERTS_PREF_EVENT = "jarvis:browser-alerts-pref";
const POLL_INTERVAL_MS = 30_000;

function subscribeBrowserAlerts(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("storage", callback);
  window.addEventListener(BROWSER_ALERTS_PREF_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(BROWSER_ALERTS_PREF_EVENT, callback);
  };
}

function getBrowserAlertsSnapshot(): boolean {
  if (typeof window === "undefined") return false;
  const stored =
    window.localStorage.getItem(BROWSER_ALERTS_STORAGE_KEY) === "1";
  const granted =
    typeof Notification !== "undefined" &&
    Notification.permission === "granted";
  return stored && granted;
}

interface NotificationsSnapshot {
  unreadCount: number;
  notifications: JarvisNotificationRecord[];
  upcomingReminders: ReminderRecord[];
  completedReminders: ReminderRecord[];
}

interface NotificationCenterContextValue extends NotificationsSnapshot {
  isOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
  refreshNotifications: () => Promise<void>;
}

const NotificationCenterContext =
  createContext<NotificationCenterContextValue | null>(null);

function formatIstDateTime(value: Date | string): string {
  return formatIstDateTimeShort(value) || "—";
}

function defaultTriggerLocalInput(): string {
  const nextHour = new Date(Date.now() + 60 * 60 * 1000);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(nextHour);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  const hr = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")}T${hr}:${get("minute")}`;
}

function formatKindLabel(kind: string): string {
  switch (kind) {
    case "reminder":
      return "Reminder";
    case "task_due":
      return "Task Due";
    case "habit_nudge":
      return "Habit";
    case "schedule_briefing":
      return "Schedule";
    case "ai_digest":
      return "AI Digest";
    default:
      return "Alert";
  }
}

export function NotificationCenterProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const { assistantName } = useAssistantName();
  const [snapshot, setSnapshot] = useState<NotificationsSnapshot>({
    unreadCount: 0,
    notifications: [],
    upcomingReminders: [],
    completedReminders: [],
  });
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<"alerts" | "reminders">("alerts");
  const [reminderFilter, setReminderFilter] = useState<"pending" | "completed">(
    "pending",
  );
  const [showAddReminder, setShowAddReminder] = useState(false);
  const [newMessage, setNewMessage] = useState("");
  const [newTriggerAt, setNewTriggerAt] = useState("");
  const [newRecurrence, setNewRecurrence] = useState<
    "once" | "daily" | "weekly"
  >("once");
  const [newCategory, setNewCategory] = useState<
    "general" | "task" | "habit" | "finance"
  >("general");
  const [feedback, setFeedback] = useState<{
    tone: "emerald" | "danger";
    text: string;
  } | null>(null);

  const browserAlertsEnabled = useSyncExternalStore(
    subscribeBrowserAlerts,
    getBrowserAlertsSnapshot,
    () => false,
  );
  const [browserPermissionHint, setBrowserPermissionHint] = useState<
    string | null
  >(null);
  const [toasts, setToasts] = useState<JarvisNotificationRecord[]>([]);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  const [isPending, startTransition] = useTransition();

  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const reminderTableCaptionId = useId();
  const hasInitializedRef = useRef(false);
  const seenNotificationIdsRef = useRef<Set<string>>(new Set());
  const browserAlertsRef = useRef(false);
  const lastFetchAtRef = useRef(0);
  const toastPauseRef = useRef(false);

  useEffect(() => {
    browserAlertsRef.current = browserAlertsEnabled;
  }, [browserAlertsEnabled]);

  const applyServerSnapshot = useCallback(
    (next: Partial<NotificationsSnapshot>) => {
      setSnapshot((prev) => ({
        unreadCount: next.unreadCount ?? prev.unreadCount,
        notifications: next.notifications ?? prev.notifications,
        upcomingReminders: next.upcomingReminders ?? prev.upcomingReminders,
        completedReminders: next.completedReminders ?? prev.completedReminders,
      }));
    },
    [],
  );

  const handleIncomingNotifications = useCallback(
    (data: NotificationsSnapshot) => {
      if (!hasInitializedRef.current) {
        hasInitializedRef.current = true;
        for (const item of data.notifications) {
          seenNotificationIdsRef.current.add(item.id);
        }
        setSnapshot(data);
        return;
      }

      const newlyArrived = data.notifications.filter(
        (item) =>
          !seenNotificationIdsRef.current.has(item.id) &&
          !item.webReadAt &&
          !item.webDismissedAt,
      );
      for (const item of data.notifications) {
        seenNotificationIdsRef.current.add(item.id);
      }

      setSnapshot(data);

      if (newlyArrived.length === 0) return;

      const latest = newlyArrived[0]!;
      setLiveAnnouncement(`${latest.title}: ${latest.body}`);

      if (!isOpen) {
        setToasts((prev) => {
          const existingIds = new Set(prev.map((t) => t.id));
          const uniqueNew = newlyArrived.filter((n) => !existingIds.has(n.id));
          return [...uniqueNew, ...prev].slice(0, 3);
        });
      }

      if (
        browserAlertsRef.current &&
        typeof Notification !== "undefined" &&
        Notification.permission === "granted"
      ) {
        for (const item of newlyArrived.slice(0, 2)) {
          try {
            new Notification(item.title, {
              body: item.body,
              tag: item.dedupeKey,
            });
          } catch {
            // Ignore restricted browser Notification constructor contexts
          }
        }
      }
    },
    [isOpen],
  );

  const refreshNotifications = useCallback(async () => {
    const now = Date.now();
    if (now - lastFetchAtRef.current < 250) {
      return;
    }
    lastFetchAtRef.current = now;

    try {
      const res = await fetch("/api/admin/notifications", {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as Partial<NotificationsSnapshot>;
      handleIncomingNotifications({
        unreadCount: data.unreadCount ?? 0,
        notifications: Array.isArray(data.notifications)
          ? data.notifications
          : [],
        upcomingReminders: Array.isArray(data.upcomingReminders)
          ? data.upcomingReminders
          : [],
        completedReminders: Array.isArray(data.completedReminders)
          ? data.completedReminders
          : [],
      });
    } catch {
      // Non-fatal network error during background poll
    }
  }, [handleIncomingNotifications]);

  useEffect(() => {
    void refreshNotifications();

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === "visible") {
        void refreshNotifications();
      }
    };

    const handleExternalUpdate = () => {
      lastFetchAtRef.current = 0;
      void refreshNotifications();
    };

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshNotifications();
      }
    }, POLL_INTERVAL_MS);

    document.addEventListener("visibilitychange", handleVisibilityOrFocus);
    window.addEventListener("focus", handleVisibilityOrFocus);
    window.addEventListener(
      ADMIN_NOTIFICATIONS_UPDATED_EVENT,
      handleExternalUpdate,
    );

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
      window.removeEventListener("focus", handleVisibilityOrFocus);
      window.removeEventListener(
        ADMIN_NOTIFICATIONS_UPDATED_EVENT,
        handleExternalUpdate,
      );
    };
  }, [refreshNotifications]);

  // Auto-expire toasts after 7s unless paused by focus/hover
  useEffect(() => {
    if (toasts.length === 0) return;
    const timer = window.setTimeout(() => {
      if (!toastPauseRef.current) {
        setToasts((prev) => prev.slice(0, -1));
      }
    }, 7000);
    return () => window.clearTimeout(timer);
  }, [toasts]);

  // Safari fallback for closedby="any" light dismiss on native modal <dialog>
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleNativeClose = () => {
      dialog.returnValue = "";
      setIsOpen(false);
    };
    dialog.addEventListener("close", handleNativeClose);

    if ("closedBy" in HTMLDialogElement.prototype) {
      return () => {
        dialog.removeEventListener("close", handleNativeClose);
      };
    }

    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };
    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = outside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && outside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener("pointerdown", onPointerDown);
    dialog.addEventListener("pointerup", onPointerUp);

    return () => {
      dialog.removeEventListener("close", handleNativeClose);
      dialog.removeEventListener("pointerdown", onPointerDown);
      dialog.removeEventListener("pointerup", onPointerUp);
    };
  }, []);

  const openDrawer = useCallback(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    setFeedback(null);
    setToasts([]);
    if (!dialog.open) {
      dialog.showModal();
    }
    setIsOpen(true);
    lastFetchAtRef.current = 0;
    void refreshNotifications();
  }, [refreshNotifications]);

  const closeDrawer = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog?.open) {
      dialog.close();
    }
    setIsOpen(false);
  }, []);

  const persistBrowserAlertsPref = (enabled: boolean) => {
    window.localStorage.setItem(
      BROWSER_ALERTS_STORAGE_KEY,
      enabled ? "1" : "0",
    );
    window.dispatchEvent(new Event(BROWSER_ALERTS_PREF_EVENT));
  };

  const handleToggleBrowserAlerts = async (checked: boolean) => {
    setBrowserPermissionHint(null);
    if (!checked) {
      persistBrowserAlertsPref(false);
      return;
    }

    if (typeof Notification === "undefined") {
      setBrowserPermissionHint(
        "OS Browser Notifications are not supported in this browser.",
      );
      return;
    }

    if (Notification.permission === "granted") {
      persistBrowserAlertsPref(true);
      return;
    }

    if (Notification.permission === "denied") {
      persistBrowserAlertsPref(false);
      setBrowserPermissionHint(
        "Notification permission is blocked. Enable it in browser site settings.",
      );
      return;
    }

    const perm = await Notification.requestPermission();
    if (perm === "granted") {
      persistBrowserAlertsPref(true);
    } else {
      persistBrowserAlertsPref(false);
      setBrowserPermissionHint("Notification permission was not granted.");
    }
  };

  const handleMarkRead = (id: string) => {
    startTransition(async () => {
      const res = await markNotificationReadAction({ id });
      if (res.success) applyServerSnapshot(res);
    });
  };

  const handleMarkAllRead = () => {
    startTransition(async () => {
      const res = await markAllNotificationsReadAction();
      if (res.success) applyServerSnapshot(res);
    });
  };

  const handleDismissNotification = (id: string) => {
    setSnapshot((prev) => ({
      ...prev,
      notifications: prev.notifications.filter((n) => n.id !== id),
    }));
    startTransition(async () => {
      const res = await dismissNotificationAction({ id });
      if (res.success) applyServerSnapshot(res);
    });
  };

  const handleCompleteTaskFromAlert = (
    notificationId: string,
    taskId: string,
  ) => {
    startTransition(async () => {
      const res = await completeTaskFromNotificationAction({
        notificationId,
        taskId,
      });
      if (res.success) {
        applyServerSnapshot(res);
        setFeedback({ tone: "emerald", text: "Task marked completed." });
        window.dispatchEvent(
          new CustomEvent(ADMIN_DOMAINS_UPDATED_EVENT, {
            detail: { domains: ["tasks"] },
          }),
        );
      } else {
        setFeedback({
          tone: "danger",
          text: res.error || "Could not complete task.",
        });
      }
    });
  };

  const handleLogHabitFromAlert = (
    notificationId: string,
    habitName: string,
  ) => {
    startTransition(async () => {
      const res = await logHabitFromNotificationAction({
        notificationId,
        habitName,
      });
      if (res.success) {
        applyServerSnapshot(res);
        setFeedback({
          tone: "emerald",
          text: `Logged habit "${habitName}" for today.`,
        });
        window.dispatchEvent(
          new CustomEvent(ADMIN_DOMAINS_UPDATED_EVENT, {
            detail: { domains: ["habits"] },
          }),
        );
      } else {
        setFeedback({
          tone: "danger",
          text: res.error || "Could not log habit.",
        });
      }
    });
  };

  const handleCreateReminder = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMessage.trim() || !newTriggerAt.trim()) return;
    setFeedback(null);

    const triggerIso = `${newTriggerAt}:00+05:30`;
    startTransition(async () => {
      const res = await createReminderFromUiAction({
        message: newMessage.trim(),
        triggerAt: triggerIso,
        recurrence: newRecurrence,
        category: newCategory,
      });
      if (res.success) {
        applyServerSnapshot(res);
        setNewMessage("");
        setNewTriggerAt(defaultTriggerLocalInput());
        setShowAddReminder(false);
        setFeedback({ tone: "emerald", text: "Reminder scheduled." });
        window.dispatchEvent(
          new CustomEvent(ADMIN_DOMAINS_UPDATED_EVENT, {
            detail: { domains: ["reminders"] },
          }),
        );
      } else {
        setFeedback({
          tone: "danger",
          text: res.error || "Failed to create reminder.",
        });
      }
    });
  };

  const handleCompleteReminder = (id: string) => {
    startTransition(async () => {
      const res = await completeReminderFromUiAction({ id });
      if (res.success) {
        applyServerSnapshot(res);
        setFeedback({ tone: "emerald", text: "Reminder marked completed." });
        window.dispatchEvent(
          new CustomEvent(ADMIN_DOMAINS_UPDATED_EVENT, {
            detail: { domains: ["reminders"] },
          }),
        );
      }
    });
  };

  const handleDeleteReminder = (id: string) => {
    startTransition(async () => {
      const res = await deleteReminderFromUiAction({ id });
      if (res.success) {
        applyServerSnapshot(res);
        setFeedback({ tone: "emerald", text: "Reminder deleted." });
        window.dispatchEvent(
          new CustomEvent(ADMIN_DOMAINS_UPDATED_EVENT, {
            detail: { domains: ["reminders"] },
          }),
        );
      }
    });
  };

  const displayedReminders =
    reminderFilter === "pending"
      ? snapshot.upcomingReminders
      : snapshot.completedReminders;

  return (
    <NotificationCenterContext.Provider
      value={{
        ...snapshot,
        isOpen,
        openDrawer,
        closeDrawer,
        refreshNotifications,
      }}
    >
      {children}

      {/* Centralized polite live region for newly arrived alerts */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      {/* Bottom-right live toast stack (suppressed when modal drawer is open) */}
      {!isOpen && toasts.length > 0 && (
        <div
          role="region"
          aria-label={`Live ${assistantName} notifications`}
          className="fixed right-4 bottom-4 z-40 flex w-[min(360px,calc(100vw-2rem))] flex-col gap-2"
          onMouseEnter={() => {
            toastPauseRef.current = true;
          }}
          onMouseLeave={() => {
            toastPauseRef.current = false;
          }}
          onFocusCapture={() => {
            toastPauseRef.current = true;
          }}
          onBlurCapture={() => {
            toastPauseRef.current = false;
          }}
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className="notification-toast space-y-1.5 rounded-xl border border-line-strong bg-surface/95 p-3 shadow-2xl backdrop-blur-md"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <BellRing
                    className="size-3.5 shrink-0 text-ink"
                    aria-hidden="true"
                  />
                  <p className="truncate font-mono text-xs font-bold text-ink">
                    {toast.title}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setToasts((prev) => prev.filter((t) => t.id !== toast.id))
                  }
                  aria-label={`Close notification: ${toast.title}`}
                  className="cursor-pointer rounded-sm p-0.5 text-mute hover:text-ink focus-visible:outline-2 focus-visible:outline-ink"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              </div>
              <p className="line-clamp-2 text-xs/snug text-ink-body">
                {toast.body}
              </p>
              <div className="flex items-center justify-between pt-0.5">
                <span className="font-mono text-3xs text-mute tabular-nums">
                  {formatIstDateTime(toast.createdAt)}
                </span>
                <button
                  type="button"
                  onClick={openDrawer}
                  className="cursor-pointer font-mono text-3xs font-bold text-arc hover:underline"
                >
                  Open Inbox
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Native top-layer modal slide-over drawer */}
      <dialog
        ref={dialogRef}
        closedby="any"
        aria-labelledby={headingId}
        className="notification-drawer"
      >
        <div className="flex h-full flex-col border-l border-line bg-surface text-ink shadow-2xl">
          {/* Drawer Header */}
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-3.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <Bell className="size-4 shrink-0 text-ink" aria-hidden="true" />
              <h1
                id={headingId}
                className="font-display text-xl font-black tracking-wider text-ink uppercase"
              >
                Notification Center
              </h1>
              {snapshot.unreadCount > 0 && (
                <Badge className="border-line-strong bg-cd-surface-2 font-mono text-3xs text-ink tabular-nums">
                  {snapshot.unreadCount} unread
                </Badge>
              )}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={closeDrawer}
              aria-label="Close notifications"
              className="h-8 px-2 text-mute hover:text-ink"
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          </div>

          {feedback && (
            <div
              role="status"
              aria-live="polite"
              className={cn(
                "mx-4 mt-3 rounded-lg border px-3 py-1.5 font-mono text-xs",
                feedback.tone === "emerald"
                  ? "border-emerald/45 bg-emerald/10 text-emerald"
                  : "border-danger/45 bg-danger/10 text-danger",
              )}
            >
              {feedback.text}
            </div>
          )}

          {/* Drawer Tabs: Alerts | Reminders Log */}
          <Tabs
            value={activeTab}
            onValueChange={(val) =>
              setActiveTab(val === "reminders" ? "reminders" : "alerts")
            }
            className="flex min-h-0 flex-1 flex-col px-4 pt-3 pb-4"
          >
            <TabsList className="mb-3 w-full shrink-0 sm:w-full">
              <TabsTrigger value="alerts" className="flex-1 font-mono text-xs">
                Alerts ({snapshot.notifications.length})
              </TabsTrigger>
              <TabsTrigger
                value="reminders"
                className="flex-1 font-mono text-xs"
              >
                Reminders Log ({snapshot.upcomingReminders.length})
              </TabsTrigger>
            </TabsList>

            <TabsContent value="alerts">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/60 pb-2">
                <Switch
                  checked={browserAlertsEnabled}
                  onCheckedChange={(c) => void handleToggleBrowserAlerts(c)}
                  label="Browser Alerts"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={snapshot.unreadCount === 0 || isPending}
                  onClick={handleMarkAllRead}
                  className="h-7 gap-1 px-2.5 font-mono text-2xs text-arc hover:text-ink disabled:opacity-40"
                >
                  <CheckCheck className="size-3.5" aria-hidden="true" />
                  Mark all read
                </Button>
              </div>

              {browserPermissionHint && (
                <p className="font-mono text-2xs text-ink">
                  {browserPermissionHint}
                </p>
              )}

              <div className="max-h-[calc(100dvh-13.5rem)] space-y-2.5 overflow-y-auto pr-0.5">
                {snapshot.notifications.length === 0 ? (
                  <div className="space-y-1 rounded-xl border border-line bg-bg/60 p-8 text-center">
                    <p className="font-display text-lg text-ink uppercase">
                      All clear
                    </p>
                    <p className="font-mono text-xs text-mute">
                      AI reminders, due task nudges, and habit check-ins appear
                      here and on Telegram.
                    </p>
                  </div>
                ) : (
                  <ul className="space-y-2.5">
                    {snapshot.notifications.map((item) => {
                      const isUnread = !item.webReadAt;
                      return (
                        <li
                          key={item.id}
                          className={cn(
                            "space-y-2 rounded-xl border p-3 transition-colors",
                            item.priority === "urgent"
                              ? "border-danger/55 bg-danger/10"
                              : item.priority === "high"
                                ? "border-line-strong bg-cd-surface-2"
                                : "border-line bg-bg/70",
                            isUnread && "ring-1 ring-arc/30",
                          )}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                              {isUnread && (
                                <span
                                  aria-label="Unread"
                                  className="size-2 shrink-0 rounded-full bg-arc"
                                />
                              )}
                              <Badge className="border-line bg-surface font-mono text-3xs text-ink-soft">
                                {formatKindLabel(item.kind)}
                              </Badge>
                              <Badge className="border-arc/40 bg-arc/10 font-mono text-3xs text-arc">
                                Web
                              </Badge>
                              {item.telegramSentAt ? (
                                <Badge className="border-emerald/45 bg-emerald/10 font-mono text-3xs text-emerald">
                                  Telegram ✓
                                </Badge>
                              ) : item.telegramError ? (
                                <Badge className="border-danger/45 bg-danger/10 font-mono text-3xs text-danger">
                                  Telegram !
                                </Badge>
                              ) : null}
                              {item.aiGenerated && (
                                <Badge className="gap-0.5 border-line-strong bg-ink/10 font-mono text-3xs text-ink">
                                  <Sparkles
                                    className="size-2.5"
                                    aria-hidden="true"
                                  />
                                  AI
                                </Badge>
                              )}
                            </div>
                            <span className="shrink-0 font-mono text-3xs text-mute tabular-nums">
                              {formatIstDateTime(item.createdAt)}
                            </span>
                          </div>

                          <div className="space-y-0.5">
                            <p className="text-xs font-semibold text-ink">
                              {item.title}
                            </p>
                            <p className="text-xs/relaxed text-ink-body">
                              {item.body}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 pt-0.5">
                            {item.sourceType === "task" && item.sourceId && (
                              <Button
                                type="button"
                                size="sm"
                                disabled={isPending}
                                onClick={() =>
                                  handleCompleteTaskFromAlert(
                                    item.id,
                                    item.sourceId!,
                                  )
                                }
                                className="h-7 gap-1 bg-emerald px-2.5 font-mono text-2xs font-bold text-bg hover:bg-emerald/90"
                              >
                                <Check className="size-3" aria-hidden="true" />
                                Complete Task
                              </Button>
                            )}

                            {item.sourceType === "habit" && item.sourceId && (
                              <Button
                                type="button"
                                size="sm"
                                disabled={isPending}
                                onClick={() =>
                                  handleLogHabitFromAlert(
                                    item.id,
                                    item.sourceId!,
                                  )
                                }
                                className="h-7 gap-1 bg-emerald px-2.5 font-mono text-2xs font-bold text-bg hover:bg-emerald/90"
                              >
                                <Check className="size-3" aria-hidden="true" />
                                Log Habit
                              </Button>
                            )}

                            {item.actionHref && (
                              <Link
                                href={item.actionHref}
                                onClick={closeDrawer}
                                className="inline-flex items-center gap-1 rounded-sm border border-line px-2 py-1 font-mono text-2xs text-ink-soft hover:border-arc/50 hover:text-arc"
                              >
                                Open
                                <ExternalLink
                                  className="size-2.5"
                                  aria-hidden="true"
                                />
                              </Link>
                            )}

                            {isUnread && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={isPending}
                                onClick={() => handleMarkRead(item.id)}
                                className="h-7 px-2 font-mono text-2xs text-mute hover:text-ink"
                              >
                                Mark read
                              </Button>
                            )}

                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={isPending}
                              onClick={() => handleDismissNotification(item.id)}
                              aria-label={`Dismiss notification: ${item.title}`}
                              className="ml-auto h-7 px-2 font-mono text-2xs text-mute hover:text-danger"
                            >
                              Dismiss
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </TabsContent>

            <TabsContent value="reminders">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/60 pb-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setReminderFilter("pending")}
                    className={cn(
                      "cursor-pointer rounded-md border px-2.5 py-1 font-mono text-2xs",
                      reminderFilter === "pending"
                        ? "border-line-strong bg-ink/10 font-bold text-ink"
                        : "border-transparent text-mute hover:text-ink",
                    )}
                  >
                    Pending ({snapshot.upcomingReminders.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setReminderFilter("completed")}
                    className={cn(
                      "cursor-pointer rounded-md border px-2.5 py-1 font-mono text-2xs",
                      reminderFilter === "completed"
                        ? "border-line-strong bg-ink/10 font-bold text-ink"
                        : "border-transparent text-mute hover:text-ink",
                    )}
                  >
                    Completed ({snapshot.completedReminders.length})
                  </button>
                </div>

                <Button
                  type="button"
                  size="sm"
                  onClick={() =>
                    setShowAddReminder((prev) => {
                      const next = !prev;
                      if (next) {
                        setNewTriggerAt(
                          (cur) => cur || defaultTriggerLocalInput(),
                        );
                      }
                      return next;
                    })
                  }
                  className="h-7 gap-1 border-arc/50 bg-arc/10 px-2.5 font-mono text-2xs text-arc hover:bg-arc/20"
                >
                  <Plus className="size-3" aria-hidden="true" />
                  Add Reminder
                </Button>
              </div>

              {showAddReminder && (
                <form
                  onSubmit={handleCreateReminder}
                  className="space-y-2.5 rounded-xl border border-line bg-bg/80 p-3"
                >
                  <div className="space-y-1">
                    <label
                      htmlFor="notif-reminder-message"
                      className="block font-mono text-2xs text-mute"
                    >
                      Message
                    </label>
                    <Input
                      id="notif-reminder-message"
                      value={newMessage}
                      onChange={(e) => setNewMessage(e.target.value)}
                      placeholder="e.g. Review cloud billing before Friday"
                      required
                      className="h-8 font-mono text-xs"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <div className="space-y-1">
                      <label
                        htmlFor="notif-reminder-due"
                        className="block font-mono text-2xs text-mute"
                      >
                        Due (IST)
                      </label>
                      <Input
                        id="notif-reminder-due"
                        type="datetime-local"
                        value={newTriggerAt}
                        onChange={(e) => setNewTriggerAt(e.target.value)}
                        required
                        className="h-8 font-mono text-2xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor="notif-reminder-recurrence"
                        className="block font-mono text-2xs text-mute"
                      >
                        Recurrence
                      </label>
                      <select
                        id="notif-reminder-recurrence"
                        value={newRecurrence}
                        onChange={(e) =>
                          setNewRecurrence(
                            e.target.value as "once" | "daily" | "weekly",
                          )
                        }
                        className="jarvis-select h-8 w-full rounded-md border border-line bg-bg px-2 font-mono text-xs text-ink"
                      >
                        <option value="once">Once</option>
                        <option value="daily">Daily</option>
                        <option value="weekly">Weekly</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor="notif-reminder-category"
                        className="block font-mono text-2xs text-mute"
                      >
                        Category
                      </label>
                      <select
                        id="notif-reminder-category"
                        value={newCategory}
                        onChange={(e) =>
                          setNewCategory(
                            e.target.value as
                              "general" | "task" | "habit" | "finance",
                          )
                        }
                        className="jarvis-select h-8 w-full rounded-md border border-line bg-bg px-2 font-mono text-xs text-ink"
                      >
                        <option value="general">General</option>
                        <option value="task">Task</option>
                        <option value="habit">Habit</option>
                        <option value="finance">Finance</option>
                      </select>
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setShowAddReminder(false)}
                      className="h-7 px-2.5 font-mono text-2xs text-mute"
                    >
                      Cancel
                    </Button>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={isPending || !newMessage.trim()}
                      className="h-7 bg-cd-btn-bg px-3 font-mono text-2xs font-bold text-bg hover:bg-white"
                    >
                      Save Reminder
                    </Button>
                  </div>
                </form>
              )}

              <div
                tabIndex={0}
                role="region"
                aria-labelledby={reminderTableCaptionId}
                className="notification-reminders-wrap max-h-[calc(100dvh-16rem)] rounded-xl border border-line bg-bg/50"
              >
                {displayedReminders.length === 0 ? (
                  <p
                    id={reminderTableCaptionId}
                    className="p-6 text-center font-mono text-xs text-mute"
                  >
                    {reminderFilter === "pending"
                      ? "No upcoming reminders logged by AI, voice, Telegram, or admin."
                      : "No completed reminders yet."}
                  </p>
                ) : (
                  <table className="notification-reminders-table text-left text-xs">
                    <caption id={reminderTableCaptionId} className="sr-only">
                      {reminderFilter === "pending"
                        ? "Pending AI and manual reminders"
                        : "Completed reminders"}
                    </caption>
                    <thead className="bg-surface font-mono text-3xs tracking-wider text-mute uppercase">
                      <tr>
                        <th
                          scope="col"
                          className="border-b border-line px-3 py-2"
                        >
                          Reminder
                        </th>
                        <th
                          scope="col"
                          className="border-b border-line px-3 py-2"
                        >
                          Due (IST)
                        </th>
                        <th
                          scope="col"
                          className="border-b border-line px-3 py-2"
                        >
                          Recur
                        </th>
                        <th
                          scope="col"
                          className="border-b border-line px-3 py-2"
                        >
                          Source
                        </th>
                        <th
                          scope="col"
                          className="border-b border-line px-3 py-2 text-right"
                        >
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line/60">
                      {displayedReminders.map((rem) => (
                        <tr key={rem.id} className="hover:bg-surface/40">
                          <th
                            scope="row"
                            className="px-3 py-2 align-top font-medium text-ink"
                          >
                            <div className="space-y-0.5">
                              <p className="leading-snug">
                                {rem.message || rem.title}
                              </p>
                              {rem.category && rem.category !== "general" && (
                                <span className="inline-block font-mono text-3xs text-arc uppercase">
                                  {rem.category}
                                </span>
                              )}
                            </div>
                          </th>
                          <td
                            data-label="Due"
                            className="px-3 py-2 align-top font-mono text-2xs whitespace-nowrap text-ink tabular-nums"
                          >
                            <span className="inline-flex items-center gap-1">
                              <Clock className="size-3" aria-hidden="true" />
                              {formatIstDateTime(rem.dueAt)}
                            </span>
                          </td>
                          <td
                            data-label="Recur"
                            className="px-3 py-2 align-top font-mono text-2xs text-ink-soft capitalize"
                          >
                            {rem.recurrence}
                          </td>
                          <td
                            data-label="Source"
                            className="px-3 py-2 align-top font-mono text-3xs uppercase"
                          >
                            <Badge className="border-line bg-surface font-mono text-3xs text-ink uppercase">
                              {rem.source || "ai"}
                            </Badge>
                          </td>
                          <td
                            data-label="Actions"
                            className="px-3 py-2 text-right align-top"
                          >
                            <div className="inline-flex items-center gap-1">
                              {!rem.isCompleted && (
                                <button
                                  type="button"
                                  disabled={isPending}
                                  onClick={() => handleCompleteReminder(rem.id)}
                                  aria-label={`Complete reminder: ${rem.message || rem.title}`}
                                  className="cursor-pointer rounded-sm p-1 text-emerald hover:bg-emerald/15 disabled:opacity-40"
                                >
                                  <Check
                                    className="size-3.5"
                                    aria-hidden="true"
                                  />
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={isPending}
                                onClick={() => handleDeleteReminder(rem.id)}
                                aria-label={`Delete reminder: ${rem.message || rem.title}`}
                                className="cursor-pointer rounded-sm p-1 text-mute hover:bg-danger/10 hover:text-danger disabled:opacity-40"
                              >
                                <Trash2
                                  className="size-3.5"
                                  aria-hidden="true"
                                />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </TabsContent>
          </Tabs>
        </div>
      </dialog>
    </NotificationCenterContext.Provider>
  );
}

/**
 * Bell trigger button rendered in AdminShell (desktop rail + mobile header).
 */
export function NotificationBellButton({
  compact = false,
}: {
  compact?: boolean;
}) {
  const ctx = useContext(NotificationCenterContext);
  if (!ctx) return null;

  const badgeText = ctx.unreadCount > 99 ? "99+" : String(ctx.unreadCount);

  return (
    <button
      type="button"
      onClick={ctx.openDrawer}
      aria-label={
        ctx.unreadCount > 0
          ? `Open Notification Center (${ctx.unreadCount} unread)`
          : "Open Notification Center"
      }
      data-testid="notification-bell-button"
      className={cn(
        "relative inline-flex cursor-pointer items-center justify-center rounded-lg border border-line bg-bg/70 text-ink-soft transition-colors hover:border-ink/40 hover:text-ink focus-visible:outline-2 focus-visible:outline-ink",
        compact ? "size-8" : "h-8 gap-1.5 px-2.5 font-mono text-xs",
      )}
    >
      <Bell className="size-3.5 shrink-0" aria-hidden="true" />
      {!compact && <span className="sr-only">Notifications</span>}
      {ctx.unreadCount > 0 && (
        <span
          data-testid="notification-unread-badge"
          className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-cd-btn-bg px-1 font-mono text-3xs font-bold text-bg tabular-nums"
        >
          {badgeText}
        </span>
      )}
    </button>
  );
}
