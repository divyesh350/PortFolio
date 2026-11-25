/**
 * @file notification.validators.ts
 * @description Zod validation schemas for admin Notification Center actions and manual reminder CRUD.
 *
 * @responsibilities
 * - Validate notification IDs for read/dismiss operations.
 * - Validate manual reminder creation payloads (message, triggerAt, recurrence, category).
 * - Validate quick task completion and habit logging from notification actions.
 *
 * @dependencies
 * - zod: Runtime schema validation
 *
 * @usedBy
 * - src/server/actions/notification.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { z } from "zod";

export const notificationIdSchema = z.object({
  id: z.string().trim().min(1, "Notification ID is required."),
});

export const reminderIdSchema = z.object({
  id: z.string().trim().min(1, "Reminder ID is required."),
});

export const createManualReminderSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, "Reminder message is required.")
    .max(500, "Reminder message cannot exceed 500 characters."),
  triggerAt: z.string().trim().min(1, "Due date & time is required."),
  recurrence: z.enum(["once", "daily", "weekly"]).default("once"),
  category: z.enum(["general", "task", "habit", "finance"]).default("general"),
});

export const completeTaskFromNotificationSchema = z.object({
  notificationId: z.string().trim().min(1, "Notification ID is required."),
  taskId: z.string().trim().min(1, "Task ID is required."),
});

export const logHabitFromNotificationSchema = z.object({
  notificationId: z.string().trim().min(1, "Notification ID is required."),
  habitName: z.string().trim().min(1, "Habit name is required."),
});
