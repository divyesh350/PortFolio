/**
 * @file calendar-service.ts
 * @description Google Calendar REST v3 service for JARVIS v8 (`Asia/Kolkata` timezone):
 *              list upcoming events, create events, fuzzy-patch events, queue deletions
 *              through `JarvisProposal`, execute approved deletes, and sync recurring
 *              `ScheduleWindow`s onto a secondary `"JARVIS OS"` Google Calendar.
 *
 * @responsibilities
 * - List calendar events formatted in IST (`Asia/Kolkata`) without exposing raw IDs to prose.
 * - Create and update calendar events via lightweight native `fetch` (`googleAuthorizedFetch`).
 * - Queue calendar deletions via `JarvisProposal` (`kind: "delete_calendar_event"`) and execute
 *   ONLY upon explicit approval.
 * - Provision and sync secondary `"JARVIS OS"` calendar from active `ScheduleWindow` rows,
 *   saving `googleCalendarSyncId` onto `JarvisSettings`.
 *
 * @dependencies
 * - ../formatters/outbound-formatter: stripInternalIds
 * - ../life-os/entity-resolver: resolveEntityByFuzzyTitle
 * - ../profile-repository: listScheduleWindows, normalizeWeekdays
 * - ../proposal-repository: createProposal
 * - ../voice-settings-repository: getJarvisSettings, updateGoogleWorkspaceSettings
 * - ./google-auth: googleAuthorizedFetch
 *
 * @usedBy
 * - src/server/jarvis/tool-orchestrator.ts
 * - src/server/jarvis/proposal-repository.ts
 * - src/server/jarvis/briefing-dispatcher.ts
 * - tests/jarvis-v8-m3.test.ts
 *
 * @author Divyesh
 * @created 2026-12-01
 */

import { stripInternalIds } from "../formatters/outbound-formatter";
import { resolveEntityByFuzzyTitle } from "../life-os/entity-resolver";
import {
  listScheduleWindows,
  normalizeWeekdays,
  type ProfilePrismaClient,
  type ScheduleWindowRecord,
} from "../profile-repository";
import {
  createProposal,
  type JarvisProposalRecord,
  type ProposalPrismaClient,
} from "../proposal-repository";
import {
  getJarvisSettings,
  updateGoogleWorkspaceSettings,
  type OptionalJarvisSettingsPrismaClient,
} from "../voice-settings-repository";
import {
  googleAuthorizedFetch,
  type GoogleRedisClient,
  type OptionalGooglePrismaClient,
} from "./google-auth";

const CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3";
const IST_TIMEZONE = "Asia/Kolkata";
const JARVIS_OS_CALENDAR_NAME = "JARVIS OS";

const WEEKDAY_TO_RRULE_BYDAY: Record<string, string> = {
  mon: "MO",
  tue: "TU",
  wed: "WE",
  thu: "TH",
  fri: "FR",
  sat: "SA",
  sun: "SU",
};

export interface GoogleCalendarEventItem {
  id: string;
  calendarId: string;
  summary: string;
  description?: string | null;
  location?: string | null;
  startIso: string;
  endIso: string;
  startIst: string;
  endIst: string;
  htmlLink?: string | null;
}

export interface GoogleCalendarDeps {
  prisma?: OptionalGooglePrismaClient &
    Partial<ProposalPrismaClient> &
    Partial<ProfilePrismaClient> &
    OptionalJarvisSettingsPrismaClient;
  redis?: GoogleRedisClient | null;
  fetchImpl?: typeof fetch;
  now?: Date;
}

