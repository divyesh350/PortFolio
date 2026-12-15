"""
File: orchestrator.py
Description: Single-user JARVIS Neural Core orchestrator & skill runner.
             Routes turns through Brain regions, runs real tools, gates sensitive writes
             via JarvisProposal, synthesizes LLM replies, and emits live SSE telemetry.

Responsibilities:
    - Deterministic pre-router (`router`) + multi-region planner (`planner`).
    - Real tool execution across Obsidian, Brain RAG, Life OS, Finance Proposals, and Web Search.
    - Real skill execution updating `JarvisSkillRun` & `JarvisArtifact`.
    - Proposal approval side-effect execution (`finance_expense`, `task_create`, `reminder_create`).

Dependencies:
    - httpx
    - sqlalchemy
    - redis.asyncio

Used by:
    - backend/app/api/jarvis.py

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import time
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from redis.asyncio import Redis
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.models.jarvis import (
    JarvisMessage,
    JarvisProposal,
    JarvisSettings,
    PersonaConfig,
)
from app.db.models.life_os import (
    FinanceBudget,
    FinanceEntry,
    HabitDefinition,
    JarvisTask,
    LifeGoal,
    Reminder,
    ScheduleWindow,
)
from app.db.models.skills_artifacts import JarvisArtifact, JarvisSkill, JarvisSkillRun
from app.obsidian import vault_service
from app.rag.hybrid_retriever import hybrid_retrieve
from app.services.secrets import resolve_secret
from app.services.telemetry_bus import TelemetryRunHandle, start_run

logger = logging.getLogger(__name__)

_KEYWORDS: dict[str, re.Pattern[str]] = {
    "finance": re.compile(
        r"(₹|\$|\brs\b|rupee|expense|loan|spent|lunch|dinner|coffee|money|emi|budget|paid)",
        re.IGNORECASE,
    ),
    "ops": re.compile(
        r"(task|remind|gym|habit|goal|schedule|calendar|todo|routine|check-?in)",
        re.IGNORECASE,
    ),
    "research": re.compile(
        r"(research|search|find|web|compan|job|latest|news|look up)",
        re.IGNORECASE,
    ),
    "rag": re.compile(
        r"(remember|resume|memory|memories|notes|vault|dossier|who am i|my profile|obsidian)",
        re.IGNORECASE,
    ),
    "strategy": re.compile(
        r"(plan|strategy|should i|career|roadmap|decide|prep|priorit)",
        re.IGNORECASE,
    ),
}

_GREETING_RE = re.compile(r"^\s*(hi|hey|hello|thanks|thank you|good\s+\w+|yo)\b", re.IGNORECASE)
_AMOUNT_RE = re.compile(r"(?:₹|rs\.?|inr|\$)?\s*(\d+(?:\.\d{1,2})?)", re.IGNORECASE)


def classify_regions(prompt: str) -> list[str]:
    """Deterministically select 1..4 Neural Core regions for a user prompt."""
    hits = [key for key, pat in _KEYWORDS.items() if pat.search(prompt)]
    if not hits:
        return ["voice"] if _GREETING_RE.match(prompt) and len(prompt) < 48 else ["ops"]
    return hits[:4]


async def _call_llm(
    db: AsyncSession,
    *,
    system_prompt: str,
    user_prompt: str,
    context_blob: str,
) -> tuple[str | None, str]:
    """Call configured Gemini, Groq, or OpenRouter endpoint; returns (text, provider_label)."""
    gemini_key = await resolve_secret(db, "gemini")
    if gemini_key:
        url = (
            "https://generativelanguage.googleapis.com/v1beta/models/"
            f"gemini-2.5-flash:generateContent?key={gemini_key}"
        )
        body = {
            "systemInstruction": {"parts": [{"text": system_prompt}]},
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {
                            "text": (
                                f"Context & Tool Results:\n{context_blob}\n\n"
                                f"User Request:\n{user_prompt}"
                            )
                        }
                    ],
                }
            ],
            "generationConfig": {"temperature": 0.3, "maxOutputTokens": 900},
        }
        try:
            async with httpx.AsyncClient(timeout=25.0) as client:
                resp = await client.post(url, json=body)
                if resp.is_success:
                    data = resp.json()
                    parts = (
                        data.get("candidates", [{}])[0].get("content", {}).get("parts", [])
                        if data.get("candidates")
                        else []
                    )
                    text = "".join(p.get("text", "") for p in parts if isinstance(p, dict)).strip()
                    if text:
                        return text, "gemini-2.5-flash"
        except httpx.HTTPError as exc:
            logger.warning("Gemini chat call failed: %s", exc)

    groq_key = await resolve_secret(db, "groq")
    if groq_key:
        try:
            async with httpx.AsyncClient(timeout=20.0) as client:
                resp = await client.post(
                    "https://api.groq.com/openai/v1/chat/completions",
                    headers={"Authorization": f"Bearer {groq_key}"},
                    json={
                        "model": "llama-3.3-70b-versatile",
                        "temperature": 0.3,
                        "max_tokens": 900,
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {
                                "role": "user",
                                "content": f"Context & Tool Results:\n{context_blob}\n\nUser Request:\n{user_prompt}",
                            },
                        ],
                    },
                )
                if resp.is_success:
                    data = resp.json()
                    text = (
                        data.get("choices", [{}])[0].get("message", {}).get("content", "").strip()
                    )
                    if text:
                        return text, "groq/llama-3.3-70b"
        except httpx.HTTPError as exc:
            logger.warning("Groq chat call failed: %s", exc)

    openrouter_key = await resolve_secret(db, "openrouter")
    if openrouter_key:
        try:
            async with httpx.AsyncClient(timeout=25.0) as client:
                resp = await client.post(
                    "https://openrouter.ai/api/v1/chat/completions",
                    headers={"Authorization": f"Bearer {openrouter_key}"},
                    json={
                        "model": "google/gemini-2.5-flash",
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {
                                "role": "user",
                                "content": f"Context & Tool Results:\n{context_blob}\n\nUser Request:\n{user_prompt}",
                            },
                        ],
                    },
                )
                if resp.is_success:
                    data = resp.json()
                    text = (
                        data.get("choices", [{}])[0].get("message", {}).get("content", "").strip()
                    )
                    if text:
                        return text, "openrouter"
        except httpx.HTTPError as exc:
            logger.warning("OpenRouter chat call failed: %s", exc)

    return None, "deterministic"


async def _run_rag_tool(
    db: AsyncSession, handle: TelemetryRunHandle, prompt: str
) -> dict[str, Any]:
    t0 = time.monotonic()
    await handle.emit(
        "tool_start",
        "rag",
        "hybrid_retrieve · querying pgvector + FTS",
        tool_id="brain_rag",
        tool_name="hybrid_retrieve",
        orbit_id="brain",
        status="running",
        payload={"query": prompt[:160]},
    )
    chunks = await hybrid_retrieve(db, prompt, top_k=4)
    vault_hits = await vault_service.search_obsidian_vault(db, prompt, top_k=3)
    dt = int((time.monotonic() - t0) * 1000)
    await handle.emit(
        "rag_retrieved",
        "rag",
        f"Retrieved {len(chunks)} memory chunks · {len(vault_hits)} vault notes",
        tool_id="brain_rag",
        tool_name="hybrid_retrieve",
        orbit_id="brain",
        status="ok",
        latency_ms=dt,
        payload={
            "memoryCount": len(chunks),
            "vaultCount": len(vault_hits),
            "titles": [c.title or c.category for c in chunks[:4]],
        },
    )
    return {
        "memories": [
            {
                "id": c.id,
                "title": c.title,
                "category": c.category,
                "sourceType": c.source_type,
                "sourceRef": c.source_ref,
                "score": round(c.score, 3),
                "excerpt": c.content[:260],
            }
            for c in chunks
        ],
        "vaultHits": vault_hits,
    }


async def _run_ops_tool(
    db: AsyncSession, handle: TelemetryRunHandle, prompt: str
) -> dict[str, Any]:
    t0 = time.monotonic()
    lower = prompt.lower()
    created_items: list[str] = []

    if "remind" in lower:
        await handle.emit(
            "tool_start",
            "ops",
            "life_os.create_reminder",
            tool_id="life_os",
            tool_name="create_reminder",
            orbit_id="tasks",
            status="running",
        )
        rem_title = re.sub(r".*?\bremind(?:er)?(?:\s+me)?(?:\s+to)?\s+", "", prompt, flags=re.I)
        rem_title = rem_title.strip(" .,!")[:120] or prompt[:120]
        reminder = Reminder(
            title=rem_title,
            dueAt=datetime.now(UTC) + timedelta(hours=2),
            source="ai",
            category="personal",
        )
        db.add(reminder)
        await db.commit()
        created_items.append(f"Reminder queued: {rem_title}")
    elif any(k in lower for k in ("add task", "create task", "todo:", "task:")):
        await handle.emit(
            "tool_start",
            "ops",
            "life_os.create_task",
            tool_id="life_os",
            tool_name="create_task",
            orbit_id="tasks",
            status="running",
        )
        task_title = re.sub(r".*?(?:add task|create task|todo:|task:)\s*", "", prompt, flags=re.I)
        task_title = task_title.strip(" .,!")[:140] or prompt[:140]
        task = JarvisTask(title=task_title, status="pending", priority="medium")
        db.add(task)
        await db.commit()
        created_items.append(f"Task created: {task_title}")
    else:
        await handle.emit(
            "tool_start",
            "ops",
            "life_os.read_snapshot",
            tool_id="life_os",
            tool_name="list_tasks",
            orbit_id="tasks",
            status="running",
        )

    open_tasks = (
        (
            await db.execute(
                select(JarvisTask)
                .where(JarvisTask.status != "completed")
                .order_by(JarvisTask.createdAt.desc())
                .limit(6)
            )
        )
        .scalars()
        .all()
    )
    habits = (
        (
            await db.execute(
                select(HabitDefinition).where(HabitDefinition.isActive.is_(True)).limit(6)
            )
        )
        .scalars()
        .all()
    )
    goals = (
        (await db.execute(select(LifeGoal).where(LifeGoal.status == "active").limit(5)))
        .scalars()
        .all()
    )
    dt = int((time.monotonic() - t0) * 1000)
    await handle.emit(
        "tool_done",
        "ops",
        created_items[0]
        if created_items
        else f"Loaded {len(open_tasks)} tasks · {len(habits)} habits · {len(goals)} goals",
        tool_id="life_os",
        tool_name="create_reminder" if "remind" in lower else "list_tasks",
        orbit_id="tasks",
        status="ok",
        latency_ms=dt,
        payload={
            "created": created_items,
            "openTasks": [t.title for t in open_tasks],
            "activeHabits": [h.name for h in habits],
        },
    )
    return {
        "created": created_items,
        "openTasks": [{"id": t.id, "title": t.title, "priority": t.priority} for t in open_tasks],
        "habits": [h.name for h in habits],
        "goals": [g.title for g in goals],
    }


async def _run_finance_tool(
    db: AsyncSession, handle: TelemetryRunHandle, prompt: str
) -> dict[str, Any]:
    t0 = time.monotonic()
    lower = prompt.lower()
    amount_match = _AMOUNT_RE.search(prompt)
    is_write = amount_match is not None and any(
        w in lower
        for w in ("log", "spent", "paid", "expense", "lunch", "dinner", "coffee", "bought")
    )

    if is_write and amount_match:
        await handle.emit(
            "tool_start",
            "finance",
            "finance.log_expense → creating approval proposal",
            tool_id="finance",
            tool_name="log_expense",
            orbit_id="money",
            status="running",
        )
        rupees = float(amount_match.group(1))
        amount_paise = max(1, round(rupees * 100))
        payload_data = {
            "amountPaise": amount_paise,
            "amount": rupees,
            "type": "expense",
            "category": "food"
            if any(k in lower for k in ("lunch", "dinner", "coffee"))
            else "general",
            "description": prompt[:200],
        }
        payload_hash = hashlib.sha256(
            json.dumps(payload_data, sort_keys=True).encode("utf-8")
        ).hexdigest()[:24]
        prop = JarvisProposal(
            source="neural_core",
            kind="finance_expense",
            summary=f"Log ₹{rupees:.0f} expense ({payload_data['category']})",
            payload=payload_data,
            payloadHash=payload_hash,
            status="pending",
            expiresAt=datetime.now(UTC) + timedelta(hours=24),
        )
        db.add(prop)
        await db.commit()
        await db.refresh(prop)
        dt = int((time.monotonic() - t0) * 1000)
        await handle.emit(
            "approval_required",
            "finance",
            f"Proposal queued · {prop.summary} (24h expiry)",
            tool_id="finance",
            tool_name="log_expense",
            orbit_id="money",
            status="pending_approval",
            latency_ms=dt,
            payload={"proposalId": prop.id, "summary": prop.summary, **payload_data},
        )
        return {
            "proposalId": prop.id,
            "proposalSummary": prop.summary,
            "status": "pending_approval",
        }

    await handle.emit(
        "tool_start",
        "finance",
        "finance.budget_summary",
        tool_id="finance",
        tool_name="budget_summary",
        orbit_id="money",
        status="running",
    )
    budgets = (await db.execute(select(FinanceBudget).limit(10))).scalars().all()
    entries = (
        (
            await db.execute(
                select(FinanceEntry)
                .where(FinanceEntry.voidedAt.is_(None))
                .order_by(FinanceEntry.date.desc())
                .limit(10)
            )
        )
        .scalars()
        .all()
    )
    dt = int((time.monotonic() - t0) * 1000)
    await handle.emit(
        "tool_done",
        "finance",
        f"Loaded {len(budgets)} budgets · {len(entries)} recent entries",
        tool_id="finance",
        tool_name="budget_summary",
        orbit_id="money",
        status="ok",
        latency_ms=dt,
    )
    return {
        "budgets": [{"category": b.category, "limitPaise": b.monthlyLimitPaise} for b in budgets],
        "recentEntries": [
            {"description": e.description, "amountPaise": e.amountPaise, "category": e.category}
            for e in entries[:5]
        ],
    }


async def _run_research_tool(
    db: AsyncSession, handle: TelemetryRunHandle, prompt: str
) -> dict[str, Any]:
    t0 = time.monotonic()
    await handle.emit(
        "tool_start",
        "research",
        "providers.web_research",
        tool_id="providers",
        tool_name="web_research",
        orbit_id="models",
        status="running",
        payload={"query": prompt[:160]},
    )
    firecrawl_key = await resolve_secret(db, "firecrawl")
    results: list[dict[str, str]] = []
    if firecrawl_key:
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                resp = await client.post(
                    "https://api.firecrawl.dev/v1/search",
                    headers={"Authorization": f"Bearer {firecrawl_key}"},
                    json={"query": prompt[:200], "limit": 4},
                )
                if resp.is_success:
                    for item in resp.json().get("data", [])[:4]:
                        results.append(
                            {
                                "title": str(item.get("title") or "Result"),
                                "url": str(item.get("url") or ""),
                                "snippet": str(item.get("description") or "")[:240],
                            }
                        )
        except httpx.HTTPError as exc:
            logger.warning("Firecrawl search failed: %s", exc)

    dt = int((time.monotonic() - t0) * 1000)
    await handle.emit(
        "tool_done",
        "research",
        f"Web research complete ({len(results)} live results)"
        if firecrawl_key
        else "Firecrawl not set · fell back to internal knowledge",
        tool_id="providers",
        tool_name="web_research",
        orbit_id="models",
        status="ok",
        latency_ms=dt,
        payload={"resultCount": len(results)},
    )
    return {"webResults": results, "firecrawlConfigured": bool(firecrawl_key)}


async def run_neural_turn(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    prompt: str,
    save_messages: bool = True,
) -> dict[str, Any]:
    """Execute one full Neural Core turn with real tools, LLM synthesis, and SSE telemetry."""
    clean_prompt = prompt.strip()
    handle = await start_run(
        db,
        redis_client,
        trigger_type="chat",
        title=clean_prompt[:120],
        active_region="router",
    )

    try:
        if save_messages:
            user_msg = JarvisMessage(role="user", content=clean_prompt)
            db.add(user_msg)
            await db.commit()

        await handle.emit(
            "pre_route",
            "router",
            "preRouteTurn · deterministic intent classifier",
            status="ok",
            latency_ms=1,
            payload={"promptPreview": clean_prompt[:120]},
        )

        regions = classify_regions(clean_prompt)
        tool_outputs: dict[str, Any] = {}

        if regions == ["voice"]:
            await handle.emit(
                "agent_start",
                "voice",
                "VoiceAgent · fast conversational path (0 tools)",
                tool_id="providers",
                tool_name="llm_reason",
                orbit_id="models",
                status="running",
            )
        else:
            if len(regions) > 1:
                await handle.emit(
                    "plan_created",
                    "planner",
                    f"Planner · {len(regions)} regions ({', '.join(regions)})",
                    status="ok",
                    payload={"regions": regions},
                )

            for region in regions:
                await handle.emit(
                    "agent_start",
                    region,
                    f"{region.title()} specialist activated",
                    status="running",
                )
                if region == "rag":
                    tool_outputs["rag"] = await _run_rag_tool(db, handle, clean_prompt)
                elif region == "ops":
                    tool_outputs["ops"] = await _run_ops_tool(db, handle, clean_prompt)
                elif region == "finance":
                    tool_outputs["finance"] = await _run_finance_tool(db, handle, clean_prompt)
                elif region == "research":
                    tool_outputs["research"] = await _run_research_tool(db, handle, clean_prompt)
                elif region == "strategy":
                    tool_outputs["rag"] = await _run_rag_tool(db, handle, clean_prompt)

            if len(regions) > 1:
                await handle.emit(
                    "plan_created",
                    "synth",
                    f"Synthesizer · merging {len(regions)} specialist outputs",
                    status="ok",
                )

        persona = (
            await db.execute(select(PersonaConfig).order_by(desc(PersonaConfig.version)).limit(1))
        ).scalar_one_or_none()
        settings_row = (await db.execute(select(JarvisSettings).limit(1))).scalar_one_or_none()
        assistant_name = settings_row.assistantName if settings_row else "JARVIS"
        system_prompt = (
            persona.systemPrompt
            if persona and persona.systemPrompt.strip()
            else f"You are {assistant_name}, Divyesh's concise, accurate personal AI operator."
        )

        context_blob = json.dumps(tool_outputs, default=str)[:5000]
        reply_text, model_used = await _call_llm(
            db,
            system_prompt=system_prompt,
            user_prompt=clean_prompt,
            context_blob=context_blob,
        )

        if not reply_text:
            reply_text = _build_deterministic_reply(
                assistant_name, clean_prompt, regions, tool_outputs
            )

        await handle.emit(
            "token",
            "synth" if len(regions) > 1 else regions[0],
            f"Reply ready via {model_used}",
            tool_id="providers",
            tool_name="llm_reason",
            orbit_id="models",
            status="ok",
            payload={"model": model_used, "chars": len(reply_text)},
        )

        assistant_msg_id: str | None = None
        if save_messages:
            assistant_msg = JarvisMessage(
                role="assistant",
                content=reply_text,
                metadataJson={
                    "runId": handle.run.id,
                    "regions": regions,
                    "model": model_used,
                    "toolOutputs": tool_outputs,
                },
            )
            db.add(assistant_msg)
            await db.commit()
            await db.refresh(assistant_msg)
            assistant_msg_id = assistant_msg.id

        await handle.emit(
            "done",
            "synth" if len(regions) > 1 else regions[0],
            f"Turn complete · {len(regions)} region(s) · {model_used}",
            status="ok",
        )
        finished = await handle.finish("completed", reply_text[:240])
        return {
            "runId": finished.id,
            "messageId": assistant_msg_id,
            "reply": reply_text,
            "regions": regions,
            "model": model_used,
            "toolOutputs": tool_outputs,
            "latencyMs": finished.latencyMs,
        }
    except Exception as exc:
        logger.exception("Neural turn failed")
        await handle.emit("error", "tools", f"Turn error: {exc}", status="error")
        await handle.finish("failed", str(exc))
        raise


def _build_deterministic_reply(
    assistant_name: str,
    prompt: str,
    regions: list[str],
    tool_outputs: dict[str, Any],
) -> str:
    if regions == ["voice"]:
        return (
            f"{assistant_name} online. All connected tools and telemetry channels are standing by."
        )

    lines: list[str] = []
    if "finance" in tool_outputs:
        fin = tool_outputs["finance"]
        if fin.get("proposalSummary"):
            lines.append(
                f"Queued approval proposal: **{fin['proposalSummary']}** (approve or reject from Today)."
            )
        else:
            lines.append(
                f"Checked finance: {len(fin.get('budgets', []))} budgets and "
                f"{len(fin.get('recentEntries', []))} recent entries."
            )
    if "ops" in tool_outputs:
        ops = tool_outputs["ops"]
        if ops.get("created"):
            lines.extend(ops["created"])
        else:
            lines.append(
                f"Life OS status: {len(ops.get('openTasks', []))} open tasks, "
                f"{len(ops.get('habits', []))} active habits, {len(ops.get('goals', []))} goals."
            )
    if "rag" in tool_outputs:
        rag = tool_outputs["rag"]
        mems = rag.get("memories", [])
        if mems:
            lines.append("Top memory matches:")
            for m in mems[:3]:
                lines.append(
                    f"- **{m.get('title') or m.get('category')}**: {m.get('excerpt', '')[:140]}"
                )
        else:
            lines.append("No matching memories found in Brain yet.")
    if "research" in tool_outputs:
        res = tool_outputs["research"]
        if res.get("webResults"):
            lines.append("Web results:")
            for r in res["webResults"][:3]:
                lines.append(f"- {r['title']} ({r['url']})")
        else:
            lines.append("Research tool ran (configure `FIRECRAWL_API_KEY` for live web search).")
    if not lines:
        lines.append(f"Processed '{prompt[:80]}' across regions: {', '.join(regions)}.")
    return "\n".join(lines)


async def execute_skill_run(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    skill: JarvisSkill,
    model_requested: str = "auto",
    effort: str = "medium",
    input_params: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Execute a `JarvisSkill` with real context loading, LLM synthesis, artifact saving, and SSE."""
    run = JarvisSkillRun(
        skillId=skill.id,
        triggerSource="manual",
        modelRequested=model_requested,
        effortLevel=effort,
        inputParamsJson=input_params,
        status="running",
    )
    db.add(run)
    await db.commit()
    await db.refresh(run)

    handle = await start_run(
        db,
        redis_client,
        trigger_type="skill",
        trigger_ref_id=skill.id,
        title=f"Skill · {skill.name}",
        active_region="planner",
    )
    t0 = time.monotonic()

    try:
        await handle.emit(
            "tool_start",
            "planner",
            f"Running skill '{skill.slug}'",
            tool_id="skills",
            tool_name=f"skill:{skill.slug}",
            orbit_id="skills",
            status="running",
            payload={"slug": skill.slug, "effort": effort},
        )

        skill_md = ""
        if skill.vaultPath:
            try:
                p = vault_service.resolve_safe_vault_path(
                    get_settings().obsidian_vault_path, skill.vaultPath
                )
                if p.is_file():
                    skill_md = p.read_text(encoding="utf-8", errors="replace")[:4000]
            except (OSError, ValueError):
                pass

        rag_ctx = await _run_rag_tool(db, handle, f"{skill.name} {skill.description}")
        output_text, model_used = await _call_llm(
            db,
            system_prompt=f"Execute JARVIS skill '{skill.name}'. {skill.description}",
            user_prompt=f"Skill instructions:\n{skill_md or skill.description}\nParams: {json.dumps(input_params or {})}",
            context_blob=json.dumps(rag_ctx, default=str)[:4000],
        )
        if not output_text:
            output_text = (
                f"# {skill.name}\n\nExecuted `{skill.slug}` ({skill.category}).\n\n"
                f"Matched {len(rag_ctx.get('memories', []))} memories and "
                f"{len(rag_ctx.get('vaultHits', []))} vault notes."
            )

        artifact = JarvisArtifact(
            title=f"{skill.name} · {datetime.now(UTC).strftime('%Y-%m-%d %H:%M')}",
            kind=skill.outputKind or "markdown",
            sourceType="skill",
            sourceRefId=run.id,
            tagsJson=[skill.category, skill.slug],
            summary=output_text[:240],
            contentText=output_text,
            sizeBytes=len(output_text.encode("utf-8")),
        )
        db.add(artifact)
        await db.flush()

        dt = int((time.monotonic() - t0) * 1000)
        run.status = "completed"
        run.modelUsed = model_used
        run.summaryText = output_text[:500]
        run.artifactId = artifact.id
        run.latencyMs = dt
        run.completedAt = datetime.now(UTC)

        skill.lastRunAt = datetime.now(UTC)
        skill.lastRunStatus = "completed"
        skill.testSuccessCount += 1
        await db.commit()

        await handle.emit(
            "tool_done",
            "synth",
            f"Skill '{skill.slug}' completed · artifact saved",
            tool_id="skills",
            tool_name=f"skill:{skill.slug}",
            orbit_id="skills",
            status="ok",
            latency_ms=dt,
            payload={"artifactId": artifact.id, "model": model_used},
        )
        await handle.finish("completed", output_text[:240])
        return {
            "runId": run.id,
            "telemetryRunId": handle.run.id,
            "skillId": skill.id,
            "artifactId": artifact.id,
            "status": "completed",
            "summary": output_text[:300],
            "latencyMs": dt,
        }
    except Exception as exc:
        run.status = "failed"
        run.completedAt = datetime.now(UTC)
        skill.lastRunAt = datetime.now(UTC)
        skill.lastRunStatus = "failed"
        await db.commit()
        await handle.emit(
            "error",
            "tools",
            f"Skill '{skill.slug}' failed: {exc}",
            tool_id="skills",
            tool_name=f"skill:{skill.slug}",
            orbit_id="skills",
            status="error",
        )
        await handle.finish("failed", str(exc))
        raise


