"""Orchestrator projection."""

from __future__ import annotations

import hashlib
from typing import Any

from app.core.utils import (
    AccountScope,
    scope_redis_key,
)


def _research_cache_key(tool_name: str, query: str, scope: AccountScope | None = None) -> str:
    norm = " ".join(query.lower().split())
    digest = hashlib.sha256(norm.encode("utf-8")).hexdigest()[:24]
    return scope_redis_key(scope, f"jarvis:cache:research:{tool_name}:{digest}")


def _project_tool_result(tool_name: str, result: Any) -> Any:
    """Project raw tool output to compact fields before sending to the next LLM hop."""
    if not isinstance(result, dict):
        return result

    if tool_name in ("propose_crud", "gmail_propose_send"):
        return {
            "id": result.get("proposalId"),
            "status": result.get("status"),
            "title": result.get("entity") or result.get("kind"),
            "summary": result.get("summary"),
        }

    if tool_name == "life_os_read":
        return {
            "timezone": result.get("timezone"),
            "counts": result.get("counts"),
            "filters": result.get("filters"),
            "projects": [
                {
                    "id": p.get("id"),
                    "status": p.get("status"),
                    "title": p.get("title"),
                    "priority": p.get("priority"),
                    "targetDate": p.get("targetDate"),
                }
                for p in (result.get("projects") or [])[:25]
                if isinstance(p, dict)
            ],
            "tasks": [
                {
                    k: t.get(k)
                    for k in (
                        "id",
                        "status",
                        "title",
                        "description",
                        "dueDate",
                        "priority",
                        "workspaceProjectId",
                        "subtasks",
                    )
                }
                for t in (result.get("tasks") or [])[:30]
                if isinstance(t, dict)
            ],
            "habits": [
                {
                    "id": h.get("id"),
                    "title": h.get("name"),
                    "cadence": h.get("cadence"),
                    "status": "active" if h.get("isActive") else "paused",
                }
                for h in (result.get("habits") or [])[:20]
                if isinstance(h, dict)
            ],
            "goals": [
                {
                    "id": g.get("id"),
                    "title": g.get("title"),
                    "horizon": g.get("horizon"),
                    "current": g.get("current"),
                    "target": g.get("target"),
                    "unit": g.get("unit"),
                    "status": g.get("status"),
                }
                for g in (result.get("goals") or [])[:20]
                if isinstance(g, dict)
            ],
            "reminders": [
                {
                    "id": r.get("id"),
                    "title": r.get("title"),
                    "dueAt": r.get("dueAt"),
                    "dueDisplay": r.get("dueDisplay"),
                }
                for r in (result.get("reminders") or [])[:20]
                if isinstance(r, dict)
            ],
            "schedules": [
                {
                    "id": s.get("id"),
                    "name": s.get("name"),
                    "startTime": s.get("startTime"),
                    "weekdays": s.get("weekdays"),
                    "isActive": s.get("isActive"),
                }
                for s in (result.get("schedules") or [])[:20]
                if isinstance(s, dict)
            ],
            "budgets": [
                {
                    "id": b.get("id"),
                    "title": b.get("category"),
                    "limitRupees": b.get("monthlyLimitRupees"),
                }
                for b in (result.get("budgets") or [])[:20]
                if isinstance(b, dict)
            ],
        }

    if tool_name in (
        "research",
        "web_search",
        "search_news",
        "scrape_website",
        "find_businesses_without_website",
    ):
        data = result.get("data") if isinstance(result.get("data"), dict) else result
        projected: dict[str, Any] = {
            "provider": result.get("provider") or data.get("source"),
            "query": result.get("query") or data.get("query"),
            "status": "error" if result.get("error") else "ok",
        }
        if result.get("error"):
            projected["summary"] = str(result["error"])[:200]
            return projected

        raw_items = (
            data.get("results")
            or data.get("webLeads")
            or data.get("leadsWithoutWebsite")
            or data.get("places")
            or data.get("papers")
            or data.get("tools")
        )
        if isinstance(raw_items, list):
            projected["items"] = [
                {
                    "id": item.get("id") or item.get("paperId") or item.get("primaryId"),
                    "status": "ok",
                    "title": str(
                        item.get("title") or item.get("name") or item.get("capability") or ""
                    )[:120],
                    "summary": str(
                        item.get("snippet")
                        or item.get("description")
                        or item.get("address")
                        or item.get("abstract")
                        or ""
                    )[:220],
                    "url": item.get("url") or item.get("mapsUrl") or item.get("websiteUri") or "",
                    "phone": item.get("phone") or "",
                    "rating": item.get("rating"),
                    "reviews": item.get("reviews"),
                    "websiteStatus": item.get("websiteStatus") or "",
                    "websiteVerificationStatus": item.get("websiteVerificationStatus") or "",
                    "locationMatch": item.get("locationMatch"),
                    "publishedAt": item.get("publishedAt") or "",
                    "observedAt": item.get("observed_at") or item.get("observedAt") or "",
                }
                for item in raw_items[:8]
                if isinstance(item, dict)
            ]
        elif isinstance(data.get("pages"), list):
            pages = data["pages"]
            first_excerpt = ""
            if pages and isinstance(pages[0], dict):
                first_excerpt = str(pages[0].get("content") or "")[:240]
            projected["url"] = data.get("url") or result.get("url")
            projected["summary"] = first_excerpt
            projected["pageCount"] = len(pages)
        elif isinstance(data.get("data"), dict) and data["data"].get("markdown"):
            projected["url"] = data.get("url") or result.get("url")
            projected["summary"] = str(data["data"]["markdown"])[:240]
        elif data.get("data"):
            projected["summary"] = str(data.get("data"))[:240]
        return projected

    if tool_name == "workspace_read":
        events = result.get("events") if isinstance(result.get("events"), list) else []
        return {
            "status": "error" if result.get("ok") is False or result.get("error") else "ok",
            "account": result.get("account"),
            "partial": bool(result.get("partial")),
            "error": result.get("error"),
            "events": [
                {
                    "id": item.get("id"),
                    "summary": item.get("summary") or item.get("title"),
                    "start": item.get("start"),
                    "end": item.get("end"),
                    "status": item.get("status"),
                }
                for item in events[:20]
                if isinstance(item, dict)
            ],
        }

    if tool_name == "gmail_check_attention":
        return {
            "status": "ok" if result.get("ok") else "error",
            "summary": f"{result.get('attentionCount', 0)} unread email(s) requiring attention",
            "items": [
                {
                    "id": it.get("id"),
                    "title": it.get("subject"),
                    "summary": f"{it.get('sender', '')} [{it.get('urgency', '')}]",
                }
                for it in (result.get("items") or [])[:6]
                if isinstance(it, dict)
            ],
        }

    if tool_name == "browser_open_or_apply":
        if isinstance(result.get("browserLaunch"), dict):
            bl = result["browserLaunch"]
            return {
                "id": bl.get("sessionId"),
                "status": bl.get("status") or "queued",
                "title": bl.get("provider"),
                "url": bl.get("url"),
            }
        if isinstance(result.get("browserLaunchChoice"), dict):
            ch = result["browserLaunchChoice"]
            return {
                "status": "awaiting_provider",
                "title": ch.get("site"),
                "summary": f"recommended={ch.get('recommended')}",
                "url": ch.get("url"),
            }

    if tool_name.startswith("obsidian_"):
        return {
            "status": "ok",
            "title": result.get("title") or result.get("relativePath"),
            "summary": result.get("relativePath") or result.get("message"),
        }

    return {
        k: v for k, v in result.items() if k in ("id", "status", "title", "summary", "url", "error")
    } or {"status": "ok"}