function formatIstLabel(isoOrDate: string | undefined): string {
  if (!isoOrDate) return "All day";
  const dt = new Date(isoOrDate);
  if (Number.isNaN(dt.getTime())) return isoOrDate;
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrDate.trim())) {
    return `${isoOrDate} (All day)`;
  }
  return (
    new Intl.DateTimeFormat("en-IN", {
      timeZone: IST_TIMEZONE,
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(dt) + " IST"
  );
}

interface RawGoogleEvent {
  id?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  status?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  extendedProperties?: { private?: Record<string, string> };
}

function mapRawGoogleEvent(
  raw: RawGoogleEvent,
  calendarId: string,
): GoogleCalendarEventItem | null {
  if (!raw.id || raw.status === "cancelled") return null;
  const startIso = raw.start?.dateTime ?? raw.start?.date ?? "";
  const endIso = raw.end?.dateTime ?? raw.end?.date ?? startIso;
  const cleanSummary = stripInternalIds(raw.summary || "Untitled event").trim();
  return {
    id: raw.id,
    calendarId,
    summary: cleanSummary || "Untitled event",
    ...(raw.description
      ? { description: stripInternalIds(raw.description).slice(0, 400) }
      : {}),
    ...(raw.location ? { location: stripInternalIds(raw.location) } : {}),
    startIso,
    endIso,
    startIst: formatIstLabel(startIso),
    endIst: formatIstLabel(endIso),
    ...(raw.htmlLink ? { htmlLink: raw.htmlLink } : {}),
  };
}

export function getTodayIstWindowBounds(now = new Date()): {
  timeMinIso: string;
  timeMaxIso: string;
  istDateLabel: string;
} {
  const istParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: IST_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  return {
    istDateLabel: istParts,
    timeMinIso: `${istParts}T00:00:00+05:30`,
    timeMaxIso: `${istParts}T23:59:59+05:30`,
  };
}

function getDefaultWindowBounds(
  now = new Date(),
  daysAhead = 7,
): {
  timeMinIso: string;
  timeMaxIso: string;
} {
  const istParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: IST_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const startOfToday = new Date(`${istParts}T00:00:00+05:30`);
  const end = new Date(startOfToday.getTime() + daysAhead * 86_400_000 - 1);
  return {
    timeMinIso: startOfToday.toISOString(),
    timeMaxIso: end.toISOString(),
  };
}

function ensureIsoWithIstOffset(rawIso: string): string {
  const trimmed = rawIso.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  if (/([zZ]|[+-]\d{2}:\d{2})$/.test(trimmed)) {
    return trimmed;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(trimmed)) {
    return `${trimmed.length === 16 ? `${trimmed}:00` : trimmed}+05:30`;
  }
  const dt = new Date(trimmed);
  if (!Number.isNaN(dt.getTime())) {
    return dt.toISOString();
  }
  return trimmed;
}

/**
 * Lists upcoming Google Calendar events in `Asia/Kolkata`, optionally filtering by search query.
 */
export async function listCalendarEvents(
  params: {
    calendarId?: string;
    timeMinIso?: string;
    timeMaxIso?: string;
    daysAhead?: number;
    query?: string;
    maxResults?: number;
  } = {},
  deps?: GoogleCalendarDeps,
): Promise<GoogleCalendarEventItem[]> {
  const calendarId = params.calendarId?.trim() || "primary";
  const bounds = getDefaultWindowBounds(deps?.now, params.daysAhead ?? 7);
  const timeMin = ensureIsoWithIstOffset(
    params.timeMinIso ?? bounds.timeMinIso,
  );
  const timeMax = ensureIsoWithIstOffset(
    params.timeMaxIso ?? bounds.timeMaxIso,
  );

  const url = new URL(
    `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events`,
  );
  url.searchParams.set("singleEvents", "true");
  url.searchParams.set("orderBy", "startTime");
  url.searchParams.set("timeZone", IST_TIMEZONE);
  url.searchParams.set("timeMin", timeMin);
  url.searchParams.set("timeMax", timeMax);
  url.searchParams.set("maxResults", String(params.maxResults ?? 15));
  if (params.query?.trim()) {
    url.searchParams.set("q", params.query.trim());
  }

  const res = await googleAuthorizedFetch(
    url.toString(),
    { method: "GET" },
    deps,
  );
  const json = (await res.json().catch(() => null)) as {
    items?: RawGoogleEvent[];
    error?: { message?: string };
  } | null;

  if (!res.ok) {
    throw new Error(
      json?.error?.message ||
        `Google Calendar list failed (HTTP ${res.status}).`,
    );
  }

  return (json?.items ?? [])
    .map((item) => mapRawGoogleEvent(item, calendarId))
    .filter((item): item is GoogleCalendarEventItem => item !== null);
}

export interface TodayAgendaItem {
  calendarLabel: "Primary" | "JARVIS OS";
  calendarId: string;
  summary: string;
  startIso: string;
  startIst: string;
  endIst: string;
  location?: string | null;
}

/**
 * Lists today's events on primary and JARVIS OS calendars (when configured).
 */
export async function listTodayAgendaEvents(
  deps?: GoogleCalendarDeps,
): Promise<{ connected: boolean; items: TodayAgendaItem[] }> {
  const { getJarvisSettings } = await import("../voice-settings-repository");
  const settings = await getJarvisSettings(deps?.prisma as never).catch(
    () => null,
  );
  const jarvisCalId = settings?.googleCalendarSyncId?.trim() || null;
  const bounds = getTodayIstWindowBounds(deps?.now);
  const listParams = {
    timeMinIso: bounds.timeMinIso,
    timeMaxIso: bounds.timeMaxIso,
    maxResults: 25,
  };

  try {
    await googleAuthorizedFetch(
      `${CALENDAR_API_BASE}/users/me/calendarList?maxResults=1`,
      { method: "GET" },
      deps,
    );
  } catch {
    return { connected: false, items: [] };
  }

  const items: TodayAgendaItem[] = [];
  const primary = await listCalendarEvents(
    { ...listParams, calendarId: "primary" },
    deps,
  );
  for (const ev of primary) {
    items.push({
      calendarLabel: "Primary",
      calendarId: "primary",
      summary: ev.summary,
      startIso: ev.startIso,
      startIst: ev.startIst,
      endIst: ev.endIst,
      location: ev.location,
    });
  }

  if (jarvisCalId) {
    const jarvisEvents = await listCalendarEvents(
      { ...listParams, calendarId: jarvisCalId },
      deps,
    );
    for (const ev of jarvisEvents) {
      items.push({
        calendarLabel: "JARVIS OS",
        calendarId: jarvisCalId,
        summary: ev.summary,
        startIso: ev.startIso,
        startIst: ev.startIst,
        endIst: ev.endIst,
        location: ev.location,
      });
    }
  }

  items.sort(
    (a, b) =>
      new Date(a.startIso).getTime() - new Date(b.startIso).getTime() ||
      a.summary.localeCompare(b.summary),
  );

  return { connected: true, items };
}

/**
 * Creates a Google Calendar event in `Asia/Kolkata` timezone.
 */
export async function createCalendarEvent(
  input: {
    summary: string;
    startIso: string;
    endIso?: string;
    description?: string;
    location?: string;
    calendarId?: string;
  },
  deps?: GoogleCalendarDeps,
): Promise<{ ok: true; event: GoogleCalendarEventItem }> {
  const calendarId = input.calendarId?.trim() || "primary";
  const normalizedStart = ensureIsoWithIstOffset(input.startIso);
  let normalizedEnd = input.endIso
    ? ensureIsoWithIstOffset(input.endIso)
    : undefined;

  if (!normalizedEnd) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(normalizedStart)) {
      const nextDay = new Date(`${normalizedStart}T00:00:00Z`);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      normalizedEnd = nextDay.toISOString().slice(0, 10);
    } else {
      const endDt = new Date(new Date(normalizedStart).getTime() + 60 * 60_000);
      normalizedEnd = Number.isNaN(endDt.getTime())
        ? normalizedStart
        : endDt.toISOString();
    }
  }

  const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(normalizedStart);
  const payload = {
    summary: stripInternalIds(input.summary).trim(),
    ...(input.description
      ? { description: stripInternalIds(input.description).trim() }
      : {}),
    ...(input.location
      ? { location: stripInternalIds(input.location).trim() }
      : {}),
    start: isDateOnly
      ? { date: normalizedStart }
      : { dateTime: normalizedStart, timeZone: IST_TIMEZONE },
    end: isDateOnly
      ? { date: normalizedEnd }
      : { dateTime: normalizedEnd, timeZone: IST_TIMEZONE },
  };

  const url = `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events`;
  const res = await googleAuthorizedFetch(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    deps,
  );
  const json = (await res.json().catch(() => null)) as RawGoogleEvent & {
    error?: { message?: string };
  };

  if (!res.ok) {
    throw new Error(
      json?.error?.message ||
        `Google Calendar create failed (HTTP ${res.status}).`,
    );
  }

  const mapped = mapRawGoogleEvent(json, calendarId);
  if (!mapped) {
    throw new Error("Google Calendar create succeeded but returned no event.");
  }
  return { ok: true, event: mapped };
}

