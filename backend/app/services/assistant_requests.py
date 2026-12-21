"""Shared intent handling for chat, microphone turns and the browser panel."""

import re
from typing import Any
from urllib.parse import parse_qs, quote_plus, urlparse

import httpx

from app.services.candidate_profile import get_or_create_candidate_profile, missing_profile_fields
from app.services.research_tools import web_search

_JOB = re.compile(
    r"^(?:(?:please|can you|could you|jarvis)[, ]+)*(?:find|search|show|look for|apply|get|browse)\b.*\b(?:jobs?|vacancies|openings?|positions?|roles?|internships?)\b",
    re.I,
)
_PLAY = re.compile(r"^(?:(?:please|can you|could you|jarvis)[, ]+)*play\s+(.+)", re.I)
_INDEX = re.compile(r"\b(first|second|third|fourth|fifth|\d+)(?:st|nd|rd|th)?\b", re.I)


def detail_request(prompt: str, history: list[dict[str, str]]) -> str | None:
    low = prompt.lower().strip(" ?!.")
    if re.search(
        r"\b(add|create|delete|change|update|mark|complete|schedule|remind|send|move)\b", low
    ):
        return None
    if re.search(r"\btasks?\b", low) and re.search(
        r"\b(detail[s]?|describe|explain|first|second|third|fourth|fifth|\d+)\b", low
    ):
        return low
    last = next((m["content"] for m in reversed(history) if m["role"] == "assistant"), "")
    if last.startswith(("Your open tasks", "Task details", "Life OS snapshot:")) and (
        re.fullmatch(
            r"(?:(?:please|can you) )?(?:(?:tell|show|give) me )?(?:more|details|more details|in detail|elaborate|expand|more about (?:it|them)|details about (?:it|them))",
            low,
        )
        or re.fullmatch(r"(?:.*\b)?(?:first|second|third|fourth|fifth|number \d+)(?: one)?", low)
    ):
        return low
    return None


def task_reply(snapshot: dict[str, Any], prompt: str, *, detailed: bool = False) -> str:
    tasks = [
        t
        for t in snapshot.get("tasks", [])
        if t.get("status") not in ("completed", "cancelled", "done")
    ]
    if not tasks:
        return "I couldn't find any open tasks in your recent task list."
    projects = {p["id"]: p["title"] for p in snapshot.get("projects", []) if p.get("id")}
    indexed = list(enumerate(tasks, 1))
    if detailed:
        named = [
            (i, t)
            for i, t in indexed
            if t.get("title") and t["title"].casefold() in prompt.casefold()
        ]
        match = _INDEX.search(prompt.lower())
        if named:
            indexed = named
        elif match:
            word = match[1]
            index = (
                int(word)
                if word.isdigit() and len(word) < 6
                else {"first": 1, "second": 2, "third": 3, "fourth": 4, "fifth": 5}.get(word, 0)
            )
            if not 1 <= index <= len(tasks):
                return "Which task title should I look up? That number is outside your recent list."
            indexed = indexed[index - 1 : index]
        elif re.search(
            r"\b(?:about|for|of) (?!them\b|it\b|(?:my |the |those )?tasks?\b)", prompt, re.I
        ):
            return "Which task do you mean? Say its number or exact title."
    lines = ["Task details" if detailed else "Your open tasks from the latest 30 records"]
    for i, t in indexed[:5]:
        info = [t.get("priority") or "normal"]
        if t.get("dueDate"):
            info.append("due " + t["dueDate"])
        if detailed:
            info.extend(
                [
                    t.get("status") or "pending",
                    projects.get(t.get("workspaceProjectId")),
                    t.get("description") or "No description saved",
                ]
            )
        lines.append(f"{i}. {t['title']} — " + ". ".join(str(x) for x in info if x))
    if len(indexed) > 5:
        lines.append(f"{len(indexed) - 5} more in this list. Ask by task number.")
    elif not detailed:
        lines.append("Say 'details for the first one' to hear more.")
    return "\n".join(lines)


