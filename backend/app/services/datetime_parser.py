"""
File: datetime_parser.py
Description: Natural-language date/time parser and configurable timezone utility
             for JARVIS Life OS, Task Context, Reminders, and Proactive Scheduler.

Responsibilities:
    - Resolve user's configured IANA timezone from `JarvisSettings.primaryTimezone`.
    - Compute timezone-accurate day boundaries and overdue/upcoming timestamps.
    - Parse natural expressions ("tomorrow morning", "Friday 5pm", "in 2 hours",
      "tonight", "next Monday 10:30", ISO timestamps) into UTC datetimes.
    - Evaluate configurable quiet-hours windows accurately across midnight wrap.

Dependencies:
    - zoneinfo (stdlib)

Used by:
    - app.services.task_context
    - app.services.orchestrator
    - app.services.proactive_assistant
    - app.api.life_os

Author: Divyesh
Created: 2026-12-17
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

DEFAULT_TIMEZONE = "Asia/Kolkata"

_WEEKDAYS: dict[str, int] = {
    "monday": 0,
    "mon": 0,
    "tuesday": 1,
    "tue": 1,
    "tues": 1,
    "wednesday": 2,
    "wed": 2,
    "thursday": 3,
    "thu": 3,
    "thur": 3,
    "thurs": 3,
    "friday": 4,
    "fri": 4,
    "saturday": 5,
    "sat": 5,
    "sunday": 6,
    "sun": 6,
}

_DAYPART_HOURS: dict[str, tuple[int, int]] = {
    "morning": (9, 0),
    "subah": (9, 0),
    "afternoon": (14, 0),
    "dopahar": (14, 0),
    "evening": (18, 30),
    "shaam": (18, 30),
    "night": (21, 0),
    "tonight": (21, 0),
    "raat": (21, 0),
    "noon": (12, 0),
    "midnight": (23, 59),
}

_TIME_RE = re.compile(
    r"\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b",
    re.IGNORECASE,
)
_REL_RE = re.compile(
    r"\b(?:in|after)\s+(\d+)\s+(minute|minutes|min|mins|hour|hours|hr|hrs|day|days|week|weeks)\b",
    re.IGNORECASE,
)
_ISO_DATE_RE = re.compile(r"\b(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::(\d{2}))?)?\b")
_DMY_MONTH_RE = re.compile(
    r"\b(\d{1,2})\s+"
    r"(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|"
    r"jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
    r"(?:\s+(\d{4}))?\b",
    re.IGNORECASE,
)
_MONTH_INDEX = {
    "jan": 1,
    "feb": 2,
    "mar": 3,
    "apr": 4,
    "may": 5,
    "jun": 6,
    "jul": 7,
    "aug": 8,
    "sep": 9,
    "oct": 10,
    "nov": 11,
    "dec": 12,
}
_HHMM_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


@dataclass(frozen=True, slots=True)
class ParsedScheduleTime:
    """Result of parsing a natural-language date/time phrase."""

    dt_utc: datetime
    timezone: str
    phrase: str
    display_local: str


def resolve_timezone(tz_name: str | None = None) -> ZoneInfo:
    """Return a valid `ZoneInfo`, falling back safely to `Asia/Kolkata`."""
    candidate = (tz_name or "").strip() or DEFAULT_TIMEZONE
    try:
        return ZoneInfo(candidate)
    except ZoneInfoNotFoundError:
        return ZoneInfo(DEFAULT_TIMEZONE)


def resolve_settings_timezone(settings_row: Any = None) -> str:
    """Extract configured primary timezone string from a `JarvisSettings` object or dict."""
    raw: Any = None
    if isinstance(settings_row, dict):
        raw = settings_row.get("primaryTimezone")
        if not raw:
            zones = settings_row.get("dashboardTimezonesJson")
            if isinstance(zones, list) and zones:
                raw = zones[0]
    elif settings_row is not None:
        raw = getattr(settings_row, "primaryTimezone", None)
        if not raw:
            zones = getattr(settings_row, "dashboardTimezonesJson", None)
            if isinstance(zones, list) and zones:
                raw = zones[0]
    tz = resolve_timezone(str(raw) if raw else None)
    return tz.key


def local_day_bounds_utc(
    now_utc: datetime | None = None,
    *,
    tz_name: str | None = None,
) -> tuple[datetime, datetime, datetime]:
    """Return `(now_local, start_of_today_utc, end_of_today_utc)` for the configured timezone."""
    tz = resolve_timezone(tz_name)
    ref = (now_utc or datetime.now(UTC)).astimezone(tz)
    start_local = datetime.combine(ref.date(), time.min, tzinfo=tz)
    end_local = start_local + timedelta(days=1)
    return ref, start_local.astimezone(UTC), end_local.astimezone(UTC)


def day_bounds_for_date(
    day: datetime,
    *,
    tz_name: str | None = None,
) -> tuple[datetime, datetime]:
    """Return UTC start/end bounds for the local calendar day of `day`."""
    tz = resolve_timezone(tz_name)
    local = day.astimezone(tz) if day.tzinfo else day.replace(tzinfo=tz)
    start_local = datetime.combine(local.date(), time.min, tzinfo=tz)
    end_local = start_local + timedelta(days=1)
    return start_local.astimezone(UTC), end_local.astimezone(UTC)


def parse_calendar_day_from_prompt(
    prompt: str,
    *,
    now_utc: datetime | None = None,
    tz_name: str | None = None,
) -> datetime | None:
    """Return a timezone-aware local datetime for an explicit day named in `prompt`."""
    clean = (prompt or "").strip()
    if not clean:
        return None
    tz = resolve_timezone(tz_name)
    now_local = (now_utc or datetime.now(UTC)).astimezone(tz)
    iso_m = _ISO_DATE_RE.search(clean)
    if iso_m:
        try:
            year, month, day = (int(part) for part in iso_m.group(1).split("-"))
            return datetime(year, month, day, 12, 0, tzinfo=tz)
        except ValueError:
            pass
    dmy = _DMY_MONTH_RE.search(clean)
    if dmy:
        day = int(dmy.group(1))
        month = _MONTH_INDEX[dmy.group(2)[:3].lower()]
        year = int(dmy.group(3) or now_local.year)
        try:
            return datetime(year, month, day, 12, 0, tzinfo=tz)
        except ValueError:
            return None
    parsed = parse_natural_datetime(clean, now_utc=now_utc, tz_name=tz_name)
    if parsed is None:
        return None
    if re.search(r"\b(?:today|tomorrow|yesterday)\b", clean, re.I):
        return parsed.dt_utc.astimezone(tz)
    return None


def format_local_datetime(dt: datetime | None, tz_name: str | None = None) -> str:
    """Format a UTC or aware datetime nicely in the user's configured timezone."""
    if dt is None:
        return "unscheduled"
    aware = dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)
    tz = resolve_timezone(tz_name)
    local_dt = aware.astimezone(tz)
    abbr = local_dt.tzname() or tz.key.split("/")[-1]
    return local_dt.strftime(f"%a, %d %b · %I:%M %p {abbr}").replace(" 0", " ")