async function resolveCalendarEventTarget(
  eventQueryOrId: string,
  calendarId: string,
  deps?: GoogleCalendarDeps,
): Promise<
  | { status: "matched"; event: GoogleCalendarEventItem }
  | { status: "ambiguous"; titles: string[] }
  | { status: "none" }
> {
  const candidates = await listCalendarEvents(
    { calendarId, daysAhead: 30, maxResults: 30 },
    deps,
  );
  const exactId = candidates.find((c) => c.id === eventQueryOrId.trim());
  if (exactId) {
    return { status: "matched", event: exactId };
  }

  const fuzzy = resolveEntityByFuzzyTitle(
    "task",
    eventQueryOrId,
    candidates.map((c) => ({ id: c.id, title: c.summary })),
    { requireConfirmationOnWeakMatch: true },
  );

  if (fuzzy.status === "matched" && fuzzy.matched) {
    const matched = candidates.find((c) => c.id === fuzzy.matched!.id);
    if (matched) return { status: "matched", event: matched };
  }
  if (fuzzy.status === "ambiguous") {
    return {
      status: "ambiguous",
      titles: fuzzy.candidates.slice(0, 4).map((c) => c.title),
    };
  }
  return { status: "none" };
}

/**
 * Updates an existing Google Calendar event using exact event ID or fuzzy summary lookup.
 */
