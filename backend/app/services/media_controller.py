"""
File: media_controller.py
Description: Shared Music & Media controller for JARVIS across Chat, Voice,
             Media Bar Player, and Live Browser.

Responsibilities:
    - Parse natural-language media control and playback intents ("play relaxing
      music", "play Kesariya on YouTube", "pause the music", "resume", "next song",
      "stop the music", "increase volume", "what song is playing?").
    - Search YouTube via safe web search, verify valid watch IDs, maintain a queue
      and playback state in Redis + `JarvisChatSession.contextJson`.
    - Coordinate playback cleanly with Voice TTS (duck/pause metadata) and reflect
      real player events reported from the frontend (`POST /api/jarvis/media/state`).

Dependencies:
    - redis.asyncio
    - sqlalchemy

Used by:
    - app.services.orchestrator
    - app.api.jarvis

Author: Divyesh
Created: 2026-12-17
"""

from __future__ import annotations

import contextlib
import json
import re
from typing import Any
from urllib.parse import parse_qs, quote_plus, urlparse

import httpx
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import redis_get_str, redis_set_str
from app.services.research_tools import web_search
from app.services.session_context import (
    load_session_context,
    save_session_context,
    update_media_state,
)

MEDIA_GLOBAL_STATE_KEY = "jarvis:media:state:active"
MEDIA_STATE_TTL_SEC = 86400
_YT_ID_RE = re.compile(r"^[\w-]{11}$", re.ASCII)

_MOOD_QUERY_MAP: dict[str, str] = {
    "relaxing music": "relaxing ambient instrumental music playlist",
    "calm music": "calm ambient piano music relax",
    "chill music": "chill lofi beats study music",
    "focus music": "deep focus instrumental study music",
    "study music": "lofi hip hop beats to study to",
    "lofi": "lofi chill beats mix",
    "lo-fi": "lofi chill beats mix",
    "workout music": "high energy workout music mix",
    "hindi songs": "best soothing hindi acoustic songs",
    "sleep music": "deep sleep ambient peaceful music",
}

_PAUSE_RE = re.compile(
    r"^(?:pause|hold)(?: (?:the )?(?:music|song|track|audio|playback|video|player))?$",
    re.IGNORECASE,
)
_RESUME_RE = re.compile(
    r"^(?:resume|unpause|continue)(?: playing)?(?: (?:the )?(?:music|song|track|audio|playback))?$",
    re.IGNORECASE,
)
_STOP_RE = re.compile(
    r"^(?:stop|turn off|mute|close)(?: (?:the )?(?:music|song|track|audio|playback|player))$",
    re.IGNORECASE,
)
_NEXT_RE = re.compile(
    r"^(?:(?:play|skip)(?: to)? (?:the )?next(?: (?:song|track|music|one))?|next song|next track|skip(?: song| track)?)$",
    re.IGNORECASE,
)
_PREV_RE = re.compile(
    r"^(?:(?:play|go back to) (?:the )?previous(?: (?:song|track))?|previous song|previous track)$",
    re.IGNORECASE,
)
_NOW_PLAYING_RE = re.compile(
    r"^(?:what (?:song|music|track) is(?: currently)? playing|which song is playing|what(?:'s| is) playing(?: now)?|now playing|current song)\??$",
    re.IGNORECASE,
)
_VOL_PCT_RE = re.compile(
    r"(?:set|turn|change)?\s*(?:the\s+)?(?:music\s+|media\s+|player\s+)?volume\s+(?:to\s+)?(\d{1,3})\s*%?",
    re.IGNORECASE,
)
_VOL_UP_RE = re.compile(
    r"\b(?:increase|raise|turn up|louder|volume up|boost)\b.*\b(?:volume|music|song|audio)\b|\b(?:volume up|louder)\b",
    re.IGNORECASE,
)
_VOL_DOWN_RE = re.compile(
    r"\b(?:decrease|lower|turn down|quieter|softer|volume down|reduce)\b.*\b(?:volume|music|song|audio)\b|\b(?:volume down|quieter|softer)\b",
    re.IGNORECASE,
)
_PLAY_MEDIA_RE = re.compile(
    r"^(?:please )?play\s+(?:me\s+)?(.+?)(?:\s+on youtube)?$",
    re.IGNORECASE,
)
_NON_MEDIA_PLAY_RE = re.compile(
    r"^(?:(?:my|the)\s+)?(?:reminders?|tasks?|messages?|schedule|goals?|habits?|projects?|jobs?)\b",
    re.IGNORECASE,
)


