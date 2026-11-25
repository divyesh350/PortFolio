/**
 * @file route.ts
 * @description Authenticated polling & visibility-sync endpoint for the global
 *              admin Notification Center. Synchronizes due DB reminders into
 *              `JarvisNotification` and returns unread badge counts, alert feed,
 *              and pending/completed reminders.
 *
 * @responsibilities
 * - Verify admin JWT session via requireAdminSession().
 * - Sync due DB Reminder rows into JarvisNotification without advancing them.
 * - Return `{ unreadCount, notifications, upcomingReminders, completedReminders }` with `no-store`.
 *
 * @dependencies
 * - next/server: NextResponse
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/notification-repository.ts
 * - src/server/jarvis/reminder-repository.ts
 *
 * @usedBy
 * - src/components/admin/notifications/notification-center.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import {
  getUnreadWebNotificationCount,
  listWebNotifications,
  syncDueRemindersToNotifications,
} from "@/server/jarvis/notification-repository";
import { listReminders } from "@/server/jarvis/reminder-repository";

export async function GET() {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await syncDueRemindersToNotifications().catch(() => []);

    const [unreadCount, notifications, upcomingReminders, completedReminders] =
      await Promise.all([
        getUnreadWebNotificationCount(),
        listWebNotifications({ limit: 40 }),
        listReminders("pending"),
        listReminders("completed"),
      ]);

    return NextResponse.json(
      {
        unreadCount,
        notifications,
        upcomingReminders,
        completedReminders: completedReminders.slice(0, 25),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.warn("[AdminNotifications] Failed loading notifications:", err);
    return NextResponse.json(
      {
        unreadCount: 0,
        notifications: [],
        upcomingReminders: [],
        completedReminders: [],
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
}
