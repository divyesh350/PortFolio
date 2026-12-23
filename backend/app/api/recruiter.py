"""
File: recruiter.py
Description: Recruiter AI endpoints (single-user).

Routes:
    - POST /api/recruiter/ask               - Ask Recruiter AI a question
    - GET  /api/recruiter/profile           - Get recruiter profile data

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.core.utils import get_redis
from app.db.models.cms import Experience, Project, ResumeDocument, SkillGroup
from app.db.session import get_db_session
from app.rag.hybrid_retriever import hybrid_retrieve
from app.services.llm_router import call_llm
from app.services.voice import VoiceService

router = APIRouter(prefix="/api/recruiter", tags=["recruiter"])


class AskRequest(BaseModel):
    question: str = Field(..., min_length=1, max_length=2000)
    context: str | None = None


class AskResponse(BaseModel):
    answer: str
    sources: list[str] = []


@router.post("/ask", response_model=AskResponse)
async def ask_recruiter(
    payload: AskRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> AskResponse:
    """Answer recruiter questions strictly from published portfolio data and `isPublic` RAG chunks."""
    # Get active resume
    resume = (
        await db.execute(
            select(ResumeDocument)
            .where(ResumeDocument.isActive.is_(True))
            .order_by(ResumeDocument.version.desc())
            .limit(1)
        )
    ).scalar_one_or_none()

    # Get published portfolio data
    projects = (
        (await db.execute(select(Project).where(Project.isPublished.is_(True)))).scalars().all()
    )
    experiences = (
        (await db.execute(select(Experience).where(Experience.isPublished.is_(True))))
        .scalars()
        .all()
    )
    skills = (
        (await db.execute(select(SkillGroup).where(SkillGroup.isPublished.is_(True))))
        .scalars()
        .all()
    )

    # Strict public-firewall RAG lookup (`public_only=True`)
    public_chunks = await hybrid_retrieve(db, payload.question, top_k=4, public_only=True)

    context_parts = []
    if resume and resume.parsedJson:
        rj = resume.parsedJson
        context_parts.append(f"RESUME SUMMARY:\n{rj.get('summary', '')}")
        if rj.get("skills"):
            context_parts.append(f"SKILLS: {', '.join(rj['skills'])}")
        if rj.get("experience"):
            for exp in rj["experience"][:3]:
                context_parts.append(
                    f"EXPERIENCE: {exp.get('role', '')} at {exp.get('company', '')}"
                )

    context_parts.append("PORTFOLIO PROJECTS:")
    for p in projects[:8]:
        context_parts.append(f"- {p.title}: {p.summary} ({', '.join(p.techStack)})")

    context_parts.append("WORK EXPERIENCE:")
    for e in experiences[:8]:
        context_parts.append(f"- {e.role} at {e.company} ({e.period}): {e.summary}")

    context_parts.append("SKILLS:")
    for s in skills:
        context_parts.append(f"- {s.title}: {', '.join(s.items)}")

    if public_chunks:
        context_parts.append("PUBLIC KNOWLEDGE CHUNKS:")
        for ch in public_chunks:
            context_parts.append(f"- {ch.title or ch.category}: {ch.content[:300]}")

    full_context = "\n\n".join(context_parts)

    llm_res = await call_llm(
        db,
        get_redis(request),
        system_prompt=(
            "You are Divyesh Bakaraniya's Recruiter AI assistant. Answer concisely and truthfully "
            "using ONLY the verified published portfolio, active resume summary, and public knowledge "
            "context provided. Never invent experience or disclose private tasks, finances, or credentials."
        ),
        user_prompt=f"Published context:\n{full_context}\n\nQuestion: {payload.question}",
        agent_id="auto",
        task_type="public",
        free_only=True,
    )
    llm_answer = str(llm_res.get("text") or "").strip()
    if llm_answer and str(llm_res.get("model") or "") != "deterministic":
        sources = ["portfolio", "resume", *(["public_rag"] if public_chunks else [])]
        return AskResponse(answer=llm_answer, sources=sources)

    question_lower = payload.question.lower()
    answer = generate_answer(question_lower, full_context, resume, projects, experiences, skills)
    return AskResponse(answer=answer, sources=["portfolio", "resume"])


def generate_answer(
    question: str,
    context: str,
    resume: ResumeDocument | None,
    projects: list[Project],
    experiences: list[Experience],
    skills: list[SkillGroup],
) -> str:
    """Generate answer based on question keywords and portfolio data."""
    # Simple keyword-based responses for demo
    if any(kw in question for kw in ["skill", "tech", "stack", "technology"]):
        skill_text = ", ".join([f"{s.title}: {', '.join(s.items)}" for s in skills])
        return f"Based on the portfolio, the key skills are:\n\n{skill_text}"

    if any(kw in question for kw in ["project", "work", "build", "built"]):
        proj_text = "\n".join(
            [f"- **{p.title}**: {p.summary} (Tech: {', '.join(p.techStack)})" for p in projects[:5]]
        )
        return f"Here are the key portfolio projects:\n\n{proj_text}"

    if any(kw in question for kw in ["experience", "work history", "job", "role"]):
        exp_text = "\n".join(
            [f"- **{e.role}** at {e.company} ({e.period}): {e.summary}" for e in experiences[:5]]
        )
        return f"Work experience:\n\n{exp_text}"

    if any(kw in question for kw in ["resume", "cv", "summary", "background"]):
        if resume and resume.summaryText:
            return f"Resume summary:\n\n{resume.summaryText}"
        return "Resume available but no summary generated yet."

    if any(kw in question for kw in ["contact", "email", "reach", "hire"]):
        return "You can reach out via email at bakaraniyadivyesh@outlook.com or through the contact section of the portfolio."

    # Default: return a helpful summary
    return f"""I can help answer questions about the portfolio. Here's a quick overview:

**Skills**: {len(skills)} skill groups covering {sum(len(s.items) for s in skills)} technologies
**Projects**: {len(projects)} published projects
**Experience**: {len(experiences)} work experience entries
**Resume**: {"Active" if resume else "Not published"}

Please ask a more specific question about skills, projects, experience, or background."""


@router.get("/profile")
async def get_recruiter_profile(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Get structured profile data for recruiter AI."""
    resume = (
        await db.execute(
            select(ResumeDocument)
            .where(ResumeDocument.isActive.is_(True))
            .order_by(ResumeDocument.version.desc())
            .limit(1)
        )
    ).scalar_one_or_none()

    projects = (
        (await db.execute(select(Project).where(Project.isPublished.is_(True)))).scalars().all()
    )
    experiences = (
        (await db.execute(select(Experience).where(Experience.isPublished.is_(True))))
        .scalars()
        .all()
    )
    skills = (
        (await db.execute(select(SkillGroup).where(SkillGroup.isPublished.is_(True))))
        .scalars()
        .all()
    )

    return {
        "resume": resume.parsedJson if resume else None,
        "projects": [
            {
                "title": p.title,
                "summary": p.summary,
                "techStack": p.techStack,
                "liveUrl": p.liveUrl,
                "repoUrl": p.repoUrl,
            }
            for p in projects
        ],
        "experiences": [
            {
                "role": e.role,
                "company": e.company,
                "period": e.period,
                "summary": e.summary,
                "highlights": e.highlights,
                "techStack": e.techStack,
            }
            for e in experiences
        ],
        "skills": [{"title": s.title, "items": s.items} for s in skills],
    }


class RecruiterVoiceSessionRequest(BaseModel):
    username: str = Field(default="divyesh", min_length=1, max_length=64)
    provider: str | None = None


@router.get("/voice-session")
async def get_recruiter_voice_session(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    username: str = "divyesh",
    provider: str | None = None,
) -> dict[str, Any]:
    """Get or mint a Recruiter AI browser voice session."""
    svc = VoiceService(db, get_redis(request))
    return await svc.create_recruiter_session(username=username, provider=provider)


@router.post("/voice-session")
async def create_recruiter_voice_session(
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
    payload: RecruiterVoiceSessionRequest | None = None,
) -> dict[str, Any]:
    """Create a Recruiter AI browser voice session (Fish Audio Agent -> ElevenAgents -> unified TTS)."""
    username = payload.username if payload else "divyesh"
    provider = payload.provider if payload else None
    svc = VoiceService(db, get_redis(request))
    return await svc.create_recruiter_session(username=username, provider=provider)