def default_media_state() -> dict[str, Any]:
    """Return baseline empty player state."""
    return {
        "status": "idle",  # idle | playing | paused | stopped
        "volume": 80,
        "muted": False,
        "currentTrack": None,
        "queue": [],
        "currentIndex": 0,
        "progressSec": 0,
        "durationSec": 0,
        "source": "youtube",
        "autoplayBlocked": False,
        "lastEvent": "init",
    }


async def get_media_state(
    db: AsyncSession | None,
    redis_client: Redis | None,
    *,
    session_id: str | None = None,
) -> dict[str, Any]:
    """Load shared media playback state from session context or global Redis state."""
    state = default_media_state()
    if session_id:
        ctx = await load_session_context(db, redis_client, session_id)
        sess_media = ctx.get("activeMedia")
        if isinstance(sess_media, dict) and sess_media:
            state.update(sess_media)
            return state

    raw = await redis_get_str(redis_client, MEDIA_GLOBAL_STATE_KEY)
    if raw:
        with contextlib.suppress(json.JSONDecodeError, TypeError):
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                state.update(parsed)
    return state


async def persist_media_state(
    db: AsyncSession | None,
    redis_client: Redis | None,
    state: dict[str, Any],
    *,
    session_id: str | None = None,
) -> dict[str, Any]:
    """Persist shared media playback state to Redis and active chat session context."""
    clean = {**default_media_state(), **state}
    await redis_set_str(
        redis_client,
        MEDIA_GLOBAL_STATE_KEY,
        json.dumps(clean, default=str),
        ex=MEDIA_STATE_TTL_SEC,
    )
    if session_id:
        ctx = await load_session_context(db, redis_client, session_id)
        updated = update_media_state(ctx, clean)
        await save_session_context(db, redis_client, session_id, updated)
    return clean