export async function updateCalendarEvent(
  input: {
    eventQueryOrId: string;
    summary?: string;
    startIso?: string;
    endIso?: string;
    description?: string;
    location?: string;
    calendarId?: string;
  },
  deps?: GoogleCalendarDeps,
): Promise<
  { ok: true; event: GoogleCalendarEventItem } | { ok: false; error: string }
> {
  const calendarId = input.calendarId?.trim() || "primary";
  const resolved = await resolveCalendarEventTarget(
    input.eventQueryOrId,
    calendarId,
    deps,
  );

  if (resolved.status === "ambiguous") {
    return {
      ok: false,
      error: `Multiple calendar events match "${input.eventQueryOrId}": ${resolved.titles.join(", ")}. Which one should I update?`,
    };
  }
  if (resolved.status === "none") {
    return {
      ok: false,
      error: `No upcoming calendar event matches "${input.eventQueryOrId}".`,
    };
  }

  const target = resolved.event;
  const patch: Record<string, unknown> = {
    ...(input.summary !== undefined
      ? { summary: stripInternalIds(input.summary).trim() }
      : {}),
    ...(input.description !== undefined
      ? { description: stripInternalIds(input.description).trim() }
      : {}),
    ...(input.location !== undefined
      ? { location: stripInternalIds(input.location).trim() }
      : {}),
  };

  if (input.startIso !== undefined) {
    const normStart = ensureIsoWithIstOffset(input.startIso);
    const isDate = /^\d{4}-\d{2}-\d{2}$/.test(normStart);
    patch.start = isDate
      ? { date: normStart }
      : { dateTime: normStart, timeZone: IST_TIMEZONE };
    if (input.endIso === undefined && !isDate) {
      const oldDurMs = Math.max(
        30 * 60_000,
        new Date(target.endIso).getTime() - new Date(target.startIso).getTime(),
      );
      patch.end = {
        dateTime: new Date(
          new Date(normStart).getTime() + oldDurMs,
        ).toISOString(),
        timeZone: IST_TIMEZONE,
      };
    }
  }

  if (input.endIso !== undefined) {
    const normEnd = ensureIsoWithIstOffset(input.endIso);
    const isDate = /^\d{4}-\d{2}-\d{2}$/.test(normEnd);
    patch.end = isDate
      ? { date: normEnd }
      : { dateTime: normEnd, timeZone: IST_TIMEZONE };
  }

  const url = `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(target.id)}`;
  const res = await googleAuthorizedFetch(
    url,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    },
    deps,
  );
  const json = (await res.json().catch(() => null)) as RawGoogleEvent & {
    error?: { message?: string };
  };

  if (!res.ok) {
    return {
      ok: false,
      error:
        json?.error?.message ||
        `Google Calendar update failed (HTTP ${res.status}).`,
    };
  }

  const mapped = mapRawGoogleEvent(json, calendarId);
  return mapped
    ? { ok: true, event: mapped }
    : { ok: false, error: "Calendar event updated but response was empty." };
}

