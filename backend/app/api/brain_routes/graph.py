"""Brain graph."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.config import get_settings
from app.core.utils import AccountScope, owned, resolve_account_scope
from app.db.models.cms import ResumeDocument
from app.db.models.jarvis import (
    JarvisChatSession,
    JarvisMessage,
    KnowledgeEmbedding,
    PersonaConfig,
)
from app.db.models.life_os import LifeArea, LifeGoal, WorkspaceProject
from app.db.models.obsidian import ObsidianNoteIndex
from app.db.models.skills_artifacts import JarvisArtifact
from app.obsidian.vault_service import resolve_safe_vault_path
from app.rag.memory_compactor import cosine_similarity

router = APIRouter()


SEMANTIC_EDGE_THRESHOLD = 0.74


def _add_edge(
    edges: list[dict[str, Any]],
    seen_edges: set[str],
    *,
    source: str,
    target: str,
    edge_type: str,
    label: str,
    weight: float = 1.0,
    directed: bool = True,
) -> None:
    if source == target:
        return
    key = (
        f"{edge_type}:{source}->{target}"
        if directed
        else f"{edge_type}:{min(source, target)}<->{max(source, target)}"
    )
    if key in seen_edges:
        return
    seen_edges.add(key)
    edges.append(
        {
            "id": key,
            "source": source,
            "target": target,
            "edgeType": edge_type,
            "label": label,
            "weight": round(weight, 3),
            "directed": directed,
        }
    )


def _resolve_wikilink_target(
    link_raw: str,
    note_by_rel: dict[str, ObsidianNoteIndex],
    note_by_stem: dict[str, ObsidianNoteIndex],
) -> ObsidianNoteIndex | None:
    clean = link_raw.strip().lstrip("/")
    if not clean:
        return None
    if clean in note_by_rel:
        return note_by_rel[clean]
    if f"{clean}.md" in note_by_rel:
        return note_by_rel[f"{clean}.md"]
    stem = Path(clean).stem.lower()
    return note_by_stem.get(stem)


async def _build_graph_payload(
    db: AsyncSession,
    *,
    include_history: bool = False,
    include_hubs: bool = True,
    public_only: bool = False,
    scope: AccountScope | None = None,
) -> dict[str, Any]:
    active_scope = scope or AccountScope()
    mem_query = select(KnowledgeEmbedding).order_by(desc(KnowledgeEmbedding.createdAt)).limit(300)
    if not include_history:
        mem_query = mem_query.where(KnowledgeEmbedding.isActive.is_(True))
    if public_only:
        mem_query = mem_query.where(KnowledgeEmbedding.isPublic.is_(True))
    else:
        mem_query = mem_query.where(
            KnowledgeEmbedding.tenantId == active_scope.tenant_id,
            KnowledgeEmbedding.ownerId == active_scope.owner_id,
        )
    memories = (await db.execute(mem_query)).scalars().all()

    notes_query = select(ObsidianNoteIndex).order_by(ObsidianNoteIndex.title.asc()).limit(250)
    if public_only:
        notes_query = notes_query.where(ObsidianNoteIndex.isPublic.is_(True))
    else:
        notes_query = notes_query.where(*owned(ObsidianNoteIndex, active_scope))
    notes = (await db.execute(notes_query)).scalars().all()

    resumes_stmt = select(ResumeDocument).order_by(desc(ResumeDocument.version)).limit(3)
    if not public_only:
        resumes_stmt = resumes_stmt.where(
            ResumeDocument.tenantId == active_scope.tenant_id,
            ResumeDocument.ownerId == active_scope.owner_id,
        )
    resumes = (await db.execute(resumes_stmt)).scalars().all()
    art_query = select(JarvisArtifact).where(JarvisArtifact.isArchived.is_(False))
    if not public_only:
        art_query = art_query.where(
            JarvisArtifact.tenantId == active_scope.tenant_id,
            JarvisArtifact.ownerId == active_scope.owner_id,
        )
    artifacts = (
        (await db.execute(art_query.order_by(desc(JarvisArtifact.createdAt)).limit(30)))
        .scalars()
        .all()
    )
    personas_stmt = select(PersonaConfig).where(PersonaConfig.isActive.is_(True)).limit(2)
    areas_stmt = select(LifeArea).where(LifeArea.isArchived.is_(False)).limit(20)
    goals_stmt = select(LifeGoal).where(LifeGoal.status == "active").limit(30)
    projects_stmt = select(WorkspaceProject).where(WorkspaceProject.status == "active").limit(30)
    if not public_only:
        personas_stmt = personas_stmt.where(*owned(PersonaConfig, active_scope))
        areas_stmt = areas_stmt.where(*owned(LifeArea, active_scope))
        goals_stmt = goals_stmt.where(*owned(LifeGoal, active_scope))
        projects_stmt = projects_stmt.where(*owned(WorkspaceProject, active_scope))
    personas = (await db.execute(personas_stmt)).scalars().all()
    areas = (await db.execute(areas_stmt)).scalars().all()
    goals = (await db.execute(goals_stmt)).scalars().all()
    projects = (await db.execute(projects_stmt)).scalars().all()

    nodes: dict[str, dict[str, Any]] = {}
    edges: list[dict[str, Any]] = []
    seen_edges: set[str] = set()

    note_by_rel = {n.relativePath: n for n in notes}
    note_by_stem = {Path(n.relativePath).stem.lower(): n for n in notes}
    latest_resume = resumes[0] if resumes else None

    # 1. Source anchors
    for r in resumes:
        nid = f"resume:{r.id}"
        nodes[nid] = {
            "id": nid,
            "nodeType": "source",
            "subType": "resume",
            "label": f"Resume v{r.version}",
            "sublabel": r.fileName,
            "category": "resume",
            "kind": "source",
            "isPublic": False,
            "isActive": r.isActive,
            "sourceType": "resume",
            "sourceRef": r.fileName,
            "createdAt": r.createdAt.isoformat(),
        }

    for p in personas:
        nid = f"persona:{p.id}"
        nodes[nid] = {
            "id": nid,
            "nodeType": "source",
            "subType": "persona",
            "label": f"Persona v{p.version}",
            "sublabel": p.changeSummary[:60],
            "category": "persona",
            "kind": "rule",
            "isPublic": False,
            "isActive": p.isActive,
            "sourceType": "persona",
            "sourceRef": f"v{p.version}",
            "createdAt": p.createdAt.isoformat(),
        }

    for a in artifacts:
        nid = f"artifact:{a.id}"
        nodes[nid] = {
            "id": nid,
            "nodeType": "source",
            "subType": "artifact",
            "label": a.title[:48],
            "sublabel": f"{a.kind} · {a.sourceType}",
            "category": "artifact",
            "kind": a.kind,
            "isPublic": False,
            "isActive": True,
            "sourceType": a.sourceType,
            "sourceRef": a.obsidianPath or a.sourceRefId,
            "createdAt": a.createdAt.isoformat(),
        }

    # 2. Life OS hierarchy
    if not public_only:
        for area in areas:
            nodes[f"area:{area.id}"] = {
                "id": f"area:{area.id}",
                "nodeType": "life",
                "subType": "area",
                "label": area.name,
                "sublabel": "Life Area",
                "category": "life_os",
                "kind": "area",
                "isPublic": False,
                "isActive": True,
                "createdAt": area.createdAt.isoformat(),
            }
        for goal in goals:
            gid = f"goal:{goal.id}"
            nodes[gid] = {
                "id": gid,
                "nodeType": "life",
                "subType": "goal",
                "label": goal.title[:48],
                "sublabel": f"Goal · {goal.horizon}",
                "category": "goals",
                "kind": "goal",
                "isPublic": False,
                "isActive": True,
                "createdAt": goal.createdAt.isoformat(),
            }
            if goal.areaId and f"area:{goal.areaId}" in nodes:
                _add_edge(
                    edges,
                    seen_edges,
                    source=f"area:{goal.areaId}",
                    target=gid,
                    edge_type="life_hierarchy",
                    label="area → goal",
                )
        for proj in projects:
            pid = f"project:{proj.id}"
            nodes[pid] = {
                "id": pid,
                "nodeType": "life",
                "subType": "project",
                "label": proj.title[:48],
                "sublabel": f"Project · {proj.priority}",
                "category": "projects",
                "kind": "project",
                "isPublic": False,
                "isActive": True,
                "createdAt": proj.createdAt.isoformat(),
            }
            if proj.goalId and f"goal:{proj.goalId}" in nodes:
                _add_edge(
                    edges,
                    seen_edges,
                    source=f"goal:{proj.goalId}",
                    target=pid,
                    edge_type="life_hierarchy",
                    label="goal → project",
                )

    # 3. Obsidian Notes + Wikilinks + Tag Hubs
    for note in notes:
        nid = f"note:{note.relativePath}"
        nodes[nid] = {
            "id": nid,
            "nodeType": "note",
            "subType": "obsidian",
            "label": note.title[:52],
            "sublabel": note.relativePath,
            "category": "obsidian",
            "kind": "note",
            "isPublic": bool(note.isPublic),
            "isActive": True,
            "sourceType": "obsidian",
            "sourceRef": note.relativePath,
            "tags": note.tags,
            "wikilinks": note.wikilinks,
            "chunkCount": note.chunkCount,
            "createdAt": note.lastIndexedAt.isoformat(),
        }

    for note in notes:
        src_id = f"note:{note.relativePath}"
        for link in note.wikilinks or []:
            target_note = _resolve_wikilink_target(link, note_by_rel, note_by_stem)
            if target_note:
                _add_edge(
                    edges,
                    seen_edges,
                    source=src_id,
                    target=f"note:{target_note.relativePath}",
                    edge_type="wikilink",
                    label=f"[[{link}]]",
                )
            else:
                ghost_id = f"ghost:{link.strip().lower()}"
                if ghost_id not in nodes:
                    nodes[ghost_id] = {
                        "id": ghost_id,
                        "nodeType": "ghost",
                        "subType": "unresolved_link",
                        "label": link.strip(),
                        "sublabel": "Unindexed [[wikilink]]",
                        "category": "obsidian",
                        "kind": "ghost",
                        "isPublic": False,
                        "isActive": False,
                    }
                _add_edge(
                    edges,
                    seen_edges,
                    source=src_id,
                    target=ghost_id,
                    edge_type="wikilink",
                    label=f"[[{link}]] (unresolved)",
                )
        if include_hubs:
            for tag in (note.tags or [])[:6]:
                clean_tag = tag.strip().lower()
                if not clean_tag:
                    continue
                tid = f"tag:{clean_tag}"
                if tid not in nodes:
                    nodes[tid] = {
                        "id": tid,
                        "nodeType": "hub",
                        "subType": "tag",
                        "label": f"#{clean_tag}",
                        "sublabel": "Tag hub",
                        "category": "tag",
                        "kind": "tag",
                        "isPublic": False,
                        "isActive": True,
                    }
                _add_edge(
                    edges,
                    seen_edges,
                    source=src_id,
                    target=tid,
                    edge_type="tagged_with",
                    label=f"#{clean_tag}",
                    directed=False,
                )

    # 4. Memories + Provenance + Entity + Supersedes + Semantic Similarity
    entity_groups: dict[str, list[str]] = {}
    embedded_memories: list[KnowledgeEmbedding] = []

    for mem in memories:
        mid = f"mem:{mem.id}"
        label = (mem.autoTitle or mem.title or mem.content.splitlines()[0] or "Memory").strip()[:54]
        nodes[mid] = {
            "id": mid,
            "rawId": mem.id,
            "nodeType": "memory",
            "subType": mem.kind,
            "label": label,
            "sublabel": f"{mem.kind} · {mem.category} · {mem.sourceType}",
            "content": mem.content[:500],
            "category": mem.category,
            "kind": mem.kind,
            "entityKey": mem.entityKey,
            "sourceType": mem.sourceType,
            "sourceRef": mem.sourceRef,
            "isPublic": bool(mem.isPublic),
            "isActive": bool(mem.isActive),
            "supersededById": mem.supersededById,
            "hasEmbedding": mem.embedding is not None,
            "createdAt": mem.createdAt.isoformat(),
        }

        if mem.sourceType == "obsidian" and mem.sourceRef and f"note:{mem.sourceRef}" in nodes:
            _add_edge(
                edges,
                seen_edges,
                source=mid,
                target=f"note:{mem.sourceRef}",
                edge_type="sourced_from",
                label="chunk of note",
            )
        elif mem.sourceType == "resume" and latest_resume is not None:
            _add_edge(
                edges,
                seen_edges,
                source=mid,
                target=f"resume:{latest_resume.id}",
                edge_type="sourced_from",
                label="parsed from resume",
            )
        elif mem.sourceRef and f"artifact:{mem.sourceRef}" in nodes:
            _add_edge(
                edges,
                seen_edges,
                source=mid,
                target=f"artifact:{mem.sourceRef}",
                edge_type="sourced_from",
                label="from artifact",
            )

        if mem.entityKey:
            entity_groups.setdefault(mem.entityKey, []).append(mid)

        if mem.isActive and mem.embedding is not None:
            embedded_memories.append(mem)

    # Supersedes chain (history mode)
    for mem in memories:
        if mem.supersededById and f"mem:{mem.supersededById}" in nodes:
            _add_edge(
                edges,
                seen_edges,
                source=f"mem:{mem.supersededById}",
                target=f"mem:{mem.id}",
                edge_type="supersedes",
                label="supersedes",
            )

    # Shared entity edges / hubs
    for entity_key, member_ids in entity_groups.items():
        if len(member_ids) < 2 and not include_hubs:
            continue
        if include_hubs and len(member_ids) >= 2:
            eid = f"entity:{entity_key}"
            if eid not in nodes:
                nodes[eid] = {
                    "id": eid,
                    "nodeType": "hub",
                    "subType": "entity",
                    "label": entity_key,
                    "sublabel": f"Entity · {len(member_ids)} refs",
                    "category": "entity",
                    "kind": "entity",
                    "isPublic": False,
                    "isActive": True,
                }
            for mid in member_ids:
                _add_edge(
                    edges,
                    seen_edges,
                    source=mid,
                    target=eid,
                    edge_type="shared_entity",
                    label=f"entity: {entity_key}",
                    directed=False,
                )
        elif len(member_ids) >= 2:
            for idx in range(len(member_ids) - 1):
                _add_edge(
                    edges,
                    seen_edges,
                    source=member_ids[idx],
                    target=member_ids[idx + 1],
                    edge_type="shared_entity",
                    label=f"entity: {entity_key}",
                    directed=False,
                )

    # Semantic similarity edges across active embedded memories (top 3 >= 0.74 per node)
    sample = embedded_memories[:200]
    for i, a in enumerate(sample):
        if not a.embedding:
            continue
        neighbors: list[tuple[float, str]] = []
        for j, b in enumerate(sample):
            if i == j or not b.embedding:
                continue
            sim = cosine_similarity(list(a.embedding), list(b.embedding))
            if sim >= SEMANTIC_EDGE_THRESHOLD:
                neighbors.append((sim, b.id))
        neighbors.sort(reverse=True)
        for sim, target_raw_id in neighbors[:3]:
            _add_edge(
                edges,
                seen_edges,
                source=f"mem:{a.id}",
                target=f"mem:{target_raw_id}",
                edge_type="semantic_similarity",
                label=f"{round(sim * 100)}% match",
                weight=sim,
                directed=False,
            )

    # Compute node degrees
    degrees: dict[str, int] = dict.fromkeys(nodes, 0)
    for e in edges:
        degrees[e["source"]] = degrees.get(e["source"], 0) + 1
        degrees[e["target"]] = degrees.get(e["target"], 0) + 1
    for nid, n in nodes.items():
        n["degree"] = degrees.get(nid, 0)

    node_list = list(nodes.values())
    edge_counts: dict[str, int] = {}
    for e in edges:
        edge_counts[e["edgeType"]] = edge_counts.get(e["edgeType"], 0) + 1

    return {
        "nodes": node_list,
        "edges": edges,
        "stats": {
            "totalNodes": len(node_list),
            "totalEdges": len(edges),
            "memoriesCount": sum(1 for n in node_list if n["nodeType"] == "memory"),
            "notesCount": sum(1 for n in node_list if n["nodeType"] == "note"),
            "sourcesCount": sum(1 for n in node_list if n["nodeType"] == "source"),
            "lifeCount": sum(1 for n in node_list if n["nodeType"] == "life"),
            "hubsCount": sum(1 for n in node_list if n["nodeType"] == "hub"),
            "edgeCounts": edge_counts,
        },
    }


@router.get("/graph")
async def get_brain_graph(
    admin: SignedInAdmin,
    db: DatabaseSession,
    include_history: bool = Query(default=False),
    include_hubs: bool = Query(default=True),
    public_only: bool = Query(default=False),
) -> dict[str, Any]:
    """Return scoped Brain knowledge graph with memory nodes, source references, and typed links."""
    return await _build_graph_payload(
        db,
        include_history=include_history,
        include_hubs=include_hubs,
        public_only=public_only,
        scope=resolve_account_scope(admin),
    )


@router.get("/nodes/{node_id:path}")
async def get_brain_node_detail(
    node_id: str,
    admin: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    """Return deep inspection for a scoped node: full content, references, and neighbors."""
    scope = resolve_account_scope(admin)
    graph = await _build_graph_payload(db, include_history=True, include_hubs=True, scope=scope)
    node_map = {n["id"]: n for n in graph["nodes"]}

    resolved_id = node_id if node_id in node_map else f"mem:{node_id}"
    if resolved_id not in node_map:
        raise HTTPException(status_code=404, detail="Brain node not found")

    node = dict(node_map[resolved_id])
    references: list[dict[str, Any]] = []

    if resolved_id.startswith("mem:"):
        raw_id = resolved_id.removeprefix("mem:")
        mem = (
            await db.execute(
                select(KnowledgeEmbedding).where(
                    KnowledgeEmbedding.id == raw_id,
                    KnowledgeEmbedding.tenantId == scope.tenant_id,
                    KnowledgeEmbedding.ownerId == scope.owner_id,
                )
            )
        ).scalar_one_or_none()
        if mem:
            node["content"] = mem.content
            node["embeddingModel"] = mem.embeddingModel
            node["dimensions"] = mem.dimensions
            node["expiresAt"] = mem.expiresAt.isoformat() if mem.expiresAt else None
            if mem.sourceType in {"obsidian", "obsidian_note"} and mem.sourceRef:
                md_excerpt = None
                try:
                    p = resolve_safe_vault_path(get_settings().obsidian_vault_path, mem.sourceRef)
                    if p.is_file():
                        md_excerpt = p.read_text(encoding="utf-8", errors="replace")[:2500]
                except (OSError, ValueError):
                    md_excerpt = None
                references.append(
                    {
                        "kind": "obsidian_note",
                        "title": mem.sourceRef,
                        "pathOrId": mem.sourceRef,
                        "excerpt": md_excerpt or mem.content[:400],
                        "href": "/obsidian",
                    }
                )
            elif mem.sourceType == "resume":
                resume = (
                    await db.execute(
                        select(ResumeDocument)
                        .where(
                            ResumeDocument.isActive.is_(True),
                            ResumeDocument.tenantId == scope.tenant_id,
                            ResumeDocument.ownerId == scope.owner_id,
                        )
                        .order_by(desc(ResumeDocument.version))
                        .limit(1)
                    )
                ).scalar_one_or_none()
                if resume:
                    references.append(
                        {
                            "kind": "resume",
                            "title": f"Resume v{resume.version} ({resume.fileName})",
                            "pathOrId": resume.id,
                            "excerpt": resume.summaryText[:1200],
                            "href": "/recruiter",
                        }
                    )
            elif mem.sourceType == "chat":
                msgs = (
                    (
                        await db.execute(
                            select(JarvisMessage)
                            .join(
                                JarvisChatSession,
                                JarvisMessage.sessionId == JarvisChatSession.id,
                            )
                            .where(
                                JarvisChatSession.tenantId == scope.tenant_id,
                                JarvisChatSession.ownerId == scope.owner_id,
                                JarvisMessage.createdAt <= mem.createdAt,
                            )
                            .order_by(desc(JarvisMessage.createdAt))
                            .limit(3)
                        )
                    )
                    .scalars()
                    .all()
                )
                references.append(
                    {
                        "kind": "chat",
                        "title": f"Chat Memory · {mem.createdAt.strftime('%Y-%m-%d %H:%M')}",
                        "pathOrId": mem.sourceRef or mem.id,
                        "excerpt": "\n".join(
                            f"[{m.role}] {m.content[:220]}" for m in reversed(msgs)
                        )
                        or mem.content[:400],
                        "href": "/chat",
                    }
                )
            else:
                references.append(
                    {
                        "kind": mem.sourceType,
                        "title": mem.sourceRef or f"{mem.sourceType} entry",
                        "pathOrId": mem.sourceRef or mem.id,
                        "excerpt": mem.content[:500],
                        "href": None,
                    }
                )
    elif resolved_id.startswith("note:"):
        rel_path = resolved_id.removeprefix("note:")
        md_text = None
        try:
            p = resolve_safe_vault_path(get_settings().obsidian_vault_path, rel_path)
            if p.is_file():
                md_text = p.read_text(encoding="utf-8", errors="replace")[:4000]
        except (OSError, ValueError):
            md_text = None
        node["content"] = md_text
        references.append(
            {
                "kind": "obsidian_file",
                "title": rel_path,
                "pathOrId": rel_path,
                "excerpt": md_text or "Markdown file not readable from current container.",
                "href": "/obsidian",
            }
        )

    links: list[dict[str, Any]] = []
    for edge in graph["edges"]:
        if edge["source"] == resolved_id and edge["target"] in node_map:
            neighbor = node_map[edge["target"]]
            links.append(
                {
                    "direction": "outbound",
                    "edgeType": edge["edgeType"],
                    "label": edge["label"],
                    "weight": edge["weight"],
                    "node": {
                        "id": neighbor["id"],
                        "nodeType": neighbor["nodeType"],
                        "label": neighbor["label"],
                        "sublabel": neighbor.get("sublabel"),
                    },
                }
            )
        elif edge["target"] == resolved_id and edge["source"] in node_map:
            neighbor = node_map[edge["source"]]
            links.append(
                {
                    "direction": "inbound",
                    "edgeType": edge["edgeType"],
                    "label": edge["label"],
                    "weight": edge["weight"],
                    "node": {
                        "id": neighbor["id"],
                        "nodeType": neighbor["nodeType"],
                        "label": neighbor["label"],
                        "sublabel": neighbor.get("sublabel"),
                    },
                }
            )

    return {"node": node, "references": references, "links": links}
