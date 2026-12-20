import { useAssistantName } from "@/context/assistant-name-context";
import React, { useRef, useState } from "react";
import {
  SchedulesHubClientData,
  SerializedReminder,
  SerializedScheduleWindow,
} from "./schedules-model";

export function useSchedulesWorkspace({
  initialData,
}: {
  initialData: SchedulesHubClientData;
}) {
  const { assistantName } = useAssistantName();
  const [data, setData] = useState<SchedulesHubClientData>(initialData);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  const windowDialogRef = useRef<HTMLDialogElement | null>(null);
  const reminderDialogRef = useRef<HTMLDialogElement | null>(null);

  const [editingWindowId, setEditingWindowId] = useState<string | null>(null);
  const [winName, setWinName] = useState("");
  const [winWeekdays, setWinWeekdays] = useState<string[]>([
    "mon",
    "wed",
    "fri",
  ]);
  const [winStart, setWinStart] = useState("19:30");
  const [winEnd, setWinEnd] = useState("");
  const [winVoice, setWinVoice] = useState(false);
  const [winRationale, setWinRationale] = useState("");

  const [editingReminderId, setEditingReminderId] = useState<string | null>(
    null,
  );
  const [remTitle, setRemTitle] = useState("");
  const [remMessage, setRemMessage] = useState("");
  const [remDueAt, setRemDueAt] = useState("");
  const [remRecurrence, setRemRecurrence] = useState<
    "once" | "daily" | "weekly"
  >("once");
  const [remRationale, setRemRationale] = useState("");

  function openNewWindowModal() {
    setEditingWindowId(null);
    setWinName("");
    setWinWeekdays(["mon", "tue", "wed", "thu", "fri"]);
    setWinStart("08:00");
    setWinEnd("");
    setWinVoice(false);
    setWinRationale("");
    windowDialogRef.current?.showModal();
  }

  function openEditWindowModal(w: SerializedScheduleWindow) {
    setEditingWindowId(w.id);
    setWinName(w.name);
    setWinWeekdays(w.weekdays.length > 0 ? w.weekdays : ["mon"]);
    setWinStart(w.startTime);
    setWinEnd(w.endTime ?? "");
    setWinVoice(w.voiceBriefing);
    setWinRationale(w.rationale ?? "");
    windowDialogRef.current?.showModal();
  }

  function openNewReminderModal() {
    setEditingReminderId(null);
    setRemTitle("");
    setRemMessage("");
    const tomorrow = new Date(Date.now() + 3600_000).toISOString().slice(0, 16);
    setRemDueAt(tomorrow);
    setRemRecurrence("once");
    setRemRationale("");
    reminderDialogRef.current?.showModal();
  }

  function openEditReminderModal(r: SerializedReminder) {
    setEditingReminderId(r.id);
    setRemTitle(r.title ?? "");
    setRemMessage(r.message);
    setRemDueAt(new Date(r.dueAt).toISOString().slice(0, 16));
    setRemRecurrence(
      r.recurrence === "daily" || r.recurrence === "weekly"
        ? r.recurrence
        : "once",
    );
    setRemRationale(r.rationale ?? "");
    reminderDialogRef.current?.showModal();
  }

  async function runApi(
    key: string,
    method: "PATCH" | "POST" | "DELETE",
    payload: Record<string, unknown>,
    successMsg?: string,
  ) {
    setBusyKey(key);
    setBanner(null);
    try {
      const res = await fetch("/api/admin/schedules", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Operation failed.");
      }
      setData({
        telemetry: json.telemetry,
        executionEngines: json.executionEngines,
        systemJobs: json.systemJobs,
        scheduleWindows: json.scheduleWindows,
        reminders: json.reminders,
        recentLogs: json.recentLogs,
      });
      if (successMsg) {
        setBanner({ type: "ok", text: successMsg });
      }
      return true;
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Schedule action failed.",
      });
      return false;
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSaveWindow(e: React.FormEvent) {
    e.preventDefault();
    if (editingWindowId) {
      const ok = await runApi(
        `win-save-${editingWindowId}`,
        "PATCH",
        {
          targetType: "schedule_window",
          id: editingWindowId,
          name: winName,
          weekdays: winWeekdays,
          startTime: winStart,
          endTime: winEnd.trim() ? winEnd.trim() : null,
          voiceBriefing: winVoice,
          rationale: winRationale.trim() || null,
        },
        `Updated schedule window "${winName}".`,
      );
      if (ok) windowDialogRef.current?.close();
    } else {
      const ok = await runApi(
        "win-create",
        "POST",
        {
          action: "create_window",
          name: winName,
          kind: "custom",
          weekdays: winWeekdays,
          startTime: winStart,
          ...(winEnd.trim() ? { endTime: winEnd.trim() } : {}),
          voiceBriefing: winVoice,
          rationale: winRationale.trim() || "Scheduled routine via Admin Hub",
        },
        `Created schedule window "${winName}".`,
      );
      if (ok) windowDialogRef.current?.close();
    }
  }

  async function handleSaveReminder(e: React.FormEvent) {
    e.preventDefault();
    if (editingReminderId) {
      const ok = await runApi(
        `rem-save-${editingReminderId}`,
        "PATCH",
        {
          targetType: "reminder",
          id: editingReminderId,
          title: remTitle.trim() || undefined,
          message: remMessage,
          dueAt: new Date(remDueAt).toISOString(),
          recurrence: remRecurrence,
          rationale: remRationale.trim() || null,
        },
        `Updated reminder.`,
      );
      if (ok) reminderDialogRef.current?.close();
    } else {
      const ok = await runApi(
        "rem-create",
        "POST",
        {
          action: "create_reminder",
          ...(remTitle.trim() ? { title: remTitle.trim() } : {}),
          message: remMessage,
          triggerAt: new Date(remDueAt).toISOString(),
          recurrence: remRecurrence,
          rationale:
            remRationale.trim() || "User-scheduled alert via Admin Hub",
        },
        `Created reminder.`,
      );
      if (ok) reminderDialogRef.current?.close();
    }
  }

  return {
    assistantName,
    openNewWindowModal,
    openNewReminderModal,
    banner,
    data,
    busyKey,
    runApi,
    openEditWindowModal,
    openEditReminderModal,
    windowDialogRef,
    handleSaveWindow,
    editingWindowId,
    winName,
    setWinName,
    winWeekdays,
    setWinWeekdays,
    winStart,
    setWinStart,
    winEnd,
    setWinEnd,
    winRationale,
    setWinRationale,
    winVoice,
    setWinVoice,
    reminderDialogRef,
    handleSaveReminder,
    editingReminderId,
    remTitle,
    setRemTitle,
    remMessage,
    setRemMessage,
    remDueAt,
    setRemDueAt,
    remRecurrence,
    setRemRecurrence,
    remRationale,
    setRemRationale,
  };
}
export type SchedulesWorkspace = ReturnType<typeof useSchedulesWorkspace>;
