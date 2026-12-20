import { writeRecord } from "./records";
import { useState } from "react";
import { Reminder, Schedule } from "./life-os-model";

import type { useLifeData } from "./use-life-data";
export function useReminders({
  setNotice,
  fetchData,
}: Pick<ReturnType<typeof useLifeData>, "setNotice" | "fetchData">) {
  const [newScheduleName, setNewScheduleName] = useState("");
  const [newScheduleKind, setNewScheduleKind] = useState("briefing");
  const [newScheduleWeekdays, setNewScheduleWeekdays] = useState<string[]>([]);
  const [newScheduleStartTime, setNewScheduleStartTime] = useState("08:30");
  const [newScheduleVoiceBriefing, setNewScheduleVoiceBriefing] =
    useState(false);
  const [newScheduleSkill, setNewScheduleSkill] = useState("");
  const [newReminderTitle, setNewReminderTitle] = useState("");
  const [newReminderMessage, setNewReminderMessage] = useState("");
  const [newReminderDueAt, setNewReminderDueAt] = useState("");
  const [newReminderRecurrence, setNewReminderRecurrence] = useState("once");

  // --- Schedules ---
  const createSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newScheduleName.trim()) return;
    const res = await writeRecord(setNotice, "/api/life-os/schedules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newScheduleName.trim(),
        kind: newScheduleKind,
        weekdays: newScheduleWeekdays,
        startTime: newScheduleStartTime,
        voiceBriefing: newScheduleVoiceBriefing,
        skillSlug: newScheduleSkill || undefined,
      }),
    });
    if (res.ok) {
      setNewScheduleName("");
      setNewScheduleWeekdays([]);
      setNewScheduleSkill("");
      setNotice({ tone: "ok", text: "Schedule created." });
      await fetchData("schedules");
    }
  };

  const updateSchedule = async (
    schedule: Schedule,
    field: keyof Schedule,
    value: string | number | boolean | string[],
  ) => {
    const res = await writeRecord(
      setNotice,
      `/api/life-os/schedules/${schedule.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: value }),
      },
    );
    if (res.ok) await fetchData("schedules");
  };

  const deleteSchedule = async (id: string) => {
    const res = await writeRecord(setNotice, `/api/life-os/schedules/${id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Schedule deleted." });
      await fetchData("schedules");
    }
  };

  const runSchedule = async (schedule: Schedule) => {
    const res = await writeRecord(
      setNotice,
      `/api/life-os/schedules/${schedule.id}/run`,
      {
        method: "POST",
      },
    );
    if (res.ok) {
      setNotice({ tone: "ok", text: "Schedule triggered." });
      await fetchData("schedules");
    }
  };

  // --- Reminders ---
  const createReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newReminderTitle.trim() || !newReminderDueAt) return;
    const res = await writeRecord(setNotice, "/api/life-os/reminders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: newReminderTitle.trim(),
        message: newReminderMessage.trim() || undefined,
        dueAt: newReminderDueAt,
        recurrence: newReminderRecurrence,
      }),
    });
    if (res.ok) {
      setNewReminderTitle("");
      setNewReminderMessage("");
      setNewReminderDueAt("");
      setNewReminderRecurrence("once");
      setNotice({ tone: "ok", text: "Reminder created." });
      await fetchData("reminders");
    }
  };

  const updateReminder = async (
    reminder: Reminder,
    field: keyof Reminder,
    value: string | number | boolean,
  ) => {
    const res = await writeRecord(
      setNotice,
      `/api/life-os/reminders/${reminder.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: value }),
      },
    );
    if (res.ok) await fetchData("reminders");
  };

  const deleteReminder = async (id: string) => {
    const res = await writeRecord(setNotice, `/api/life-os/reminders/${id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setNotice({ tone: "ok", text: "Reminder deleted." });
      await fetchData("reminders");
    }
  };

  // --- Notifications ---
  const dismissNotification = async (id: string) => {
    const res = await writeRecord(
      setNotice,
      `/api/life-os/notifications/${id}/dismiss`,
      {
        method: "POST",
      },
    );
    if (res.ok) await fetchData("notifications");
  };
  return {
    createSchedule,
    newScheduleName,
    setNewScheduleName,
    newScheduleKind,
    setNewScheduleKind,
    newScheduleWeekdays,
    setNewScheduleWeekdays,
    newScheduleStartTime,
    setNewScheduleStartTime,
    newScheduleVoiceBriefing,
    setNewScheduleVoiceBriefing,
    newScheduleSkill,
    setNewScheduleSkill,
    updateSchedule,
    runSchedule,
    deleteSchedule,
    createReminder,
    newReminderTitle,
    setNewReminderTitle,
    newReminderMessage,
    setNewReminderMessage,
    newReminderDueAt,
    setNewReminderDueAt,
    newReminderRecurrence,
    setNewReminderRecurrence,
    updateReminder,
    deleteReminder,
    dismissNotification,
  };
}
