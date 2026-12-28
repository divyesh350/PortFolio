"""
File: skill_architect.py
Description: Self-creating Skill Architect engine. Evaluates completed multi-step
             workflows and proposes reusable parameterized `JarvisSkill` definitions
             ("Should I create a skill for you?"), persisting `90-Skills/<slug>/SKILL.md`
             and DB rows upon approval.

Dependencies:
    - sqlalchemy
    - app.services.llm_router

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import hashlib
import json
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.utils import resolve_account_scope, stamp_scope
from app.db.models.jarvis import JarvisProposal
from app.db.models.skills_artifacts import JarvisSkill
from app.obsidian import vault_service
from app.services.llm_router import call_llm
from app.services.skill_queries import list_owned_skills, load_owned_skill_by_slug


def _slugify(raw: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "-", raw.lower()).strip("-")
    return cleaned[:48] or "custom-skill"


async def maybe_suggest_skill_from_turn(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    prompt: str,
    agents_used: list[str],
    tool_outputs: dict[str, Any],
) -> dict[str, Any] | None:
    """Detect if a completed turn represents a repeatable workflow worth saving as a skill."""
    if len(prompt.strip()) < 18:
        return None

    # Trigger when >= 2 tools/agents ran OR research/lead-gen/website analysis/browser ran
    substantial_tools = [
        k
        for k, v in tool_outputs.items()
        if isinstance(v, dict)
        and (
            v.get("webResults")
            or v.get("leadsWithoutWebsite")
            or v.get("pages")
            or v.get("noteSaved")
            or v.get("browserLaunch")
            or v.get("proposals")
        )
    ]
    if len(agents_used) < 2 and not substantial_tools:
        return None

    scope = resolve_account_scope()
    existing_skills = await list_owned_skills(db, scope)
    existing_slugs = {s.slug for s in existing_skills}

    # Ask LLM to synthesize a clean reusable skill draft if configured, else deterministic
    sys_prompt = (
        "You are JARVIS Skill Architect. Decide if the user's completed workflow is a repeatable "
        "automation worth saving as a reusable Skill. Return STRICT JSON only:\n"
        '{"shouldSuggest": true/false, "slug": "kebab-case", "name": "Short Title", '
        '"category": "research|ops|obsidian|browser|gmail|strategy", '
        '"description": "1-sentence description", '
        '"instructions": "Step-by-step reusable prompt/instructions with {{placeholders}}", '
        '"inputParams": ["param1"]}'
    )
    user_msg = (
        f"User prompt: {prompt[:500]}\n"
        f"Agents used: {agents_used}\n"
        f"Existing skill slugs: {sorted(existing_slugs)[:30]}\n"
        f"Tool summary keys: {list(tool_outputs.keys())}"
    )

    draft: dict[str, Any] | None = None
    llm_res = await call_llm(
        db,
        redis_client,
        system_prompt=sys_prompt,
        user_prompt=user_msg,
        agent_id="skills",
        max_tokens=450,
    )
    raw_text = str(llm_res.get("text") or "").strip()
    llm_declined = False
    if raw_text:
        m = re.search(r"\{.*\}", raw_text, re.DOTALL)
        if m:
            try:
                parsed = json.loads(m.group(0))
                if isinstance(parsed, dict):
                    if parsed.get("shouldSuggest"):
                        draft = parsed
                    elif "shouldSuggest" in parsed:
                        llm_declined = True
            except json.JSONDecodeError:
                draft = None

    if llm_declined:
        return None

    if draft is None and substantial_tools:
        # Deterministic fallback only when LLM returned unusable/empty output.
        base_name = prompt.strip()[:48].rstrip(".?!")
        cat = (
            "research"
            if "research" in agents_used
            else ("browser" if "browser" in agents_used else "ops")
        )
        draft = {
            "shouldSuggest": True,
            "slug": _slugify(base_name),
            "name": f"Workflow: {base_name}",
            "category": cat,
            "description": f"Reusable automation derived from: {prompt[:140]}",
            "instructions": (
                f"Repeat the workflow for: {prompt}\n\n"
                "1. Gather required context or web data.\n"
                "2. Execute specialist tools cleanly.\n"
                "3. Save outputs to Obsidian and link any active project."
            ),
            "inputParams": ["target"],
        }

    if not draft:
        return None

    slug = _slugify(str(draft.get("slug") or draft.get("name") or "custom-skill"))
    if slug in existing_slugs:
        return None
    from sqlalchemy import select

    pending_props = (
        (
            await db.execute(
                select(JarvisProposal.payload).where(
                    JarvisProposal.tenantId == scope.tenant_id,
                    JarvisProposal.ownerId == scope.owner_id,
                    JarvisProposal.kind == "skill_create",
                    JarvisProposal.status == "pending",
                )
            )
        )
        .scalars()
        .all()
    )
    if any(isinstance(p, dict) and p.get("slug") == slug for p in pending_props):
        return None

    payload = {
        "slug": slug,
        "name": str(draft.get("name") or slug)[:120],
        "category": str(draft.get("category") or "ops"),
        "description": str(draft.get("description") or prompt[:180])[:400],
        "instructions": str(draft.get("instructions") or prompt)[:3000],
        "inputParams": list(draft.get("inputParams") or []),
        "preferredAgent": agents_used[0] if agents_used else "auto",
        "discoveredFrom": prompt[:180],
    }
    payload_hash = hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8")).hexdigest()[
        :24
    ]

    prop = JarvisProposal(
        ownerId=scope.owner_id,
        tenantId=scope.tenant_id,
        source="skill_architect",
        kind="skill_create",
        summary=f"Create reusable skill: {payload['name']} ({slug})",
        payload=payload,
        payloadHash=payload_hash,
        status="pending",
        expiresAt=datetime.now(UTC) + timedelta(hours=48),
    )
    from app.services.action_ledger import stamp_proposal_operation_key

    stamp_proposal_operation_key(prop)
    from app.services.approval_drafts import prepare_connected_proposal

    prepare_connected_proposal(prop)
    db.add(prop)
    await db.commit()
    await db.refresh(prop)

    return {
        "proposalId": prop.id,
        "slug": slug,
        "name": payload["name"],
        "category": payload["category"],
        "description": payload["description"],
        "question": f"Should I create a reusable skill **{payload['name']}** (`{slug}`) so you can run this again anytime?",
    }


async def materialize_skill_from_proposal(
    db: AsyncSession, proposal: JarvisProposal
) -> dict[str, Any]:
    """Write `90-Skills/<slug>/SKILL.md` and create `JarvisSkill` row on approval."""
    p = proposal.payload or {}
    slug = _slugify(str(p.get("slug") or "custom-skill"))
    name = str(p.get("name") or slug)[:180]
    category = str(p.get("category") or "ops")
    description = str(p.get("description") or proposal.summary)
    instructions = str(p.get("instructions") or description)
    preferred_agent = str(p.get("preferredAgent") or "auto")

    from app.core.utils import AccountScope

    fallback_scope = resolve_account_scope()
    scope = AccountScope(
        tenant_id=proposal.tenantId or fallback_scope.tenant_id,
        owner_id=proposal.ownerId or fallback_scope.owner_id,
    )
    existing = await load_owned_skill_by_slug(db, slug, scope)
    if existing is not None:
        slug = f"{slug}-{datetime.now(UTC).strftime('%H%M')}"

    vault_root = get_settings().obsidian_vault_path
    if scope.tenant_id == "default" and scope.owner_id == "default":
        rel_path = f"90-Skills/{slug}/SKILL.md"
    else:
        safe_tid = _slugify(scope.tenant_id)
        safe_oid = _slugify(scope.owner_id)
        rel_path = f"90-Skills/{safe_tid}/{safe_oid}/{slug}/SKILL.md"
    abs_path = vault_service.resolve_safe_vault_path(vault_root, rel_path)
    abs_path.parent.mkdir(parents=True, exist_ok=True)
    md_content = (
        "---\n"
        f"slug: {slug}\n"
        f"name: {json.dumps(name)}\n"
        f"category: {category}\n"
        f"agent: {preferred_agent}\n"
        f"inputParams: {json.dumps(p.get('inputParams') or [])}\n"
        "---\n\n"
        f"# {name}\n\n{description}\n\n## Instructions\n\n{instructions}\n"
    )
    abs_path.write_text(md_content, encoding="utf-8")

    skill = stamp_scope(
        JarvisSkill(
            slug=slug,
            name=name,
            description=description,
            category=category,
            vaultPath=Path(rel_path).as_posix(),
            defaultModel="auto",
            defaultEffort="medium",
            outputKind="markdown",
            requiresApproval=bool(p.get("requiresApproval", True)),
            isPinnedToDeck=True,
            lifecycleStage="testing",
            discoveredFrom=str(p.get("discoveredFrom") or "chat_synthesis")[:200],
        ),
        scope,
    )
    db.add(skill)
    await db.flush()
    from app.services.skill_learning import ensure_active_version

    await ensure_active_version(db, skill, instructions=instructions)
    return {"ok": True, "skillId": skill.id, "slug": skill.slug, "vaultPath": rel_path}