/**
 * Gates Google Calendar event deletion behind a `JarvisProposal` (`kind: "delete_calendar_event"`)
 * so no calendar event is ever destroyed without explicit user approval.
 */
export async function proposeDeleteCalendarEvent(
  input: {
    eventQueryOrId: string;
    reason?: string;
    calendarId?: string;
  },
  deps?: GoogleCalendarDeps,
): Promise<
  | {
      proposed: true;
      proposal: JarvisProposalRecord;
      eventSummary: string;
      startIst: string;
    }
  | { proposed: false; error: string }
> {
  const calendarId = input.calendarId?.trim() || "primary";
  const resolved = await resolveCalendarEventTarget(
    input.eventQueryOrId,
    calendarId,
    deps,
  );

  if (resolved.status === "ambiguous") {
    return {
      proposed: false,
      error: `Multiple calendar events match "${input.eventQueryOrId}": ${resolved.titles.join(", ")}. Specify which one to delete.`,
    };
  }
  if (resolved.status === "none") {
    return {
      proposed: false,
      error: `No upcoming calendar event matches "${input.eventQueryOrId}".`,
    };
  }

  const event = resolved.event;
  const summary = `Delete Google Calendar event: ${event.summary} (${event.startIst})`;
  const { proposal } = await createProposal(
    {
      source: "chat",
      kind: "delete_calendar_event",
      summary,
      payload: {
        eventId: event.id,
        calendarId: event.calendarId,
        eventSummary: event.summary,
        startIst: event.startIst,
        ...(input.reason ? { reason: stripInternalIds(input.reason) } : {}),
      },
      now: deps?.now,
    },
    deps?.prisma as ProposalPrismaClient | undefined,
  );

  return {
    proposed: true,
    proposal,
    eventSummary: event.summary,
    startIst: event.startIst,
  };
}

/**
 * Executes an approved `delete_calendar_event` proposal against Google Calendar REST v3.
 * Treats HTTP 404/410 as idempotent already-deleted success.
 */
