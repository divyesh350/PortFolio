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
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return `${new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date)} IST`;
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
          aria-label="Live JARVIS notifications"
          className="fixed bottom-4 right-4 z-40 flex flex-col gap-2 w-[min(360px,calc(100vw-2rem))]"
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
              className="notification-toast rounded-xl border border-amber/60 bg-surface/95 backdrop-blur-md p-3 shadow-2xl space-y-1.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <BellRing
                    className="size-3.5 text-amber shrink-0"
                    aria-hidden="true"
                  />
                  <p className="text-xs font-mono font-bold text-ink truncate">
                    {toast.title}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setToasts((prev) => prev.filter((t) => t.id !== toast.id))
                  }
                  aria-label={`Close notification: ${toast.title}`}
                  className="text-mute hover:text-ink p-0.5 rounded focus-visible:outline-2 focus-visible:outline-gold cursor-pointer"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              </div>
              <p className="text-xs text-ink-body leading-snug line-clamp-2">
                {toast.body}
              </p>
              <div className="flex items-center justify-between pt-0.5">
                <span className="text-[10px] font-mono text-mute tabular-nums">
                  {formatIstDateTime(toast.createdAt)}
                </span>
                <button
                  type="button"
                  onClick={openDrawer}
                  className="text-[10px] font-mono font-bold text-arc hover:underline cursor-pointer"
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
          <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3.5 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <Bell className="size-4 text-gold shrink-0" aria-hidden="true" />
              <h1
                id={headingId}
                className="font-display text-xl font-black uppercase tracking-wider text-gold"
              >
                Notification Center
              </h1>
              {snapshot.unreadCount > 0 && (
                <Badge className="border-amber/50 bg-amber/15 text-amber font-mono text-[10px] tabular-nums">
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
                "mx-4 mt-3 rounded-lg border px-3 py-1.5 text-xs font-mono",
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
            className="flex flex-1 flex-col min-h-0 px-4 pt-3 pb-4"
          >
            <TabsList className="mb-3 w-full sm:w-full shrink-0">
              <TabsTrigger value="alerts" className="font-mono text-xs flex-1">
                Alerts ({snapshot.notifications.length})
              </TabsTrigger>
              <TabsTrigger
                value="reminders"
                className="font-mono text-xs flex-1"
              >
                Reminders Log ({snapshot.upcomingReminders.length})
              </TabsTrigger>
            </TabsList>

            <TabsContent value="alerts">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-line/60">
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
                  className="h-7 px-2.5 text-[11px] font-mono text-arc hover:text-ink gap-1 disabled:opacity-40"
                >
                  <CheckCheck className="size-3.5" aria-hidden="true" />
                  Mark all read
                </Button>
              </div>

              {browserPermissionHint && (
                <p className="text-[11px] font-mono text-amber">
                  {browserPermissionHint}
                </p>
              )}

              <div className="max-h-[calc(100dvh-13.5rem)] overflow-y-auto space-y-2.5 pr-0.5">
                {snapshot.notifications.length === 0 ? (
                  <div className="rounded-xl border border-line bg-bg/60 p-8 text-center space-y-1">
                    <p className="font-display text-lg uppercase text-ink">
                      All clear
                    </p>
                    <p className="text-xs font-mono text-mute">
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
                            "rounded-xl border p-3 space-y-2 transition-colors",
                            item.priority === "urgent"
                              ? "border-danger/55 bg-danger/10"
                              : item.priority === "high"
                                ? "border-amber/50 bg-amber/5"
                                : "border-line bg-bg/70",
                            isUnread && "ring-1 ring-arc/30",
                          )}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                              {isUnread && (
                                <span
                                  aria-label="Unread"
                                  className="size-2 rounded-full bg-arc shrink-0"
                                />
                              )}
                              <Badge className="border-line bg-surface text-ink-soft font-mono text-[10px]">
                                {formatKindLabel(item.kind)}
                              </Badge>
                              <Badge className="border-arc/40 bg-arc/10 text-arc font-mono text-[10px]">
                                Web
                              </Badge>
                              {item.telegramSentAt ? (
                                <Badge className="border-emerald/45 bg-emerald/10 text-emerald font-mono text-[10px]">
                                  Telegram ✓
                                </Badge>
                              ) : item.telegramError ? (
                                <Badge className="border-danger/45 bg-danger/10 text-danger font-mono text-[10px]">
                                  Telegram !
                                </Badge>
                              ) : null}
                              {item.aiGenerated && (
                                <Badge className="border-gold/45 bg-gold/10 text-gold font-mono text-[10px] gap-0.5">
                                  <Sparkles
                                    className="size-2.5"
                                    aria-hidden="true"
                                  />
                                  AI
                                </Badge>
                              )}
                            </div>
                            <span className="text-[10px] font-mono text-mute shrink-0 tabular-nums">
                              {formatIstDateTime(item.createdAt)}
                            </span>
                          </div>

                          <div className="space-y-0.5">
                            <p className="text-xs font-semibold text-ink">
                              {item.title}
                            </p>
                            <p className="text-xs text-ink-body leading-relaxed">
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
                                className="h-7 px-2.5 text-[11px] font-mono bg-emerald text-bg font-bold hover:bg-emerald/90 gap-1"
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
                                className="h-7 px-2.5 text-[11px] font-mono bg-emerald text-bg font-bold hover:bg-emerald/90 gap-1"
                              >
                                <Check className="size-3" aria-hidden="true" />
                                Log Habit
                              </Button>
                            )}

                            {item.actionHref && (
                              <Link
                                href={item.actionHref}
                                onClick={closeDrawer}
                                className="inline-flex items-center gap-1 rounded border border-line px-2 py-1 text-[11px] font-mono text-ink-soft hover:border-arc/50 hover:text-arc"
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
                                className="h-7 px-2 text-[11px] font-mono text-mute hover:text-ink"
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
                              className="h-7 px-2 text-[11px] font-mono text-mute hover:text-danger ml-auto"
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
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-line/60">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setReminderFilter("pending")}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-[11px] font-mono cursor-pointer border",
                      reminderFilter === "pending"
                        ? "border-gold/50 bg-gold/15 text-gold font-bold"
                        : "border-transparent text-mute hover:text-ink",
                    )}
                  >
                    Pending ({snapshot.upcomingReminders.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setReminderFilter("completed")}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-[11px] font-mono cursor-pointer border",
                      reminderFilter === "completed"
                        ? "border-gold/50 bg-gold/15 text-gold font-bold"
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
                  className="h-7 px-2.5 text-[11px] font-mono border-arc/50 bg-arc/10 text-arc hover:bg-arc/20 gap-1"
                >
                  <Plus className="size-3" aria-hidden="true" />
                  Add Reminder
                </Button>
              </div>

              {showAddReminder && (
                <form
                  onSubmit={handleCreateReminder}
                  className="rounded-xl border border-line bg-bg/80 p-3 space-y-2.5"
                >
                  <div className="space-y-1">
                    <label
                      htmlFor="notif-reminder-message"
                      className="block text-[11px] font-mono text-mute"
                    >
                      Message
                    </label>
                    <Input
                      id="notif-reminder-message"
                      value={newMessage}
                      onChange={(e) => setNewMessage(e.target.value)}
                      placeholder="e.g. Review cloud billing before Friday"
                      required
                      className="h-8 text-xs font-mono"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div className="space-y-1">
                      <label
                        htmlFor="notif-reminder-due"
                        className="block text-[11px] font-mono text-mute"
                      >
                        Due (IST)
                      </label>
                      <Input
                        id="notif-reminder-due"
                        type="datetime-local"
                        value={newTriggerAt}
                        onChange={(e) => setNewTriggerAt(e.target.value)}
                        required
                        className="h-8 text-[11px] font-mono"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor="notif-reminder-recurrence"
                        className="block text-[11px] font-mono text-mute"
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
                        className="jarvis-select w-full h-8 rounded-md border border-line bg-bg px-2 text-xs font-mono text-ink"
                      >
                        <option value="once">Once</option>
                        <option value="daily">Daily</option>
                        <option value="weekly">Weekly</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor="notif-reminder-category"
                        className="block text-[11px] font-mono text-mute"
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
                        className="jarvis-select w-full h-8 rounded-md border border-line bg-bg px-2 text-xs font-mono text-ink"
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
                      className="h-7 px-2.5 text-[11px] font-mono text-mute"
                    >
                      Cancel
                    </Button>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={isPending || !newMessage.trim()}
                      className="h-7 px-3 text-[11px] font-mono bg-gold text-bg font-bold hover:bg-gold/90"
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
                    className="p-6 text-center text-xs font-mono text-mute"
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
                    <thead className="bg-surface text-[10px] font-mono uppercase tracking-wider text-mute">
                      <tr>
                        <th
                          scope="col"
                          className="px-3 py-2 border-b border-line"
                        >
                          Reminder
                        </th>
                        <th
                          scope="col"
                          className="px-3 py-2 border-b border-line"
                        >
                          Due (IST)
                        </th>
                        <th
                          scope="col"
                          className="px-3 py-2 border-b border-line"
                        >
                          Recur
                        </th>
                        <th
                          scope="col"
                          className="px-3 py-2 border-b border-line"
                        >
                          Source
                        </th>
                        <th
                          scope="col"
                          className="px-3 py-2 border-b border-line text-right"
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
                            className="px-3 py-2 font-medium text-ink align-top"
                          >
                            <div className="space-y-0.5">
                              <p className="leading-snug">
                                {rem.message || rem.title}
                              </p>
                              {rem.category && rem.category !== "general" && (
                                <span className="inline-block text-[10px] font-mono uppercase text-arc">
                                  {rem.category}
                                </span>
                              )}
                            </div>
                          </th>
                          <td
                            data-label="Due"
                            className="px-3 py-2 font-mono text-[11px] text-amber whitespace-nowrap tabular-nums align-top"
                          >
                            <span className="inline-flex items-center gap-1">
                              <Clock className="size-3" aria-hidden="true" />
                              {formatIstDateTime(rem.dueAt)}
                            </span>
                          </td>
                          <td
                            data-label="Recur"
                            className="px-3 py-2 font-mono text-[11px] text-ink-soft capitalize align-top"
                          >
                            {rem.recurrence}
                          </td>
                          <td
                            data-label="Source"
                            className="px-3 py-2 font-mono text-[10px] uppercase align-top"
                          >
                            <Badge className="border-line bg-surface text-gold font-mono text-[10px] uppercase">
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
                                  className="rounded p-1 text-emerald hover:bg-emerald/15 cursor-pointer disabled:opacity-40"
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
                                className="rounded p-1 text-mute hover:text-danger hover:bg-danger/10 cursor-pointer disabled:opacity-40"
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
        "relative inline-flex items-center justify-center rounded-lg border border-line bg-bg/70 text-ink-soft hover:border-gold/60 hover:text-gold transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-gold",
        compact ? "h-8 w-8" : "h-8 px-2.5 gap-1.5 text-xs font-mono",
      )}
    >
      <Bell className="size-3.5 shrink-0" aria-hidden="true" />
      {!compact && <span className="sr-only">Notifications</span>}
      {ctx.unreadCount > 0 && (
        <span
          data-testid="notification-unread-badge"
          className="inline-flex min-w-4 h-4 items-center justify-center rounded-full bg-amber px-1 text-[10px] font-mono font-bold text-bg tabular-nums"
        >
          {badgeText}
        </span>
      )}
    </button>
  );
}
