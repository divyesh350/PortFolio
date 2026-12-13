"""
File: intent_router.py
Description: BrowserIntentRouter for JARVIS v12 M1 classifying browser-directed prompts into
             Smart Disambiguation (External Native App/Tab vs. Docker Chromium), direct
             External Launch, or Interactive Docker Browser execution.

Responsibilities:
    - Detect URLs, known media/DRM/SaaS targets (Spotify, Netflix, YouTube Music, etc.),
      and explicit user launch overrides ("in docker", "live view", "in my browser").
    - Build canonical safe HTTPS target URLs (e.g. Spotify search query URLs).
    - Respect `JarvisSettings.browserLaunchDefault` ("ask" | "docker" | "external").
    - Keep zero LLM dependencies (0ms deterministic routing).

Dependencies:
    - re, urllib.parse

Used by:
    - backend/app/agents/workflow.py

Author: Divyesh
Created: 2026-12-09
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from urllib.parse import quote, quote_plus, urlparse

_URL_RE = re.compile(r"https?://[^\s<>\"'`\]()]+", re.IGNORECASE)

_DOCKER_OVERRIDE_RE = re.compile(
    r"\b(?:in\s+docker|docker\s+browser|docker\s+chromium|live\s+view|live\s+browser|"
    r"embedded\s+browser|sandbox\s+browser|headless)\b",
    re.IGNORECASE,
)
_EXTERNAL_OVERRIDE_RE = re.compile(
    r"\b(?:in\s+my\s+(?:own\s+)?browser|my\s+browser|native\s+app|desktop\s+app|"
    r"new\s+tab|external\s+browser|open\s+app)\b",
    re.IGNORECASE,
)
_BROWSER_VERB_RE = re.compile(
    r"\b(?:open|launch|visit|go\s+to|navigate|browse|play|watch|listen|check|compare|fill|apply)\b",
    re.IGNORECASE,
)
_AUTONOMOUS_RESEARCH_RE = re.compile(
    r"\b(?:compare\s+pricing|scrape|extract|research\s+on|fill\s+(?:out\s+)?(?:this|the)\s+form|"
    r"check\s+prs?|pull\s+requests?|job\s+application|prepare\s+(?:this|the)\s+form|apply\s+to)\b",
    re.IGNORECASE,
)

_KNOWN_MEDIA_SERVICES: tuple[tuple[re.Pattern[str], str, str, bool], ...] = (
    (re.compile(r"\bspotify\b", re.IGNORECASE), "Spotify", "https://open.spotify.com", True),
    (
        re.compile(r"\byoutube\s+music\b", re.IGNORECASE),
        "YouTube Music",
        "https://music.youtube.com",
        True,
    ),
    (re.compile(r"\byoutube\b", re.IGNORECASE), "YouTube", "https://www.youtube.com", True),
    (re.compile(r"\bnetflix\b", re.IGNORECASE), "Netflix", "https://www.netflix.com", True),
    (
        re.compile(r"\bprime\s+video\b", re.IGNORECASE),
        "Prime Video",
        "https://www.primevideo.com",
        True,
    ),
    (re.compile(r"\bhotstar\b", re.IGNORECASE), "Hotstar", "https://www.hotstar.com", True),
    (
        re.compile(r"\bapple\s+music\b", re.IGNORECASE),
        "Apple Music",
        "https://music.apple.com",
        True,
    ),
    (re.compile(r"\bsoundcloud\b", re.IGNORECASE), "SoundCloud", "https://soundcloud.com", True),
    (re.compile(r"\bjiosaavn\b", re.IGNORECASE), "JioSaavn", "https://www.jiosaavn.com", True),
    (re.compile(r"\bgaana\b", re.IGNORECASE), "Gaana", "https://gaana.com", True),
)

_KNOWN_WEB_SERVICES: tuple[tuple[re.Pattern[str], str, str], ...] = (
    (re.compile(r"\bgithub\b", re.IGNORECASE), "GitHub", "https://github.com"),
    (re.compile(r"\blinkedin\b", re.IGNORECASE), "LinkedIn", "https://www.linkedin.com"),
    (re.compile(r"\bnaukri\b", re.IGNORECASE), "Naukri", "https://www.naukri.com"),
    (re.compile(r"\binstahyre\b", re.IGNORECASE), "Instahyre", "https://www.instahyre.com"),
    (re.compile(r"\bhirist\b", re.IGNORECASE), "Hirist", "https://www.hirist.tech"),
)

_MEDIA_DRM_DOMAINS: frozenset[str] = frozenset(
    {
        "open.spotify.com",
        "spotify.com",
        "www.spotify.com",
        "music.youtube.com",
        "www.youtube.com",
        "youtube.com",
        "www.netflix.com",
        "netflix.com",
        "www.primevideo.com",
        "primevideo.com",
        "www.hotstar.com",
        "hotstar.com",
        "music.apple.com",
        "soundcloud.com",
        "www.jiosaavn.com",
        "gaana.com",
    }
)

_MEDIA_QUERY_RE = re.compile(
    r"\b(?:play|listen\s+to|search(?:\s+for)?|watch|stream)\s+(.+?)(?:\s+on\s+(?:spotify|youtube(?:\s+music)?|netflix|soundcloud|jiosaavn|gaana|apple\s+music))?(?:\s+in\s+(?:docker|my\s+browser|browser).*)?$",
    re.IGNORECASE,
)


_MEDIA_PLAY_RE = re.compile(r"\b(?:play|listen\s+to|watch|stream)\b", re.IGNORECASE)

_FOLLOW_UP_RE = re.compile(
    r"^\s*(?:please\s+)?(?:go\s+to|navigate(?:\s+to)?|search\s+for|click|open\s+the\s+"
    r"(?:first|second|third|top|\d+(?:st|nd|rd|th))|scroll|go\s+back|back\b|fill|type|enter|"
    r"press|what(?:'s|\s+is)\s+on\s+(?:this|the)\s+page|summari[sz]e\s+(?:this|the)\s+page|"
    r"open\s+(?:the\s+)?(?:top|first|second)\s+(?:story|link|result))",
    re.IGNORECASE,
)


def build_media_search_url(service: str, query: str) -> str | None:
    """Return the exact search URL for Spotify/YouTube (None for other services)."""
    clean = (query or "").strip()
    if not clean:
        return None
    key = service.strip().lower()
    if key == "spotify":
        return f"https://open.spotify.com/search/{quote(clean)}"
    if key == "youtube":
        return f"https://www.youtube.com/results?search_query={quote_plus(clean)}"
    return None


def is_browser_follow_up(user_input: str) -> bool:
    """True when the prompt looks like a follow-up command for an already-open session."""
    text = (user_input or "").strip()
    if not text:
        return False
    if _MEDIA_PLAY_RE.search(text) and not _DOCKER_OVERRIDE_RE.search(text):
        return False  # media playback routes to Tier 1 native open
    return bool(_FOLLOW_UP_RE.search(text) or _URL_RE.search(text))


@dataclass(frozen=True, slots=True)
class BrowserIntentDecision:
    """Structured routing output for a browser-related user prompt."""

    action: str  # "none" | "ask_disambiguation" | "open_external" | "start_docker"
    target_url: str | None
    site_label: str
    reason: str
    is_media_or_drm: bool = False
    session_kind: str = "general"  # "general" | "research" | "job_apply"
    objective: str = ""


def _extract_media_query(user_input: str, service_name: str) -> str:
    cleaned = re.sub(
        r"\b(?:open\s+(?:the\s+)?browser(?:\s+then)?|open\s+" + re.escape(service_name) + r")\b",
        "",
        user_input,
        flags=re.IGNORECASE,
    )
    cleaned = re.sub(r"^\s*(?:and|then|,)+\s*", "", cleaned, flags=re.IGNORECASE)
    match = _MEDIA_QUERY_RE.search(cleaned.strip())
    query = match.group(1) if match else cleaned
    query = re.sub(
        r"\b(?:in\s+(?:docker|my\s+(?:own\s+)?browser|live\s+view)|on\s+"
        + re.escape(service_name)
        + r")\b",
        "",
        query,
        flags=re.IGNORECASE,
    )
    return re.sub(r"\s+", " ", query).strip(" .,!?\"'")


def _build_service_url(base_url: str, service_name: str, query: str) -> str:
    if not query:
        return base_url
    q = quote_plus(query)
    if service_name == "Spotify":
        return f"https://open.spotify.com/search/{quote(query)}"
    if service_name == "YouTube Music":
        return f"https://music.youtube.com/search?q={q}"
    if service_name == "YouTube":
        return f"https://www.youtube.com/results?search_query={q}"
    if service_name == "SoundCloud":
        return f"https://soundcloud.com/search?q={q}"
    return base_url


def classify_browser_intent(
    user_input: str,
    *,
    browser_launch_default: str = "ask",
) -> BrowserIntentDecision:
    """Classify a user prompt into Smart Disambiguation, External Launch, or Docker Browser."""
    text = (user_input or "").strip()
    if not text:
        return BrowserIntentDecision(
            action="none", target_url=None, site_label="Web", reason="Empty prompt."
        )

    url_match = _URL_RE.search(text)
    explicit_url = url_match.group(0).rstrip(".,;!?)'\"") if url_match else None
    has_docker_override = bool(_DOCKER_OVERRIDE_RE.search(text))
    has_external_override = bool(_EXTERNAL_OVERRIDE_RE.search(text))
    has_browser_word = bool(re.search(r"\bbrowser\b", text, re.IGNORECASE))

    site_label = "Website"
    target_url = explicit_url
    is_media_or_drm = False

    if explicit_url:
        host = (urlparse(explicit_url).hostname or "").lower()
        site_label = host or "Website"
        is_media_or_drm = host in _MEDIA_DRM_DOMAINS
    else:
        for pattern, label, base_url, drm_flag in _KNOWN_MEDIA_SERVICES:
            if pattern.search(text):
                site_label = label
                is_media_or_drm = drm_flag
                query = _extract_media_query(text, label)
                target_url = _build_service_url(base_url, label, query)
                break
        if target_url is None:
            for pattern, label, base_url in _KNOWN_WEB_SERVICES:
                if pattern.search(text) and (has_browser_word or _BROWSER_VERB_RE.search(text)):
                    site_label = label
                    target_url = base_url
                    break

    if target_url is None:
        if has_browser_word and _BROWSER_VERB_RE.search(text):
            return BrowserIntentDecision(
                action="ask_disambiguation",
                target_url="https://www.google.com",
                site_label="Web Browser",
                reason="General browser launch requested without a specific URL.",
                is_media_or_drm=False,
                session_kind="general",
                objective=text[:400],
            )
        return BrowserIntentDecision(
            action="none", target_url=None, site_label="Web", reason="No browser target detected."
        )

    lower = text.lower()
    is_job_apply = any(
        kw in lower for kw in ("job application", "prepare this form", "apply", "naukri", "hirist")
    )
    is_research = bool(_AUTONOMOUS_RESEARCH_RE.search(text)) and not is_job_apply
    session_kind = "job_apply" if is_job_apply else ("research" if is_research else "general")

    # Explicit overrides always win over defaults or media heuristics
    if has_external_override and not has_docker_override:
        return BrowserIntentDecision(
            action="open_external",
            target_url=target_url,
            site_label=site_label,
            reason=f"User requested native browser/app launch for {site_label}.",
            is_media_or_drm=is_media_or_drm,
            session_kind=session_kind,
            objective=text[:400],
        )

    if has_docker_override:
        return BrowserIntentDecision(
            action="start_docker",
            target_url=target_url,
            site_label=site_label,
            reason=f"User explicitly requested Docker live browser for {site_label}.",
            is_media_or_drm=is_media_or_drm,
            session_kind=session_kind,
            objective=text[:400],
        )

    norm_default = (browser_launch_default or "ask").strip().lower()
    if norm_default == "external":
        return BrowserIntentDecision(
            action="open_external",
            target_url=target_url,
            site_label=site_label,
            reason=f"Browser preference is set to external native browser for {site_label}.",
            is_media_or_drm=is_media_or_drm,
            session_kind=session_kind,
            objective=text[:400],
        )

    # Tier 1: play requests open the exact deep link natively (real audio + Widevine DRM).
    if is_media_or_drm and _MEDIA_PLAY_RE.search(text):
        return BrowserIntentDecision(
            action="open_external",
            target_url=target_url,
            site_label=site_label,
            reason=(
                f"Opened {site_label} in your own browser/app for real speaker audio, "
                "Widevine DRM and your logged-in account; Docker Chromium is muted."
            ),
            is_media_or_drm=True,
            session_kind="general",
            objective=text[:400],
        )

    # Personal media / DRM audio sites default to disambiguation unless explicitly overridden
    if is_media_or_drm:
        return BrowserIntentDecision(
            action="ask_disambiguation",
            target_url=target_url,
            site_label=site_label,
            reason=(
                f"Playing audio/DRM content on {site_label} works best in your own browser or app; "
                "Docker Chromium runs sandboxed and muted."
            ),
            is_media_or_drm=True,
            session_kind="general",
            objective=text[:400],
        )

    if session_kind in ("job_apply", "research") or norm_default == "docker":
        return BrowserIntentDecision(
            action="start_docker",
            target_url=target_url,
            site_label=site_label,
            reason=f"Autonomous {session_kind} task routed to Docker Chromium.",
            is_media_or_drm=False,
            session_kind=session_kind,
            objective=text[:400],
        )

    return BrowserIntentDecision(
        action="ask_disambiguation",
        target_url=target_url,
        site_label=site_label,
        reason=(
            f"Choose whether to open {site_label} in your own browser or in an isolated "
            "Docker Chromium live session."
        ),
        is_media_or_drm=False,
        session_kind=session_kind,
        objective=text[:400],
    )