def _extract_time_component(
    text: str, default_hour: int = 9, default_min: int = 0
) -> tuple[int, int]:
    lowered = text.lower()
    for word, (h, m) in _DAYPART_HOURS.items():
        if re.search(rf"\b{re.escape(word)}\b", lowered):
            default_hour, default_min = h, m
            break

    for match in _TIME_RE.finditer(lowered):
        hour = int(match.group(1))
        minute = int(match.group(2) or 0)
        ampm = (match.group(3) or "").lower()
        full_tok = match.group(0)
        # Skip standalone integers without "at", ":", or am/pm that look like dates or task numbers
        if not match.group(2) and not ampm and not full_tok.strip().startswith("at"):
            continue
        if minute > 59 or hour > 23:
            continue
        if ampm == "pm" and hour < 12:
            hour += 12
        elif ampm == "am" and hour == 12:
            hour = 0
        elif not ampm and hour <= 7 and "morning" not in lowered and "subah" not in lowered:
            # Ambiguous e.g. "at 5:30" without am/pm leans evening 17:30 unless morning stated
            hour += 12
        return hour, minute
    return default_hour, default_min


def parse_natural_datetime(
    text: str,
    *,
    now_utc: datetime | None = None,
    tz_name: str | None = None,
) -> ParsedScheduleTime | None:
    """Parse common natural-language date/time expressions into UTC `datetime`."""
    clean = (text or "").strip()
    if not clean:
        return None
    tz = resolve_timezone(tz_name)
    now_ref = (now_utc or datetime.now(UTC)).astimezone(tz)
    lowered = clean.lower()

    # 1. Explicit ISO date/datetime
    iso_m = _ISO_DATE_RE.search(clean)
    if iso_m:
        date_str = iso_m.group(1)
        time_str = iso_m.group(2)
        try:
            year, month, day = (int(p) for p in date_str.split("-"))
            if time_str:
                hh, mm = (int(p) for p in time_str.split(":"))
            else:
                hh, mm = _extract_time_component(lowered, 9, 0)
            target_local = datetime(year, month, day, hh, mm, tzinfo=tz)
            return ParsedScheduleTime(
                dt_utc=target_local.astimezone(UTC),
                timezone=tz.key,
                phrase=iso_m.group(0),
                display_local=format_local_datetime(target_local, tz.key),
            )
        except ValueError:
            pass

    # 2. Relative offset ("in 2 hours", "in 30 mins", "in 3 days")
    rel_m = _REL_RE.search(lowered)
    if rel_m:
        amount = max(1, min(3650, int(rel_m.group(1))))
        unit = rel_m.group(2).lower()
        if unit.startswith("min"):
            target_local = now_ref + timedelta(minutes=amount)
        elif unit.startswith(("hour", "hr")):
            target_local = now_ref + timedelta(hours=amount)
        elif unit.startswith("day"):
            target_local = now_ref + timedelta(days=amount)
            if _TIME_RE.search(lowered) or any(w in lowered for w in _DAYPART_HOURS):
                hh, mm = _extract_time_component(lowered, 9, 0)
                target_local = target_local.replace(hour=hh, minute=mm, second=0, microsecond=0)
        else:
            target_local = now_ref + timedelta(weeks=amount)
        target_local = target_local.replace(second=0, microsecond=0)
        return ParsedScheduleTime(
            dt_utc=target_local.astimezone(UTC),
            timezone=tz.key,
            phrase=rel_m.group(0),
            display_local=format_local_datetime(target_local, tz.key),
        )

    # 3. Day keywords ("day after tomorrow", "tomorrow", "kal", "today", "aaj", "tonight", "next week")
    target_date = None
    matched_phrase = ""
    if re.search(r"\b(day after tomorrow|parso)\b", lowered):
        target_date = now_ref.date() + timedelta(days=2)
        matched_phrase = "day after tomorrow"
    elif re.search(r"\b(tomorrow|kal)\b", lowered):
        target_date = now_ref.date() + timedelta(days=1)
        matched_phrase = "tomorrow"
    elif re.search(r"\b(today|tonight|aaj|this evening|this afternoon|this morning)\b", lowered):
        target_date = now_ref.date()
        matched_phrase = "today"
    elif re.search(r"\bnext week\b", lowered):
        target_date = now_ref.date() + timedelta(days=7)
        matched_phrase = "next week"
    elif re.search(r"\bthis weekend\b", lowered):
        days_until_sat = (5 - now_ref.weekday()) % 7 or 7
        target_date = now_ref.date() + timedelta(days=days_until_sat)
        matched_phrase = "this weekend"
    else:
        for name, wd in _WEEKDAYS.items():
            if re.search(rf"\b(?:next\s+|this\s+)?{name}\b", lowered):
                delta = (wd - now_ref.weekday()) % 7
                if delta == 0 or re.search(rf"\bnext\s+{name}\b", lowered):
                    delta = delta or 7
                target_date = now_ref.date() + timedelta(days=delta)
                matched_phrase = name
                break

    default_hour = 9
    if target_date is None and (
        any(re.search(rf"\b{w}\b", lowered) for w in _DAYPART_HOURS)
        or re.search(r"\b(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)\b", lowered)
    ):
        target_date = now_ref.date()
        matched_phrase = "scheduled time"
        default_hour = 19

    if target_date is None:
        return None

    hh, mm = _extract_time_component(lowered, default_hour=default_hour, default_min=0)
    candidate_local = datetime.combine(target_date, time(hh, mm), tzinfo=tz)
    # If inferred same-day time already passed and user didn't explicitly say "today", push to tomorrow
    if (
        matched_phrase == "scheduled time"
        and candidate_local <= now_ref
        and "today" not in lowered
        and "aaj" not in lowered
    ):
        candidate_local += timedelta(days=1)

    return ParsedScheduleTime(
        dt_utc=candidate_local.astimezone(UTC),
        timezone=tz.key,
        phrase=matched_phrase,
        display_local=format_local_datetime(candidate_local, tz.key),
    )