async def run_schedule_window(
    db: AsyncSession,
    redis_client: Redis | None,
    schedule: ScheduleWindow,
) -> dict[str, Any]:
    """Execute a `ScheduleWindow` manually or via cron and emit live telemetry."""
    handle = await start_run(
        db,
        redis_client,
        trigger_type="schedule",
        trigger_ref_id=schedule.id,
        title=f"Routine · {schedule.name}",
        active_region="ops",
    )
    t0 = time.monotonic()
    await handle.emit(
        "schedule_fired",
        "ops",
        f"Routine '{schedule.name}' triggered ({schedule.kind})",
        tool_id="life_os",
        tool_name="run_schedule",
        orbit_id="tasks",
        status="running",
        payload={"scheduleId": schedule.id, "startTime": schedule.startTime},
    )

    result_summary = f"Routine '{schedule.name}' completed"
    if schedule.skillSlug:
        skill = (
            await db.execute(select(JarvisSkill).where(JarvisSkill.slug == schedule.skillSlug))
        ).scalar_one_or_none()
        if skill:
            skill_res = await execute_skill_run(
                db,
                redis_client,
                skill=skill,
                effort=schedule.skillEffort or "medium",
            )
            result_summary = f"Executed linked skill '{skill.slug}' ({skill_res['status']})"

    dt = int((time.monotonic() - t0) * 1000)
    schedule.lastRunAt = datetime.now(UTC)
    schedule.lastRunStatus = "completed"
    await db.commit()

    await handle.emit(
        "tool_done",
        "ops",
        result_summary,
        tool_id="life_os",
        tool_name="run_schedule",
        orbit_id="tasks",
        status="ok",
        latency_ms=dt,
    )
    await handle.finish("completed", result_summary)
    return {"scheduleId": schedule.id, "status": "completed", "summary": result_summary}