def _compact_outputs_for_jobs(
    tool_outputs: dict[str, Any],
    queued_proposals: list[dict[str, Any]],
    notes_saved: list[dict[str, Any]],
    browser_launched_card: dict[str, Any] | None,
) -> dict[str, Any]:
    """Build a compact JSON-serializable summary of tool outputs for background ARQ jobs."""
    compact: dict[str, Any] = {}
    if "clarification" in tool_outputs:
        compact["clarification"] = tool_outputs["clarification"]
    if "life_os_proposal" in tool_outputs and isinstance(tool_outputs["life_os_proposal"], dict):
        compact["life_os_proposal"] = _project_tool_result(
            "propose_crud", tool_outputs["life_os_proposal"]
        )
    elif queued_proposals:
        compact["life_os_proposal"] = _project_tool_result("propose_crud", queued_proposals[0])
        compact["proposals"] = [
            _project_tool_result("propose_crud", p) for p in queued_proposals[:4]
        ]
    for key, val in tool_outputs.items():
        if key == "research" or key.startswith("research_"):
            compact["research"] = _project_tool_result("research", val)
            if isinstance(val, dict) and isinstance(val.get("data"), dict):
                data = val["data"]
                if data.get("leadsWithoutWebsite"):
                    compact["research"]["leadsWithoutWebsite"] = True
                if data.get("results"):
                    compact["research"]["webResults"] = True
                if data.get("pages"):
                    compact["research"]["pages"] = True
            break
    if notes_saved:
        compact["notes"] = {"noteSaved": True, "count": len(notes_saved)}
    if browser_launched_card:
        compact["browser"] = {"browserLaunch": True}
    return compact