export async function executeApprovedDeleteCalendarEvent(
  payload: { eventId: string; calendarId?: string },
  deps?: GoogleCalendarDeps,
): Promise<{ deleted: boolean; alreadyGone?: boolean }> {
  const calendarId = payload.calendarId?.trim() || "primary";
  const url = `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(payload.eventId)}`;
  const res = await googleAuthorizedFetch(url, { method: "DELETE" }, deps);
  if (res.status === 404 || res.status === 410) {
    return { deleted: true, alreadyGone: true };
  }
  if (!res.ok) {
    const errJson = (await res.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    throw new Error(
      errJson?.error?.message ||
        `Google Calendar delete failed (HTTP ${res.status}).`,
    );
  }
  return { deleted: true };
}

function nextScheduleAnchorIso(
  win: ScheduleWindowRecord,
  now = new Date(),
): {
  startIso: string;
  endIso: string;
} {
  const dateKey = new Intl.DateTimeFormat("en-CA", {
    timeZone: IST_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const start = `${dateKey}T${win.startTime}:00+05:30`;
  const end = `${dateKey}T${win.endTime}:00+05:30`;
  return { startIso: start, endIso: end };
}

/**
 * Ensures the secondary `"JARVIS OS"` calendar exists, persists its ID into
 * `JarvisSettings.googleCalendarSyncId`, and syncs active `ScheduleWindow` blocks.
 */
export async function syncScheduleWindowsToGoogleCalendar(
  deps?: GoogleCalendarDeps,
): Promise<{
  calendarId: string;
  syncedCount: number;
  createdCount: number;
  updatedCount: number;
}> {
  const prisma = deps?.prisma;
  const settings = await getJarvisSettings(
    prisma && "jarvisSettings" in prisma ? prisma : undefined,
  ).catch(() => null);
  let calendarId = settings?.googleCalendarSyncId?.trim() || null;

  if (!calendarId) {
    const listRes = await googleAuthorizedFetch(
      `${CALENDAR_API_BASE}/users/me/calendarList?maxResults=50`,
      { method: "GET" },
      deps,
    );
    if (listRes.ok) {
      const listJson = (await listRes.json().catch(() => null)) as {
        items?: Array<{ id?: string; summary?: string }>;
      } | null;
      const found = (listJson?.items ?? []).find(
        (c) => c.summary?.trim() === JARVIS_OS_CALENDAR_NAME && c.id,
      );
      if (found?.id) calendarId = found.id;
    }

    if (!calendarId) {
      const createCalRes = await googleAuthorizedFetch(
        `${CALENDAR_API_BASE}/calendars`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            summary: JARVIS_OS_CALENDAR_NAME,
            timeZone: IST_TIMEZONE,
            description:
              "JARVIS OS recurring schedule windows, briefings, and habit anchors.",
          }),
        },
        deps,
      );
      const createCalJson = (await createCalRes.json().catch(() => null)) as {
        id?: string;
        error?: { message?: string };
      } | null;
      if (!createCalRes.ok || !createCalJson?.id) {
        throw new Error(
          createCalJson?.error?.message ||
            "Failed creating JARVIS OS secondary Google Calendar.",
        );
      }
      calendarId = createCalJson.id;
    }

    if (!prisma || "jarvisSettings" in prisma) {
      await updateGoogleWorkspaceSettings(
        { googleCalendarSyncId: calendarId },
        prisma,
      ).catch(() => {});
    }
  }

  const windows = await listScheduleWindows(
    true,
    prisma as ProfilePrismaClient | undefined,
  );
  const activeWindows = windows.filter((w) => w.isActive);

  let createdCount = 0;
  let updatedCount = 0;

  for (const win of activeWindows) {
    const normalizedDays = normalizeWeekdays(win.weekdays)
      .map((d) => WEEKDAY_TO_RRULE_BYDAY[d])
      .filter(Boolean);
    const rrule =
      normalizedDays.length > 0
        ? [`RRULE:FREQ=WEEKLY;BYDAY=${normalizedDays.join(",")}`]
        : undefined;
    const { startIso, endIso } = nextScheduleAnchorIso(win, deps?.now);

    const existingUrl = new URL(
      `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events`,
    );
    existingUrl.searchParams.set(
      "privateExtendedProperty",
      `jarvisWindowId=${win.id}`,
    );
    existingUrl.searchParams.set("maxResults", "1");

    const existingRes = await googleAuthorizedFetch(
      existingUrl.toString(),
      { method: "GET" },
      deps,
    );
    const existingJson = (await existingRes.json().catch(() => null)) as {
      items?: RawGoogleEvent[];
    } | null;
    const existingEventId = existingJson?.items?.[0]?.id;

    const eventBody = {
      summary: stripInternalIds(win.name).trim(),
      start: { dateTime: startIso, timeZone: IST_TIMEZONE },
      end: { dateTime: endIso, timeZone: IST_TIMEZONE },
      ...(rrule ? { recurrence: rrule } : {}),
      extendedProperties: {
        private: { jarvisWindowId: win.id },
      },
    };

    if (existingEventId) {
      const patchRes = await googleAuthorizedFetch(
        `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(existingEventId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(eventBody),
        },
        deps,
      );
      if (patchRes.ok) updatedCount++;
    } else {
      const postRes = await googleAuthorizedFetch(
        `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(eventBody),
        },
        deps,
      );
      if (postRes.ok) createdCount++;
    }
  }

  return {
    calendarId,
    syncedCount: createdCount + updatedCount,
    createdCount,
    updatedCount,
  };
}