def parse_hhmm(value: str | None, fallback: str) -> tuple[int, int]:
    """Parse 'HH:MM' into `(hour, minute)` safely."""
    m = _HHMM_RE.match((value or "").strip())
    if not m:
        m = _HHMM_RE.match(fallback)
    assert m is not None
    return int(m.group(1)), int(m.group(2))


def is_within_quiet_hours(
    settings_row: Any,
    *,
    now_utc: datetime | None = None,
) -> bool:
    """Return True if quiet hours are enabled and active right now in the user's timezone."""
    if settings_row is None:
        return False
    enabled = (
        bool(settings_row.get("quietHoursEnabled"))
        if isinstance(settings_row, dict)
        else bool(getattr(settings_row, "quietHoursEnabled", False))
    )
    if not enabled:
        return False

    start_raw = (
        settings_row.get("quietHoursStart")
        if isinstance(settings_row, dict)
        else getattr(settings_row, "quietHoursStart", None)
    )
    end_raw = (
        settings_row.get("quietHoursEnd")
        if isinstance(settings_row, dict)
        else getattr(settings_row, "quietHoursEnd", None)
    )
    tz_name = resolve_settings_timezone(settings_row)
    now_local = (now_utc or datetime.now(UTC)).astimezone(resolve_timezone(tz_name))
    now_min = now_local.hour * 60 + now_local.minute

    sh, sm = parse_hhmm(start_raw, "22:00")
    eh, em = parse_hhmm(end_raw, "08:00")
    start_min = sh * 60 + sm
    end_min = eh * 60 + em

    if start_min == end_min:
        return False
    if start_min < end_min:
        return start_min <= now_min < end_min
    return now_min >= start_min or now_min < end_min
