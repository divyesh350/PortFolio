"""Orchestrator replies."""

from __future__ import annotations

from typing import Any

from app.services.assistant_requests import task_reply
from app.services.neural.intent import review_entities


def _unavailable_model_reply(
    *,
    unavailable_reason: str | None = None,
    last_http_status: int | None = None,
) -> str:
    preserved = "Your message is preserved"
    if last_http_status in (401, 403) or unavailable_reason == "no_eligible_models":
        return (
            "AI models could not be reached for this turn, so I could not generate a full answer "
            f"right now. {preserved} — please retry in a moment or check provider keys in Settings."
        )
    if last_http_status == 413:
        return (
            "The available free models rejected this turn because the request was too large. "
            f"{preserved} — please retry in a moment."
        )
    if last_http_status == 429:
        return (
            "The available free models are rate-limited right now. "
            f"{preserved} — please retry in a moment."
        )
    return (
        "AI models failed to generate a full answer for this turn. "
        f"{preserved} — please retry in a moment."
    )


def _build_deterministic_reply(
    assistant_name: str,
    prompt: str,
    regions: list[str],
    tool_outputs: dict[str, Any],
    *,
    unavailable_reason: str | None = None,
    last_http_status: int | None = None,
) -> str:
    has_non_rag_output = any(k != "rag" for k in tool_outputs)
    if regions == ["voice"] and not has_non_rag_output:
        return f"{assistant_name} online. All multi-agent tools and voice pipelines are ready."

    lines: list[str] = []
    if "clarification" in tool_outputs:
        return str(tool_outputs["clarification"]["question"])
    if "browser" in tool_outputs:
        b = tool_outputs["browser"]
        if b.get("browserLaunchChoice"):
            ch = b["browserLaunchChoice"]
            lines.append(
                f"BrowserAgent is ready to open **{ch['url']}** (recommended: **{ch['recommended']}**). Choose a browser configuration below to launch."
            )
        elif b.get("browserLaunch"):
            bl = b["browserLaunch"]
            lines.append(
                f"Launched browser session `{bl['sessionId']}` on **{bl['provider']}** for {bl['url']}."
            )

    workspace_results = [
        v
        for k, v in tool_outputs.items()
        if (
            k in {"workspace", "calendar", "workspace_read"} or str(k).startswith("workspace_read_")
        )
        and isinstance(v, dict)
    ]
    for cal in workspace_results:
        if cal.get("ok") is False or cal.get("error"):
            lines.append(str(cal.get("error") or "Calendar could not be read."))
            continue
        events = cal.get("events")
        if not isinstance(events, list):
            lines.append("Calendar was read, but no event list was returned.")
            continue
        if not events:
            lines.append("Calendar read returned **0** events for that day.")
            continue
        lines.append(f"Calendar has **{len(events)}** event(s):")
        for item in events[:12]:
            if not isinstance(item, dict):
                continue
            title = item.get("summary") or item.get("title") or "Untitled event"
            start = item.get("start") or {}
            end = item.get("end") or {}
            start_label = ""
            end_label = ""
            if isinstance(start, dict):
                start_label = str(start.get("dateTime") or start.get("date") or "")
            elif start:
                start_label = str(start)
            if isinstance(end, dict):
                end_label = str(end.get("dateTime") or end.get("date") or "")
            elif end:
                end_label = str(end)
            when = " - ".join(part for part in (start_label, end_label) if part)
            lines.append(f"- **{title}**" + (f" ({when})" if when else ""))

    gmail_results = [
        v
        for k, v in tool_outputs.items()
        if (k == "gmail" or k.startswith("gmail_check_attention_")) and isinstance(v, dict)
    ]
    for gm in gmail_results:
        if gm.get("ok"):
            lines.append(
                f"Gmail checked ({gm.get('email')}): **{gm.get('attentionCount', 0)}** unread email(s) require attention."
            )
            for item in gm.get("items", [])[:4]:
                lines.append(f"- [{item['urgency']}] **{item['subject']}** from {item['sender']}")
        else:
            lines.append(gm.get("error") or "Gmail check unavailable.")

    proposal_results = [
        v
        for k, v in tool_outputs.items()
        if (k == "life_os_proposal" or k.startswith(("propose_crud_", "workspace_propose_")))
        and isinstance(v, dict)
        and v.get("proposalId")
    ]
    for p in proposal_results:
        lines.append(
            f"Queued approval proposal: **{p['summary']}** (approve or reject from the UI)."
        )

    life_os_results = [
        v
        for k, v in tool_outputs.items()
        if (k == "life_os" or k.startswith("life_os_read_")) and isinstance(v, dict)
    ]
    for snap in life_os_results:
        if review_entities(prompt):
            focus = []
            for key in ("goals", "projects"):
                if key[:-1] not in prompt.lower():
                    continue
                rows = snap.get(key) or []
                lines.append(f"**{key.title()}**" if rows else f"No {key} found.")
                for item in rows:
                    title = item.get("title") or "Untitled"
                    status = item.get("status") or "unspecified"
                    lines.append(f"- {title} ({status})")
                    if status.lower() not in {"completed", "done", "cancelled", "archived"}:
                        linked = next(
                            (
                                t["title"]
                                for t in snap.get("tasks", [])
                                if item.get("id")
                                and t.get("goalId" if key == "goals" else "workspaceProjectId")
                                == item["id"]
                                and t.get("status") not in {"completed", "done", "cancelled"}
                            ),
                            None,
                        )
                        focus.append(
                            f"{title} — "
                            + (
                                f"start with {linked}"
                                if linked
                                else "define one measurable milestone and its first task"
                            )
                        )
            if focus and "plan" in prompt.lower():
                lines.append("**Suggested plan**")
                lines.extend(f"{n}. {item}" for n, item in enumerate(focus[:5], 1))
            continue
        if "task" in prompt.lower():
            lines.append(task_reply(snap, prompt, detailed=True))
            continue
        open_tasks = [t for t in (snap.get("tasks") or []) if t.get("status") != "completed"]
        active_habits = [h for h in (snap.get("habits") or []) if h.get("isActive", True)]
        reminders = snap.get("reminders") or []
        projects = [p for p in (snap.get("projects") or []) if p.get("status") == "active"]
        lines.append(
            f"Life OS snapshot: **{len(open_tasks)}** open task(s), **{len(active_habits)}** active habit(s), "
            f"**{len(reminders)}** pending reminder(s), **{len(projects)}** active project(s)."
        )
        for t in open_tasks[:5]:
            lines.append(
                f"- Task: **{t.get('title', 'Untitled')}** ({t.get('priority', 'medium')})"
            )
        for h in active_habits[:4]:
            lines.append(f"- Habit: **{h.get('name', 'Habit')}** ({h.get('cadence', 'daily')})")
        for r in reminders[:4]:
            lines.append(f"- Reminder: **{r.get('title', 'Reminder')}**")

    research_key = next(
        (k for k in tool_outputs if k == "research" or k.startswith("research_")),
        None,
    )
    if research_key is not None:
        r = tool_outputs[research_key]
        # Handle unified research result format
        if r.get("error"):
            lines.append(f"Research error: {r['error']}")
        else:
            provider = r.get("provider", "unknown")
            data = r.get("data", {})
            lines.append(f"Research complete via **{provider}**:")

            # Handle different data shapes from various providers
            if isinstance(data, dict):
                # Local business leads (Google Places or web directory fallback)
                if "leadsWithoutWebsite" in data or "webLeads" in data:
                    q_label = data.get("query") or "your search"
                    leads_no_site = data.get("leadsWithoutWebsite") or []
                    sample_with_site = data.get("sampleWithWebsite") or []
                    web_leads = data.get("webLeads") or []

                    if data.get("note"):
                        lines.append(str(data["note"]))
                    if leads_no_site:
                        lines.append(
                            f"Found **{len(leads_no_site)}** businesses needing website verification for **{q_label}**:"
                        )
                        lines.append("")
                        lines.append("| Business | Address | Phone | Rating |")
                        lines.append("|---|---|---|---|")
                        for biz in leads_no_site[:10]:
                            name = str(biz.get("name") or "Unknown").replace("|", "/")
                            addr = str(biz.get("address") or "—").replace("|", "/")
                            phone = str(biz.get("phone") or "—").replace("|", "/")
                            rating = biz.get("rating")
                            rating_str = f"{rating}" if rating is not None else "—"
                            lines.append(f"| **{name}** | {addr} | {phone} | {rating_str} |")
                    elif sample_with_site:
                        with_count = data.get("withWebsiteCount", len(sample_with_site))
                        lines.append(
                            f"Found **0** businesses needing website verification for **{q_label}** "
                            f"({with_count} businesses had websites listed):"
                        )
                        for biz in sample_with_site[:5]:
                            site = biz.get("websiteUri") or "website listed"
                            lines.append(
                                f"- **{biz.get('name', 'Unknown')}** — {biz.get('address', '')} ({site})"
                            )
                    elif web_leads:
                        lines.append(f"Directory results for **{q_label}**:")
                        for item in web_leads[:5]:
                            lines.append(
                                f"- [{item.get('title', 'Result')}]({item.get('url', '')})"
                            )
                        if data.get("note"):
                            lines.append(f"\n> {data['note']}")
                    else:
                        lines.append(
                            f"No matching businesses were found for **{q_label}**. "
                            "Try specifying a clearer business category and city/neighborhood."
                        )
                # Web search results
                elif data.get("results"):
                    lines.append("Results:")
                    for item in data["results"][:4]:
                        lines.append(f"- [{item['title']}]({item['url']})")
                # Scraped website pages (Firecrawl v2 scrape)
                elif isinstance(data.get("pages"), list) and data["pages"]:
                    for page in data["pages"][:2]:
                        if isinstance(page, dict):
                            p_title = page.get("title") or page.get("url") or "Scraped page"
                            p_url = page.get("url") or data.get("url") or ""
                            p_content = str(page.get("content") or "")[:600]
                            lines.append(f"### [{p_title}]({p_url})\n{p_content}")
                # Academic papers
                elif data.get("papers"):
                    lines.append(f"Found {len(data['papers'])} papers:")
                    for paper in data["papers"][:3]:
                        title = paper.get("title", "Untitled")
                        paper_id = paper.get("primaryId") or paper.get("paperId", "")
                        lines.append(f"- {title} [{paper_id}]")
                # Alexandria tools
                elif data.get("tools"):
                    lines.append(f"Found {len(data['tools'])} data tools:")
                    for tool in data["tools"][:3]:
                        lines.append(
                            f"- {tool.get('provider')}/{tool.get('capability')}: {tool.get('description', '')[:80]}"
                        )
                # Agent results
                elif data.get("data"):
                    # Firecrawl Agent returns {data: {...}, status: ..., creditsUsed: ...}
                    agent_data = data.get("data", {})
                    if isinstance(agent_data, dict) and agent_data.get("founders"):
                        lines.append("Founders:")
                        for f in agent_data["founders"][:3]:
                            lines.append(f"- {f.get('name')} ({f.get('role', '')})")
                    elif isinstance(agent_data, dict):
                        for k, v in list(agent_data.items())[:5]:
                            lines.append(f"- **{k}**: {str(v)[:160]}")
                    else:
                        lines.append(f"Result: {str(agent_data)[:200]}")
                else:
                    summary_items = [
                        f"- **{k}**: {str(v)[:140]}"
                        for k, v in data.items()
                        if v not in (None, "", [], {})
                    ][:5]
                    if summary_items:
                        lines.extend(summary_items)
                    else:
                        lines.append("No results were returned for that query.")
    if not lines:
        lines.append(
            _unavailable_model_reply(
                unavailable_reason=unavailable_reason,
                last_http_status=last_http_status,
            )
        )
    return "\n".join(lines)