async def browser_request(
    db: Any, message: str, history: list[dict[str, str]] | None = None
) -> dict[str, Any] | None:
    clean = message.strip().rstrip("!.?")
    last = next(
        (m.get("content", "") for m in reversed(history or []) if m.get("role") == "assistant"), ""
    )
    if last.startswith("Choose a listing to prepare") and re.fullmatch(
        r"(?:please )?(?:apply|prepare)(?: (?:for|to))? (?:the )?(?:first|second|third|fourth|[1-4])(?: one| job)?",
        clean,
        re.I,
    ):
        index = _INDEX.search(clean.lower())
        urls = [
            line
            for line in last.splitlines()
            if re.fullmatch(
                r"https://(?:jobs\.lever\.co|(?:job-)?boards\.greenhouse\.io)/[\w/-]+", line
            )
        ]
        if index:
            n = {"first": 1, "second": 2, "third": 3, "fourth": 4}.get(
                index[1], int(index[1]) if index[1].isdigit() else 0
            )
            if 1 <= n <= len(urls):
                return {"applicationUrl": urls[n - 1]}
            return {"reply": "Choose one of the displayed job numbers.", "needsInput": True}
    if last == "Which song or artist should I play?" and re.search(
        r"\b(tasks?|reminders?|jobs?|habits?|projects?|overdue|pending)\b", clean, re.I
    ):
        return None
    if (
        last == "Which song or artist should I play?"
        and re.fullmatch(r"[\w &',-]{1,90}", clean)
        and not re.match(
            r"^(?:play|stop|no|cancel|never mind|find|search|apply|show|open|tell|list|create|delete|add|what|how|why|when|can|please|jarvis)\b",
            clean,
            re.I,
        )
    ):
        clean = "Play " + re.sub(r"^(?:the song is |the artist is |song )", "", clean, flags=re.I)
    play = _PLAY.match(clean)
    if play and re.match(
        r"(?:(?:my|the) )?(?:reminders?|tasks?|messages?|schedule)\b", play[1], re.I
    ):
        return None
    jobs = _JOB.match(clean)
    if not jobs and not play:
        return None
    if jobs:
        profile = await get_or_create_candidate_profile(db)
        missing = missing_profile_fields(profile)
        if missing and re.search(r"\bapply\b", clean, re.I):
            return {
                "reply": "Open Job Applier Profile, update "
                + ", ".join(missing)
                + ", then save and repeat your request.",
                "needsInput": True,
                "missingFields": missing,
            }
        if re.search(r"https?://", clean):
            return None
        role = (profile.currentTitle or "").strip()
        location = (profile.location or "").strip()
        terms = re.sub(
            r"^(?:.*?\b(?:find|search|show|look for|apply|get|browse)\b)", "", clean, flags=re.I
        )
        terms = re.sub(
            r"\b(?:to|for|me|my|some|jobs?|openings?|please|matching|profile|roles?)\b",
            " ",
            terms,
            flags=re.I,
        )
        terms = " ".join(terms.split())
        if re.search(r"@|(?:\d[ .()-]*){7,}", terms):
            return {
                "reply": "Please give just a role and location, without contact details.",
                "needsInput": True,
            }
        place = re.search(r"(?:^| )in (.+)$", terms, re.I)
        if place:
            location = place[1]
            terms = terms[: place.start()].strip()
        query = f"{terms or role} {location} jobs (site:jobs.lever.co OR site:boards.greenhouse.io OR site:job-boards.greenhouse.io)"
    else:
        song = re.sub(r"\s+on youtube$", "", play[1], flags=re.I).strip()
        if song.lower() in ("music", "some music", "a song", "some song", "song", ""):
            return {"reply": "Which song or artist should I play?", "needsInput": True}
        query = f"site:youtube.com/watch {song} official audio"
    try:
        result = await web_search(db, query, limit=8)
    except (RuntimeError, OSError, ValueError, httpx.HTTPError):
        return {"reply": "Search is unavailable. Try again later.", "needsInput": True}
    links = []
    seen = set()
    for item in result.get("results") or []:
        url = str(item.get("url") or "")
        try:
            u = urlparse(url)
        except ValueError:
            continue
        if (
            u.netloc != u.hostname
            or u.scheme != "https"
            or u.username
            or any(c in url for c in " ()<>\n\\")
        ):
            continue
        if jobs:
            if u.hostname not in (
                "jobs.lever.co",
                "boards.greenhouse.io",
                "job-boards.greenhouse.io",
            ) or not re.fullmatch(r"/[\w-]+/(?:jobs/)?[\w-]+(?:/apply)?/?", u.path):
                continue
            parts = u.path.strip("/").removesuffix("/apply").split("/")
            if u.hostname == "jobs.lever.co":
                if len(parts) != 2 or parts[-1] == "apply":
                    continue
                key = ("lever", *parts)
            else:
                if len(parts) != 3 or parts[1] != "jobs" or not parts[2].isdigit():
                    continue
                key = ("greenhouse", parts[0], parts[2])
            if key in seen:
                continue
            seen.add(key)
            title = re.sub(r"[^\w .,+&/-]", "", str(item.get("title") or "Job listing"))[:95]
            target = "https://" + u.hostname + u.path.rstrip("/")
            if u.hostname == "jobs.lever.co" and not target.endswith("/apply"):
                target += "/apply"
            links.append(f"{title}\n{target}")
        elif (
            u.hostname in ("www.youtube.com", "youtube.com", "music.youtube.com", "m.youtube.com")
            and u.path == "/watch"
        ):
            video = parse_qs(u.query).get("v", [""])[0]
            if re.fullmatch(r"[\w-]{11}", video, re.ASCII):
                return {
                    "reply": f"Music match for {song}\nhttps://www.youtube.com/watch?v={video}",
                    "needsInput": False,
                }
    if jobs:
        if not links:
            return {
                "reply": f"No direct job listings found for {terms or role} in {location}. Try another role or paste an application URL.",
                "needsInput": True,
            }
        return {
            "reply": "Choose a listing to prepare your application. I'll ask before submitting.\n"
            + "\n".join(dict.fromkeys(links[:4])),
            "needsInput": True,
        }
    return {
        "reply": "I couldn't verify a track. Search YouTube here.\nhttps://www.youtube.com/results?search_query="
        + quote_plus(song),
        "needsInput": False,
    }