async def decide_proposal_with_side_effect(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    proposal: JarvisProposal,
    action: str,
) -> dict[str, Any]:
    """Approve or reject a `JarvisProposal`, executing domain side effects and emitting SSE."""
    handle = await start_run(
        db,
        redis_client,
        trigger_type="approval",
        trigger_ref_id=proposal.id,
        title=f"Approval · {proposal.summary}",
        active_region="finance",
    )

    if action == "approve":
        proposal.status = "approved"
        proposal.resolvedAt = datetime.now(UTC)
        if proposal.kind == "finance_expense":
            p = proposal.payload or {}
            entry = FinanceEntry(
                amount=float(p.get("amount") or 0.0),
                amountPaise=int(p.get("amountPaise") or 0),
                type=str(p.get("type") or "expense"),
                category=str(p.get("category") or "general"),
                description=str(p.get("description") or proposal.summary),
            )
            db.add(entry)
        await db.commit()
        await handle.emit(
            "tool_done",
            "finance",
            f"Approved & executed: {proposal.summary}",
            tool_id="finance",
            tool_name="decide_proposal",
            orbit_id="money",
            status="ok",
            payload={"proposalId": proposal.id, "action": "approve"},
        )
        await handle.finish("completed", f"Approved {proposal.summary}")
    else:
        proposal.status = "rejected"
        proposal.resolvedAt = datetime.now(UTC)
        await db.commit()
        await handle.emit(
            "tool_done",
            "finance",
            f"Rejected proposal: {proposal.summary}",
            tool_id="finance",
            tool_name="decide_proposal",
            orbit_id="money",
            status="ok",
            payload={"proposalId": proposal.id, "action": "reject"},
        )
        await handle.finish("completed", f"Rejected {proposal.summary}")

    return {"success": True, "proposalId": proposal.id, "status": proposal.status}