def extract_youtube_tracks(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Extract and deduplicate valid YouTube `/watch?v=` tracks from search results."""
    tracks: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for item in results:
        url = str(item.get("url") or "").strip()
        if not url:
            continue
        try:
            parsed = urlparse(url)
        except ValueError:
            continue
        host = (parsed.hostname or "").lower()
        if host not in ("www.youtube.com", "youtube.com", "music.youtube.com", "m.youtube.com"):
            continue
        if parsed.path != "/watch":
            continue
        vid = parse_qs(parsed.query).get("v", [""])[0]
        if not _YT_ID_RE.fullmatch(vid) or vid in seen_ids:
            continue
        seen_ids.add(vid)
        raw_title = str(item.get("title") or "YouTube Track").strip()
        clean_title = re.sub(r"\s*[-|]\s*YouTube$", "", raw_title, flags=re.IGNORECASE).strip()
        tracks.append(
            {
                "videoId": vid,
                "title": clean_title[:120] or "YouTube Track",
                "url": f"https://www.youtube.com/watch?v={vid}",
                "embedUrl": f"https://www.youtube.com/embed/{vid}?autoplay=1&enablejsapi=1",
                "snippet": str(item.get("snippet") or "")[:180],
            }
        )
    return tracks


async def search_youtube_tracks(
    db: AsyncSession, query: str, *, limit: int = 6
) -> list[dict[str, Any]]:
    """Search verified YouTube tracks for a song, artist, or mood prompt."""
    clean_q = re.sub(r"\s+on youtube$", "", query.strip(), flags=re.IGNORECASE).strip()
    lower_q = clean_q.lower()
    expanded = _MOOD_QUERY_MAP.get(lower_q)
    if not expanded:
        # Handle broad mood requests like "play relaxing music" / "play calm songs"
        for mood_key, mood_q in _MOOD_QUERY_MAP.items():
            if mood_key in lower_q:
                expanded = mood_q
                break
    search_term = expanded or clean_q
    try:
        res = await web_search(db, f"site:youtube.com/watch {search_term}", limit=limit)
    except (RuntimeError, OSError, ValueError, httpx.HTTPError):
        return []
    return extract_youtube_tracks(list(res.get("results") or []))


def _detect_volume_delta(clean: str) -> tuple[str, int] | None:
    pct_m = _VOL_PCT_RE.search(clean)
    if pct_m:
        val = max(0, min(100, int(pct_m.group(1))))
        return ("set", val)
    if _VOL_UP_RE.search(clean):
        return ("delta", 15)
    if _VOL_DOWN_RE.search(clean):
        return ("delta", -15)
    return None


async def handle_media_intent(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    prompt: str,
    session_id: str | None = None,
    history: list[dict[str, str]] | None = None,
) -> dict[str, Any] | None:
    """
    Detect and execute chat/voice media playback & control commands.

    Returns a structured dict with `reply`, `mediaAction`, and `mediaState` when handled,
    or `None` when the prompt is unrelated to media.
    """
    clean = (prompt or "").strip().rstrip("!.?")
    if not clean:
        return None

    # Ignore explicit third-party desktop app opens (handled by Browser Copilot)
    if re.search(r"\b(?:open|in)\s+(?:spotify|apple music|soundcloud)\b", clean, re.IGNORECASE):
        return None

    state = await get_media_state(db, redis_client, session_id=session_id)
    queue: list[dict[str, Any]] = list(state.get("queue") or [])
    current_idx = int(state.get("currentIndex") or 0)
    current_track = state.get("currentTrack")

    # 1. What song is playing?
    if _NOW_PLAYING_RE.match(clean):
        if isinstance(current_track, dict) and state.get("status") in ("playing", "paused"):
            title = current_track.get("title") or "Unknown track"
            st = state.get("status")
            vol = state.get("volume", 80)
            prefix = "Currently playing" if st == "playing" else "Currently paused"
            reply = f"{prefix}: {title} (volume {vol}%).\n{current_track.get('url', '')}".strip()
        else:
            reply = "Nothing is playing right now. Tell me a song, artist, or mood to play."
        return {
            "reply": reply,
            "mediaAction": {"action": "status", "state": state},
            "mediaState": state,
            "needsInput": False,
        }

    # 2. Pause
    if _PAUSE_RE.match(clean):
        if not isinstance(current_track, dict) or state.get("status") in ("idle", "stopped"):
            return {
                "reply": "No track is active right now.",
                "mediaAction": {"action": "status", "state": state},
                "mediaState": state,
                "needsInput": False,
            }
        next_state = await persist_media_state(
            db,
            redis_client,
            {**state, "status": "paused", "lastEvent": "user_pause"},
            session_id=session_id,
        )
        return {
            "reply": f"Paused {current_track.get('title', 'playback')}.",
            "mediaAction": {"action": "pause", "state": next_state},
            "mediaState": next_state,
            "needsInput": False,
        }

    # 3. Resume
    if _RESUME_RE.match(clean):
        if not isinstance(current_track, dict):
            return {
                "reply": "There is no paused song to resume. Tell me what you'd like to play.",
                "mediaAction": {"action": "status", "state": state},
                "mediaState": state,
                "needsInput": True,
            }
        next_state = await persist_media_state(
            db,
            redis_client,
            {**state, "status": "playing", "lastEvent": "user_resume"},
            session_id=session_id,
        )
        return {
            "reply": f"Resuming {current_track.get('title', 'playback')}.",
            "mediaAction": {"action": "resume", "track": current_track, "state": next_state},
            "mediaState": next_state,
            "needsInput": False,
        }

    # 4. Stop
    if _STOP_RE.match(clean):
        next_state = await persist_media_state(
            db,
            redis_client,
            {**state, "status": "stopped", "currentTrack": None, "lastEvent": "user_stop"},
            session_id=session_id,
        )
        return {
            "reply": "Stopped music playback.",
            "mediaAction": {"action": "stop", "state": next_state},
            "mediaState": next_state,
            "needsInput": False,
        }

    # 5. Next / Previous
    if _NEXT_RE.match(clean) or _PREV_RE.match(clean):
        is_prev = bool(_PREV_RE.match(clean))
        if not queue:
            return {
                "reply": "The playback queue is empty. Tell me a song or mood to play.",
                "mediaAction": {"action": "status", "state": state},
                "mediaState": state,
                "needsInput": True,
            }
        new_idx = (current_idx - 1) % len(queue) if is_prev else (current_idx + 1) % len(queue)
        track = queue[new_idx]
        next_state = await persist_media_state(
            db,
            redis_client,
            {
                **state,
                "status": "playing",
                "currentTrack": track,
                "currentIndex": new_idx,
                "progressSec": 0,
                "lastEvent": "prev_track" if is_prev else "next_track",
            },
            session_id=session_id,
        )
        verb = "Previous" if is_prev else "Next"
        return {
            "reply": f"{verb} track: {track.get('title')}\n{track.get('url')}",
            "mediaAction": {"action": "play", "track": track, "state": next_state},
            "mediaState": next_state,
            "needsInput": False,
        }

    # 6. Volume control
    vol_cmd = _detect_volume_delta(clean)
    if vol_cmd is not None:
        kind, val = vol_cmd
        cur_vol = int(state.get("volume") or 80)
        new_vol = val if kind == "set" else max(0, min(100, cur_vol + val))
        next_state = await persist_media_state(
            db,
            redis_client,
            {**state, "volume": new_vol, "muted": new_vol == 0, "lastEvent": "user_volume"},
            session_id=session_id,
        )
        return {
            "reply": f"Media volume set to {new_vol}%.",
            "mediaAction": {"action": "volume", "volume": new_vol, "state": next_state},
            "mediaState": next_state,
            "needsInput": False,
        }

    # 7. Follow-up after "Which song or artist should I play?"
    last_assistant = next(
        (m.get("content", "") for m in reversed(history or []) if m.get("role") == "assistant"),
        "",
    )
    song_query: str | None = None
    if (
        last_assistant == "Which song or artist should I play?"
        and re.fullmatch(r"[\w &',-]{1,90}", clean)
        and not re.match(
            r"^(?:play|stop|no|cancel|never mind|find|search|apply|show|open|tell|list|create|delete|add|what|how|why|when|can|please|jarvis)\b",
            clean,
            re.IGNORECASE,
        )
    ):
        song_query = re.sub(r"^(?:the song is |the artist is |song )", "", clean, flags=re.I)

    if song_query is None:
        play_m = _PLAY_MEDIA_RE.match(clean)
        if not play_m:
            return None
        candidate = play_m.group(1).strip()
        if _NON_MEDIA_PLAY_RE.match(candidate):
            return None
        song_query = candidate

    song_query = re.sub(r"\s+on youtube$", "", song_query, flags=re.IGNORECASE).strip()
    if song_query.lower() in ("music", "some music", "a song", "some song", "song", ""):
        return {
            "reply": "Which song, artist, or mood should I play? For example, 'play relaxing music' or 'play Kesariya'.",
            "mediaAction": {"action": "clarify", "state": state},
            "mediaState": state,
            "needsInput": True,
        }

    tracks = await search_youtube_tracks(db, song_query, limit=6)
    if not tracks:
        fallback_url = f"https://www.youtube.com/results?search_query={quote_plus(song_query)}"
        return {
            "reply": f"I couldn't find a direct playable YouTube track right now. Search YouTube here:\n{fallback_url}",
            "mediaAction": {"action": "search_fallback", "url": fallback_url, "state": state},
            "mediaState": state,
            "needsInput": False,
        }

    primary = tracks[0]
    next_state = await persist_media_state(
        db,
        redis_client,
        {
            **state,
            "status": "playing",
            "currentTrack": primary,
            "queue": tracks,
            "currentIndex": 0,
            "progressSec": 0,
            "muted": False,
            "lastEvent": "user_play",
        },
        session_id=session_id,
    )
    return {
        "reply": f"Playing {primary['title']} ({len(tracks)} queued)\n{primary['url']}",
        "mediaAction": {
            "action": "play",
            "track": primary,
            "queue": tracks,
            "state": next_state,
        },
        "mediaState": next_state,
        "needsInput": False,
    }
