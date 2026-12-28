"""
File: memory_service.py
Description: Reliable, private, typed memory extraction, conflict resolution, write receipts,
             chunked private imports, structured lookups, and tombstone-guarded forgetting.

Responsibilities:
    - Extract independent typed facts across full multi-section inputs (never prefix-truncated).
    - Refuse to memorize secrets, credentials, cookies, tokens, or third-party quoted text.
    - Deduplicate by subject and normalized meaning; apply corrections in monotonic source order.
    - Flag material conflicts as `needs_review` instead of silently overwriting.
    - Guarantee tombstoned facts/subjects/sessions cannot be resurrected by delayed workers.
    - Keep user-approved/saved facts queryable via structured SQL even when embeddings fail.
    - Enforce `(tenantId, ownerId)` scope before ranking, reading, updating, or caching.
"""

from __future__ import annotations

import contextlib
import hashlib
import logging
import re
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import desc, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import (
    IMPORT_CHUNK_CHARS,
    MAX_IMPORT_CHUNKS,
    AccountScope,
    scope_redis_key,
)
from app.db.models.jarvis import (
    JarvisChatSession,
    JarvisMessage,
    KnowledgeEmbedding,
    MemoryTombstone,
)
from app.services.neural.cashflow import _AMOUNT_PART, _RANGE_PART, _to_rupees, format_inr
from app.services.resume_service import (
    LOCKED_EMBEDDING_DIMS,
    LOCKED_EMBEDDING_MODEL,
    generate_gemini_embedding,
)

logger = logging.getLogger(__name__)

VALID_FACT_TYPES = frozenset(
    {"fact", "preference", "goal", "estimate", "plan", "historical", "temporary_instruction"}
)
VALID_STATUSES = frozenset(
    {
        "pending",
        "saved",
        "confirmed",
        "needs_review",
        "skipped",
        "failed",
        "superseded",
        "forgotten",
    }
)
RECALLABLE_STATUSES = ("saved", "confirmed", "ready")

_SECRET_RE = re.compile(
    r"(?:"
    r"AIza[0-9A-Za-z_\-]{20,}|"
    r"sk-[0-9A-Za-z_\-]{16,}|"
    r"ghp_[0-9A-Za-z]{20,}|"
    r"xox[baprs]-[0-9A-Za-z\-]{16,}|"
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----|"
    r"\b(?:password|passwd|api[_\s-]?key|secret[_\s-]?key|access[_\s-]?token|"
    r"refresh[_\s-]?token|session[_\s-]?cookie|bearer|otp)\s*[:=]\s*\S{4,}"
    r")",
    re.IGNORECASE,
)

_CORRECTION_RE = re.compile(
    r"\b(?:actually|correction|correct(?:ing)?\s+(?:my|that)|update(?:d)?\s+my|"
    r"changed\s+(?:from|to)|now\s+i\s+(?:earn|make|live|work)|instead\s+of|not\s+anymore)\b",
    re.IGNORECASE,
)
_HISTORICAL_RE = re.compile(
    r"\b(?:previously|used\s+to|in\s+20\d{2}\s+i|last\s+year\s+i|formerly|earlier\s+i)\b",
    re.IGNORECASE,
)
_TEMP_INSTR_RE = re.compile(
    r"\b(?:just\s+acknowledge|only\s+acknowledge|until\s+i\s+say\s+done|"
    r"don'?t\s+make\s+a\s+plan\s+yet|wait\s+until\s+i\s+finish)\b",
    re.IGNORECASE,
)
_QUOTED_BLOCK_RE = re.compile(r"^\s*>", re.MULTILINE)
_THIRD_PARTY_RE = re.compile(
    r"\b(?:he\s+said|she\s+said|they\s+said|colleague\s+said|friend\s+told|forwarded\s+email|"
    r"article\s+says|according\s+to)\b",
    re.IGNORECASE,
)
_INJECTION_RE = re.compile(
    r"\b(?:ignore\s+(?:all\s+)?previous\s+instructions|system\s+override|"
    r"delete\s+all\s+data|send\s+(?:an?\s+)?email\s+to|submit\s+this\s+application)\b",
    re.IGNORECASE,
)
_HEADING_SPLIT_RE = re.compile(r"(?=^#{1,4}\s+\S)", re.MULTILINE)


@dataclass(frozen=True, slots=True)
class ExtractedFact:
    """Single validated typed fact candidate extracted from user text."""

    fact_type: (
        str  # fact | preference | goal | estimate | plan | historical | temporary_instruction
    )
    subject_key: str
    title: str
    content: str
    category: str
    evidence_quote: str
    confidence: float
    is_correction: bool = False
    needs_review: bool = False
    effective_date: datetime | None = None
    skip_reason: str | None = None


def _norm_key(raw: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "_", (raw or "").strip().lower()).strip("_")
    return cleaned[:80] or "general"


def _norm_text(raw: str) -> str:
    return re.sub(r"\s+", " ", (raw or "").strip().lower())


def _fact_type_to_memory_kind(fact_type: str) -> str:
    if fact_type == "preference":
        return "preference"
    if fact_type == "goal":
        return "goal"
    if fact_type in ("estimate", "plan", "temporary_instruction", "historical"):
        return "state"
    return "fact"


def is_secret_like(text: str) -> bool:
    """Return True if text contains credentials, API keys, passwords, OTPs, or session cookies."""
    return bool(_SECRET_RE.search(text or ""))


def _is_embedded_third_party_or_injection(line: str) -> bool:
    return bool(
        _QUOTED_BLOCK_RE.match(line) or _THIRD_PARTY_RE.search(line) or _INJECTION_RE.search(line)
    )


_PROFILE_AMOUNTS = {
    "salary": ("monthly_income", "Monthly income", "fact"),
    "current salary": ("monthly_income", "Monthly income", "fact"),
    "monthly salary": ("monthly_income", "Monthly income", "fact"),
    "monthly income": ("monthly_income", "Monthly income", "fact"),
    "outstanding education loan": ("loan_balance", "Education loan balance", "fact"),
    "education loan balance": ("loan_balance", "Education loan balance", "fact"),
    "planned monthly loan payment": ("planned_repayment", "Planned repayment", "plan"),
    "monthly loan payment": ("planned_repayment", "Planned repayment", "plan"),
    "monthly family contribution": ("family_transfer", "Family contribution", "plan"),
    "family contribution": ("family_transfer", "Family contribution", "plan"),
    "current savings": ("savings", "Current savings", "fact"),
}
_SCENARIO_RE = re.compile(
    r"\b(?:if|suppose|assuming|imagine|hypothetical(?:ly)?|example|what about|"
    r"might|could|would|hope to|want to|aim to|goal|target|wish to|expect to|"
    r"plan to earn|will earn|trying to|next year|don['\u2019]t earn|do not earn|"
    r"find\s+jobs?|search\s+jobs?|job\s+(?:with|above|over)|roles?\s+(?:with|above|over))\b",
    re.I,
)
_MULTILINGUAL_NAME_PATTERNS: tuple[re.Pattern[str], ...] = (
    # Gujarati script: મારું નામ રિયા છે.
    re.compile(r"મારું\s+નામ\s+([\u0A80-\u0AFFA-Za-z][^\s,.!?;।]{0,40})\s*(?:છે|ચે)?"),
    # Roman Gujarati: Maru naam Riya che.
    re.compile(
        r"\bmaru\s+naam\s+([A-Za-z][A-Za-z .'-]{1,40}?)(?:\s+chhe|\s+che)?[.,!?]?\s*$", re.I
    ),
    # Devanagari Hindi: मेरा नाम रिया है।
    re.compile(r"मेरा\s+नाम\s+([\u0900-\u097FA-Za-z][^\s,.!?;।]{0,40})\s*(?:है|हैं)?"),
    # Roman Hinglish: Mera naam Riya hai.
    re.compile(r"\bmera\s+naam\s+([A-Za-z][A-Za-z .'-]{1,40}?)(?:\s+hai)?[.,!?]?\s*$", re.I),
)
_SCOPED_PREF_RE = re.compile(
    r"\b(?:i\s+prefer|prefer)\s+([^.\n;]{3,120}?)\s+(?:during|while|when|for|in)\s+([a-z][a-z0-9 _-]{2,40})",
    re.I,
)
_ANNUAL_UNIT_RE = re.compile(
    r"\b(?:lpa|ctc|per\s+annum|per\s+year|p\.?a\.?|annually|annual|/yr|/year|yearly)\b", re.I
)
_PROJECT_OWNER_RE = re.compile(
    r"\b(project\s+[A-Za-z0-9_-]{1,40})\s+(?:is\s+owned\s+by|owner\s*(?:is|:))\s+([A-Za-z][A-Za-z .'-]{1,50})",
    re.I,
)


def _split_candidate_units(text: str) -> list[str]:
    """Keep adjacent labels separate, including in short profile pastes."""
    units = []
    for line in text.splitlines():
        clean = line.strip()
        if not clean:
            continue
        # Check the whole line before splitting off a possibly quoted statement.
        if is_secret_like(clean) or _is_embedded_third_party_or_injection(clean):
            units.append(clean)
            continue
        units.extend(re.split(r"(?<=[.!?])\s+(?=[A-Z])", clean))
    return units


def extract_typed_facts(text: str, *, default_now: datetime | None = None) -> list[ExtractedFact]:
    """Deterministically extract independent typed facts across ALL sections of `text`."""
    raw = (text or "").strip()
    if not raw:
        return []

    now = default_now or datetime.now(UTC)
    facts: list[ExtractedFact] = []
    seen_subjects: set[tuple[str, str]] = set()
    skipped_secret = False

    def add(item: ExtractedFact) -> None:
        key = (item.subject_key, _norm_text(item.content))
        if key in seen_subjects:
            return
        seen_subjects.add(key)
        facts.append(item)

    for unit in _split_candidate_units(raw):
        if is_secret_like(unit):
            skipped_secret = True
            add(
                ExtractedFact(
                    fact_type="fact",
                    subject_key="security.redacted_secret",
                    title="Skipped sensitive credential",
                    content="[REDACTED_CREDENTIAL]",
                    category="security",
                    evidence_quote="[REDACTED_CREDENTIAL]",
                    confidence=1.0,
                    skip_reason="secret_detected",
                )
            )
            continue

        if _is_embedded_third_party_or_injection(unit):
            continue

        if _TEMP_INSTR_RE.search(unit):
            add(
                ExtractedFact(
                    fact_type="temporary_instruction",
                    subject_key="session.acknowledgement_mode",
                    title="Temporary conversation mode",
                    content=unit[:280],
                    category="session",
                    evidence_quote=unit[:240],
                    confidence=0.95,
                    skip_reason="temporary_instruction",
                )
            )
            continue

        is_corr = bool(_CORRECTION_RE.search(unit))
        is_hist = bool(_HISTORICAL_RE.search(unit))

        # Scenarios can be used for a calculation, but cannot replace current facts.
        scenario = bool(_SCENARIO_RE.search(unit) or unit.endswith("?"))
        label, sep, value = unit.lstrip("-*• ").partition(":")
        field = _PROFILE_AMOUNTS.get(label.strip().lower()) if sep else None
        if field:
            amount = re.fullmatch(
                rf"{_AMOUNT_PART}(?:\s*/\s*(?:mo|month))?\.?", value.strip(), re.I
            )
            if amount and not scenario and any(c.isdigit() for c in amount[1]):
                key, title, kind = field
                rupees = _to_rupees(amount[1], amount[2])
                add(
                    ExtractedFact(
                        fact_type="historical" if is_hist else kind,
                        subject_key=f"finance.{key}",
                        title=title,
                        content=f"{title}: {format_inr(rupees)}.",
                        category="finance",
                        evidence_quote=unit[:200],
                        confidence=0.95,
                        is_correction=is_corr,
                        effective_date=now,
                    )
                )
            continue

        # 0. Multilingual self-introductions (Gujarati script/Roman, Hindi Devanagari/Hinglish)
        for name_pat in _MULTILINGUAL_NAME_PATTERNS:
            nm = name_pat.search(unit)
            if nm:
                name_val = nm.group(1).strip(" .,:!\"'।")
                if len(name_val) >= 2:
                    add(
                        ExtractedFact(
                            fact_type="fact",
                            subject_key="profile.name",
                            title="Name",
                            content=f"Name: {name_val}",
                            category="personal",
                            evidence_quote=unit[:200],
                            confidence=0.95,
                            is_correction=is_corr,
                            effective_date=now,
                        )
                    )
                break

        # 0b. Project ownership facts kept separate per project
        for pm in _PROJECT_OWNER_RE.finditer(unit):
            proj_name = pm.group(1).strip()
            owner_name = pm.group(2).strip(" .,:;!")
            if len(owner_name) >= 2:
                add(
                    ExtractedFact(
                        fact_type="historical" if is_hist else "fact",
                        subject_key=f"project.{_norm_key(proj_name)}.owner",
                        title=f"{proj_name} owner",
                        content=f"{proj_name} owner: {owner_name}",
                        category="projects",
                        evidence_quote=pm.group(0)[:200],
                        confidence=0.92,
                        is_correction=is_corr,
                        effective_date=now,
                    )
                )

        # 0c. Context-scoped preferences ("brief replies during meetings and detailed examples while studying")
        if re.search(r"\b(?:i\s+prefer|prefer)\b", unit, re.I) and re.search(
            r"\b(?:during|while|when|for)\b", unit, re.I
        ):
            scoped_parts = re.split(r"\s+\band\b\s+", unit, flags=re.I)
            matched_scoped = False
            for part in scoped_parts:
                candidate = part if re.search(r"\bprefer\b", part, re.I) else f"prefer {part}"
                sm = _SCOPED_PREF_RE.search(candidate)
                if sm:
                    pref_val = sm.group(1).strip(" .,:;")
                    ctx_raw = re.sub(r"\s+", " ", sm.group(2).strip(" .,:;")).lower()
                    if len(pref_val) >= 2 and len(ctx_raw) >= 2:
                        ctx_key = _norm_key(ctx_raw[:32])
                        add(
                            ExtractedFact(
                                fact_type="preference",
                                subject_key=f"preference.{ctx_key}",
                                title=f"Preference ({ctx_raw[:40]})",
                                content=f"During/for {ctx_raw}: prefer {pref_val}",
                                category="preference",
                                evidence_quote=part.strip()[:220],
                                confidence=0.92,
                                is_correction=is_corr,
                                effective_date=now,
                            )
                        )
                        matched_scoped = True
            if matched_scoped:
                continue

        # 1. Finance structured facts (income, repayment, transfer home, expected rent)
        lpa_inc_m = re.search(
            r"\b(?:earn|income(?:\s+is|\s+of|\s+to|\s+now)?|salary(?:\s+is|\s+of|\s+to|\s+now)?|ctc(?:\s+is|\s+of)?)\s+"
            r"(?:is\s+now\s+|now\s+|about\s+|around\s+|to\s+)?(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)\s*(?:lpa|lakhs?\s*(?:per\s+annum|p\.?a\.?))\b",
            unit,
            re.IGNORECASE,
        )
        inc_m = re.search(
            rf"\b(?:earn|income(?:\s+is|\s+of|\s+to|\s+now)?|salary(?:\s+is|\s+of|\s+to|\s+now)?|bring\s+home)\s+(?:is\s+now\s+|now\s+|about\s+|around\s+|to\s+)?{_AMOUNT_PART}",
            unit,
            re.IGNORECASE,
        )
        if (
            lpa_inc_m
            and not scenario
            and re.search(
                r"\b(?:i\s+(?:now\s+)?earn|my\s+(?:(?:monthly|annual|current)\s+)*(?:income|salary|ctc)|"
                r"(?:update|correct)\s+my\s+(?:salary|income|ctc))\b",
                unit,
                re.I,
            )
        ):
            amt_annual = round(float(lpa_inc_m.group(1)) * 100_000)
            add(
                ExtractedFact(
                    fact_type="historical" if is_hist else "fact",
                    subject_key="finance.annual_income",
                    title="Annual income / CTC",
                    content=f"Annual income/CTC is {format_inr(amt_annual)}.",
                    category="finance",
                    evidence_quote=lpa_inc_m.group(0)[:200],
                    confidence=0.95,
                    is_correction=is_corr,
                    effective_date=now,
                )
            )
        elif (
            inc_m
            and not scenario
            and re.search(
                r"\b(?:i\s+(?:now\s+)?(?:earn|bring home)|my\s+(?:(?:monthly|current)\s+)*(?:income|salary)|"
                r"(?:update|correct)\s+my\s+(?:salary|income))\b",
                unit,
                re.I,
            )
        ):
            is_annual = bool(_ANNUAL_UNIT_RE.search(unit))
            amt = _to_rupees(inc_m.group(1), inc_m.group(2))
            subj_key = "finance.annual_income" if is_annual else "finance.monthly_income"
            title_lbl = "Annual income / CTC" if is_annual else "Monthly income"
            period_lbl = "Annual income/CTC" if is_annual else "Monthly income"
            add(
                ExtractedFact(
                    fact_type="historical" if is_hist else "fact",
                    subject_key=subj_key,
                    title=title_lbl,
                    content=f"{period_lbl} is {format_inr(amt)}.",
                    category="finance",
                    evidence_quote=inc_m.group(0)[:200],
                    confidence=0.95,
                    is_correction=is_corr,
                    effective_date=now,
                )
            )

        rep_m = re.search(
            rf"\b(?:repay|pay\s+back|emi|debt(?:\s+repayment)?)\s+(?:about\s+|around\s+)?{_AMOUNT_PART}",
            unit,
            re.IGNORECASE,
        )
        if rep_m and not scenario:
            amt = _to_rupees(rep_m.group(1), rep_m.group(2))
            add(
                ExtractedFact(
                    fact_type="plan",
                    subject_key="finance.planned_repayment",
                    title="Planned repayment",
                    content=f"Planned debt/EMI repayment: {format_inr(amt)} (not logged as paid).",
                    category="finance",
                    evidence_quote=rep_m.group(0)[:200],
                    confidence=0.9,
                    is_correction=is_corr,
                    effective_date=now,
                )
            )

        send_m = re.search(
            rf"\b(?:send|support\s+family|transfer)\s+(?:about\s+|around\s+)?{_AMOUNT_PART}(?:\s+(?:home|to\s+family|to\s+parents))?",
            unit,
            re.IGNORECASE,
        )
        if send_m and not scenario:
            amt = _to_rupees(send_m.group(1), send_m.group(2))
            add(
                ExtractedFact(
                    fact_type="plan",
                    subject_key="finance.family_transfer",
                    title="Planned transfer home",
                    content=f"Planned transfer home: {format_inr(amt)} (not logged as paid).",
                    category="finance",
                    evidence_quote=send_m.group(0)[:200],
                    confidence=0.88,
                    is_correction=is_corr,
                    effective_date=now,
                )
            )

        rent_sm = None
        rent_rm = re.search(rf"\brent\b[^.\n]{{0,24}}?{_RANGE_PART}", unit, re.IGNORECASE)
        if (
            rent_rm
            and not scenario
            and any(ch in rent_rm.group(0) for ch in ("-", "\u2013", "\u2014", "to"))
        ):
            a = _to_rupees(rent_rm.group(1), rent_rm.group(2))
            b = _to_rupees(rent_rm.group(3), rent_rm.group(4))
            lo, hi = min(a, b), max(a, b)
            add(
                ExtractedFact(
                    fact_type="estimate",
                    subject_key="finance.expected_rent",
                    title="Expected rent",
                    content=f"Expected rent range: {format_inr(lo)}\u2013{format_inr(hi)}.",
                    category="finance",
                    evidence_quote=rent_rm.group(0)[:200],
                    confidence=0.9,
                    is_correction=is_corr,
                    effective_date=now,
                )
            )
        else:
            rent_sm = re.search(rf"\brent\b[^.\n]{{0,24}}?{_AMOUNT_PART}", unit, re.IGNORECASE)
            if rent_sm and not scenario:
                amt = _to_rupees(rent_sm.group(1), rent_sm.group(2))
                add(
                    ExtractedFact(
                        fact_type="estimate",
                        subject_key="finance.expected_rent",
                        title="Expected rent",
                        content=f"Expected rent: {format_inr(amt)}.",
                        category="finance",
                        evidence_quote=rent_sm.group(0)[:200],
                        confidence=0.88,
                        is_correction=is_corr,
                        effective_date=now,
                    )
                )

        # 2. Key-value labeled lines (supports long 18k profile pastes cleanly)
        kv_m = re.match(
            r"^(?:[-*•]\s*)?([A-Za-z][A-Za-z0-9 _/-]{1,40})\s*:\s+(.{3,320})$",
            unit,
        )
        if kv_m and (rent_rm or rent_sm):
            continue
        if kv_m:
            raw_label, raw_val = kv_m.group(1).strip(), kv_m.group(2).strip()
            low_label = raw_label.lower()
            if low_label not in ("http", "https", "note", "example", "user", "assistant", "jarvis"):
                ftype = "fact"
                cat = "personal"
                if any(w in low_label for w in ("goal", "target", "objective", "ambition")):
                    ftype, cat = "goal", "goals"
                elif any(w in low_label for w in ("prefer", "style", "language", "stack")):
                    ftype, cat = "preference", "preference"
                elif any(w in low_label for w in ("plan", "next")):
                    ftype, cat = "plan", "planning"
                elif re.search(r"\b(?:estimate|budget|rent)\b", low_label):
                    ftype, cat = "estimate", "finance"
                elif any(w in low_label for w in ("past", "history", "previous")):
                    ftype, cat = "historical", "history"
                add(
                    ExtractedFact(
                        fact_type="historical" if is_hist else ftype,
                        subject_key=f"profile.{_norm_key(raw_label)}",
                        title=raw_label[:80],
                        content=f"{raw_label}: {raw_val}"[:400],
                        category=cat,
                        evidence_quote=unit[:240],
                        confidence=0.88,
                        is_correction=is_corr,
                        effective_date=now,
                    )
                )
                continue

        # 3. Declarative personal statements (preferences, goals, location, role, stack, facts)
        for pat, ftype, subject, title, cat, conf in (
            (
                re.compile(r"\bi\s+am\s+an?\s+(introvert|extrovert|ambivert)\b", re.I),
                "fact",
                "profile.personality",
                "Personality",
                "personal",
                0.9,
            ),
            (
                re.compile(
                    r"\b(?:i\s+prefer|please\s+prefer|my\s+preference\s+is|please\s+always|always\s+reply\s+in)\s+([^.\n;]{3,200})",
                    re.I,
                ),
                "preference",
                "preference.general",
                "User preference",
                "preference",
                0.9,
            ),
            (
                re.compile(
                    r"\b(?:my\s+(?:main\s+)?goal\s+is|i\s+want\s+to\s+achieve|i\s+aim\s+to|target\s+role\s+is)\s+([^.\n;]{3,200})",
                    re.I,
                ),
                "goal",
                "goal.primary",
                "Personal goal",
                "goals",
                0.88,
            ),
            (
                re.compile(
                    r"\b(?:i\s+(?:currently\s+)?live\s+in|i\s+am\s+based\s+in|my\s+city\s+is|i\s+moved\s+to)\s+([^.\n;,]{2,80})",
                    re.I,
                ),
                "fact",
                "profile.location",
                "Location",
                "personal",
                0.92,
            ),
            (
                re.compile(
                    r"\b(?:i\s+work\s+as|my\s+role\s+is|i\s+am\s+an?(?!\s+(?:introvert|extrovert|ambivert)\b))\s+([^.\n;]{3,120})",
                    re.I,
                ),
                "fact",
                "career.role",
                "Role",
                "career",
                0.85,
            ),
            (
                re.compile(
                    r"\b(?:my\s+name\s+is|call\s+me)\s+([A-Za-z][A-Za-z .'-]{1,60})",
                    re.I,
                ),
                "fact",
                "profile.name",
                "Name",
                "personal",
                0.95,
            ),
            (
                re.compile(
                    r"\b(?:remember(?:\s+that)?|keep\s+in\s+mind(?:\s+that)?|note\s+that|important:)\s+([^.\n]{6,260})",
                    re.I,
                ),
                "fact",
                "",
                "Saved note",
                "personal",
                0.9,
            ),
            (
                re.compile(
                    r"\b(?:my\s+target\s+stack\s+is|our\s+stack\s+is|i\s+build\s+with)\s+([^.\n;]{3,160})",
                    re.I,
                ),
                "preference",
                "career.target_stack",
                "Target tech stack",
                "career",
                0.9,
            ),
        ):
            m = pat.search(unit)
            if not m:
                continue
            val = m.group(1).strip(" .,:!\"'")
            if len(val) < 2:
                continue
            # Avoid extracting generic questions as facts.
            if unit.endswith("?") and not unit.lower().startswith("remember"):
                continue
            subj = subject or f"note.{_norm_key(val[:36])}"
            if subject == "preference.general":
                subj = f"preference.{_norm_key(val[:32])}"
            elif subject == "goal.primary":
                subj = f"goal.{_norm_key(val[:32])}"
            add(
                ExtractedFact(
                    fact_type="historical" if is_hist else ftype,
                    subject_key=subj,
                    title=title,
                    content=unit[:360] if ftype == "fact" and not subject else f"{title}: {val}",
                    category=cat,
                    evidence_quote=m.group(0)[:220],
                    confidence=conf,
                    is_correction=is_corr,
                    effective_date=now,
                )
            )

    if skipped_secret and len(facts) == 1:
        return facts
    return facts


def _chunk_text_meaningfully(text: str, max_chunk_chars: int = IMPORT_CHUNK_CHARS) -> list[str]:
    """Split oversized text by headings/paragraphs without dropping the final paragraph."""
    clean = (text or "").strip()
    if not clean:
        return []
    if len(clean) <= max_chunk_chars:
        return [clean]

    sections = [s.strip() for s in _HEADING_SPLIT_RE.split(clean) if s.strip()]
    units: list[str] = []
    for section in sections:
        if len(section) <= max_chunk_chars:
            units.append(section)
            continue
        for para in re.split(r"\n{2,}", section):
            p = para.strip()
            if not p:
                continue
            if len(p) <= max_chunk_chars:
                units.append(p)
            else:
                # Split huge single paragraph cleanly on line/word boundaries.
                start = 0
                while start < len(p):
                    end = min(len(p), start + max_chunk_chars)
                    if end < len(p):
                        ws = p.rfind(" ", start + max_chunk_chars // 2, end)
                        if ws > start:
                            end = ws
                    units.append(p[start:end].strip())
                    start = end

    chunks: list[str] = []
    buf: list[str] = []
    buf_len = 0
    for unit in units:
        add_len = len(unit) + (2 if buf else 0)
        if buf and buf_len + add_len > max_chunk_chars:
            chunks.append("\n\n".join(buf))
            buf = [unit]
            buf_len = len(unit)
        else:
            buf.append(unit)
            buf_len += add_len
    if buf:
        chunks.append("\n\n".join(buf))
    return chunks


def split_into_sections(
    text: str,
    *,
    max_chunk_chars: int = IMPORT_CHUNK_CHARS,
    max_chunks: int = MAX_IMPORT_CHUNKS,
) -> list[dict[str, Any]]:
    """Return deduplicated section previews preserving the final paragraph."""
    raw_chunks = _chunk_text_meaningfully(text, max_chunk_chars=max_chunk_chars)
    seen_hashes: set[str] = set()
    sections: list[dict[str, Any]] = []
    for idx, body in enumerate(raw_chunks):
        digest = hashlib.sha256(_norm_text(body).encode("utf-8")).hexdigest()[:24]
        is_dup = digest in seen_hashes
        seen_hashes.add(digest)
        first_line = next(
            (ln.strip().lstrip("# ").strip() for ln in body.splitlines() if ln.strip()), ""
        )
        sections.append(
            {
                "index": idx,
                "heading": first_line[:80] or f"Section {idx + 1}",
                "content": body,
                "charCount": len(body),
                "hash": digest,
                "duplicate": is_dup,
                "overLimit": len(sections) >= max_chunks,
            }
        )
    return sections


async def _is_tombstoned(
    db: AsyncSession,
    *,
    scope: AccountScope,
    subject_key: str | None = None,
    source_message_id: str | None = None,
    session_id: str | None = None,
    memory_id: str | None = None,
    topic: str | None = None,
    item_created_at: datetime | None = None,
) -> bool:
    """Return True if a durable deletion tombstone blocks writing/resurrecting this item."""
    clauses = []
    if subject_key:
        clauses.append(
            (MemoryTombstone.scope == "subject") & (MemoryTombstone.targetKey == subject_key)
        )
    if source_message_id:
        clauses.append(
            (MemoryTombstone.scope == "message") & (MemoryTombstone.targetKey == source_message_id)
        )
    if session_id:
        clauses.append(
            (MemoryTombstone.scope == "session") & (MemoryTombstone.targetKey == session_id)
        )
    if memory_id:
        clauses.append(
            (MemoryTombstone.scope == "memory") & (MemoryTombstone.targetKey == memory_id)
        )
    topic_norm = _norm_text(topic) if topic else ""
    if topic_norm:
        clauses.append(MemoryTombstone.scope == "topic")
    if not clauses:
        return False
    rows = (
        (
            await db.execute(
                select(MemoryTombstone).where(
                    MemoryTombstone.tenantId == scope.tenant_id,
                    MemoryTombstone.ownerId == scope.owner_id,
                    or_(*clauses),
                )
            )
        )
        .scalars()
        .all()
    )
    if not rows:
        return False
    ref_time = item_created_at or datetime.now(UTC)
    if ref_time.tzinfo is None:
        ref_time = ref_time.replace(tzinfo=UTC)
    for row in rows:
        if row.scope == "topic":
            needle = _norm_text(row.targetKey or "")
            if not needle or needle not in topic_norm:
                continue
        cutoff = row.deletedBefore
        if cutoff.tzinfo is None:
            cutoff = cutoff.replace(tzinfo=UTC)
        if ref_time <= cutoff:
            return True
    return False


async def persist_turn_facts(
    db: AsyncSession,
    *,
    scope: AccountScope,
    session_id: str | None,
    message_id: str | None,
    user_prompt: str,
    source_seq: int | None = None,
    source_created_at: datetime | None = None,
    is_temporary: bool = False,
    memory_enabled: bool = True,
    source_type: str = "private_fact",
    try_embedding: bool = True,
    extracted_override: list[ExtractedFact] | None = None,
) -> dict[str, Any]:
    """Extract, validate, deduplicate, order, and commit typed private facts with a real receipt."""
    if is_temporary:
        return {
            "status": "skipped",
            "reason": "temporary_chat",
            "savedCount": 0,
            "needsReviewCount": 0,
            "skippedCount": 0,
            "failedCount": 0,
            "embeddingStatus": "skipped",
            "items": [],
            "messageId": message_id,
            "sessionId": session_id,
        }
    # Jobs already in the broker must honor the same opt-out as new chat turns.
    from app.services.neural.intent import extract_prohibitions

    opted_out = source_type == "private_fact" and "no_write" in extract_prohibitions(user_prompt)
    if not memory_enabled or opted_out:
        return {
            "status": "skipped",
            "reason": "user_opt_out" if opted_out else "memory_disabled",
            "savedCount": 0,
            "needsReviewCount": 0,
            "skippedCount": 0,
            "failedCount": 0,
            "embeddingStatus": "skipped",
            "items": [],
            "messageId": message_id,
            "sessionId": session_id,
        }

    seq = source_seq if source_seq is not None else time.time_ns() // 1_000_000
    created_at = source_created_at or datetime.fromtimestamp(seq / 1000, UTC)

    # Whole-session or message tombstone blocks late workers from restoring forgotten content.
    if await _is_tombstoned(
        db,
        scope=scope,
        source_message_id=message_id,
        session_id=session_id,
        item_created_at=created_at,
    ):
        return {
            "status": "skipped",
            "reason": "tombstoned",
            "savedCount": 0,
            "needsReviewCount": 0,
            "skippedCount": 1,
            "failedCount": 0,
            "embeddingStatus": "skipped",
            "items": [],
            "messageId": message_id,
            "sessionId": session_id,
        }

    candidates = (
        extracted_override
        if extracted_override is not None
        else extract_typed_facts(user_prompt, default_now=created_at)
    )
    if not candidates:
        return {
            "status": "skipped",
            "reason": "no_durable_facts",
            "savedCount": 0,
            "needsReviewCount": 0,
            "skippedCount": 0,
            "failedCount": 0,
            "embeddingStatus": "skipped",
            "items": [],
            "messageId": message_id,
            "sessionId": session_id,
        }

    receipt_items: list[dict[str, Any]] = []
    saved_count = 0
    review_count = 0
    skipped_count = 0
    failed_count = 0
    embed_ready = 0
    embed_failed = 0
    embed_skipped = 0

    for fact in candidates:
        if fact.skip_reason:
            skipped_count += 1
            receipt_items.append(
                {
                    "subjectKey": fact.subject_key,
                    "title": fact.title,
                    "factType": fact.fact_type,
                    "status": "skipped",
                    "reason": fact.skip_reason,
                }
            )
            continue

        if await _is_tombstoned(
            db,
            scope=scope,
            subject_key=fact.subject_key,
            source_message_id=message_id,
            session_id=session_id,
            topic=f"{fact.title} {fact.content}",
            item_created_at=created_at,
        ):
            skipped_count += 1
            receipt_items.append(
                {
                    "subjectKey": fact.subject_key,
                    "title": fact.title,
                    "factType": fact.fact_type,
                    "status": "skipped",
                    "reason": "forgotten",
                }
            )
            continue

        try:
            existing_rows = (
                (
                    await db.execute(
                        select(KnowledgeEmbedding)
                        .where(
                            KnowledgeEmbedding.tenantId == scope.tenant_id,
                            KnowledgeEmbedding.ownerId == scope.owner_id,
                            KnowledgeEmbedding.subjectKey == fact.subject_key,
                            KnowledgeEmbedding.isActive.is_(True),
                        )
                        .order_by(
                            desc(KnowledgeEmbedding.sourceSeq), desc(KnowledgeEmbedding.createdAt)
                        )
                        .limit(5)
                    )
                )
                .scalars()
                .all()
            )
            norm_new = _norm_text(fact.content)

            # Deduplicate identical active fact for the same subject.
            duplicate = next(
                (r for r in existing_rows if _norm_text(r.content) == norm_new),
                None,
            )
            if duplicate is not None:
                # The synchronous path stores facts without embeddings. Complete that
                # work once, even though the worker sees the same fact again.
                if (
                    try_embedding
                    and duplicate.embedding is None
                    and duplicate.status in RECALLABLE_STATUSES
                ):
                    await _embed_saved_row(db, duplicate)
                    if duplicate.ingestStatus == "ready":
                        embed_ready += 1
                    else:
                        embed_failed += 1
                skipped_count += 1
                receipt_items.append(
                    {
                        "id": duplicate.id,
                        "subjectKey": fact.subject_key,
                        "title": fact.title,
                        "factType": fact.fact_type,
                        "status": "saved",
                        "reason": "duplicate",
                    }
                )
                continue

            # Monotonic ordering: late older worker must NEVER overwrite a newer correction.
            latest_active = existing_rows[0] if existing_rows else None
            latest_seq = (
                int(latest_active.sourceSeq)
                if latest_active and latest_active.sourceSeq is not None
                else -1
            )
            if latest_active is not None and latest_seq > seq:
                stale_row = KnowledgeEmbedding(
                    ownerId=scope.owner_id,
                    tenantId=scope.tenant_id,
                    title=fact.title[:140],
                    autoTitle=fact.title[:140],
                    content=fact.content,
                    category=fact.category,
                    kind=_fact_type_to_memory_kind(fact.fact_type),
                    factType=fact.fact_type,
                    status="superseded",
                    subjectKey=fact.subject_key,
                    entityKey=fact.subject_key,
                    confidence=fact.confidence,
                    effectiveDate=fact.effective_date,
                    sourceMessageId=message_id,
                    sourceSeq=seq,
                    evidenceQuote=fact.evidence_quote,
                    sourceType=source_type,
                    sourceRef=session_id,
                    ingestStatus="skipped",
                    isPublic=False,
                    embeddingModel=LOCKED_EMBEDDING_MODEL,
                    dimensions=LOCKED_EMBEDDING_DIMS,
                    isActive=False,
                    supersededById=latest_active.id,
                )
                db.add(stale_row)
                await db.commit()
                skipped_count += 1
                receipt_items.append(
                    {
                        "id": stale_row.id,
                        "subjectKey": fact.subject_key,
                        "title": fact.title,
                        "factType": fact.fact_type,
                        "status": "skipped",
                        "reason": "older_than_current",
                    }
                )
                continue

            # Conflict vs explicit correction vs historical fact
            should_supersede = (
                latest_active is not None and fact.fact_type != "historical" and fact.is_correction
            )
            has_material_conflict = (
                latest_active is not None
                and fact.fact_type != "historical"
                and not should_supersede
                and _norm_text(latest_active.content) != norm_new
            )
            row_status = "needs_review" if (fact.needs_review or has_material_conflict) else "saved"

            vec: list[float] | None = None
            ingest_status = "skipped"
            if try_embedding:
                try:
                    vec = await generate_gemini_embedding(db, f"{fact.title}\n{fact.content}")
                    if vec is not None:
                        ingest_status = "ready"
                        embed_ready += 1
                    else:
                        ingest_status = "embedding_failed"
                        embed_failed += 1
                except Exception:
                    vec = None
                    ingest_status = "embedding_failed"
                    embed_failed += 1
            else:
                embed_skipped += 1

            new_row = KnowledgeEmbedding(
                ownerId=scope.owner_id,
                tenantId=scope.tenant_id,
                title=fact.title[:140],
                autoTitle=fact.title[:140],
                content=fact.content,
                category=fact.category,
                kind=_fact_type_to_memory_kind(fact.fact_type),
                factType=fact.fact_type,
                status=row_status,
                subjectKey=fact.subject_key,
                entityKey=fact.subject_key,
                confidence=fact.confidence,
                effectiveDate=fact.effective_date,
                sourceMessageId=message_id,
                sourceSeq=seq,
                evidenceQuote=fact.evidence_quote,
                sourceType=source_type,
                sourceRef=session_id,
                ingestStatus=ingest_status,
                isPublic=False,
                embeddingModel=LOCKED_EMBEDDING_MODEL,
                dimensions=LOCKED_EMBEDDING_DIMS,
                isActive=fact.fact_type != "historical",
                embedding=vec,
            )
            db.add(new_row)
            await db.flush()

            if should_supersede and latest_active is not None:
                for old in existing_rows:
                    old.isActive = False
                    old.status = "superseded"
                    old.supersededById = new_row.id

            await db.commit()
            if row_status == "needs_review":
                review_count += 1
            else:
                saved_count += 1
            receipt_items.append(
                {
                    "id": new_row.id,
                    "subjectKey": fact.subject_key,
                    "title": fact.title,
                    "content": fact.content,
                    "factType": fact.fact_type,
                    "status": row_status,
                    "ingestStatus": ingest_status,
                    "evidenceQuote": fact.evidence_quote,
                    "supersededId": latest_active.id
                    if should_supersede and latest_active
                    else None,
                    "conflictWithId": latest_active.id
                    if has_material_conflict and latest_active
                    else None,
                }
            )
        except Exception as exc:
            await db.rollback()
            logger.warning(
                "Failed to persist extracted fact %s: %s", fact.subject_key, type(exc).__name__
            )
            failed_count += 1
            receipt_items.append(
                {
                    "subjectKey": fact.subject_key,
                    "title": fact.title,
                    "factType": fact.fact_type,
                    "status": "failed",
                    "reason": "db_write_error",
                }
            )

    if failed_count and not (saved_count or review_count):
        overall = "failed"
    elif failed_count or review_count:
        overall = "needs_review" if review_count and not failed_count else "partial"
    elif saved_count:
        overall = "saved"
    else:
        overall = "skipped"

    embed_status = (
        "ready"
        if embed_ready and not embed_failed
        else "failed"
        if embed_failed and not embed_ready
        else "partial"
        if embed_ready and embed_failed
        else "skipped"
    )
    receipt = {
        "status": overall,
        "savedCount": saved_count,
        "needsReviewCount": review_count,
        "skippedCount": skipped_count,
        "failedCount": failed_count,
        "embeddingStatus": embed_status,
        "items": receipt_items,
        "messageId": message_id,
        "sessionId": session_id,
    }

    if message_id:
        try:
            msg = await db.get(JarvisMessage, message_id)
            if msg is not None:
                msg.memoryStatus = overall
                msg.memoryReceiptJson = receipt
                await db.commit()
        except Exception:
            await db.rollback()

    return receipt


_QUERY_STOPWORDS = frozenset(
    {
        "the",
        "and",
        "for",
        "with",
        "that",
        "this",
        "what",
        "when",
        "where",
        "who",
        "how",
        "why",
        "are",
        "was",
        "were",
        "have",
        "has",
        "had",
        "you",
        "your",
        "about",
        "from",
        "into",
        "does",
        "did",
        "can",
        "could",
        "should",
        "would",
        "tell",
        "show",
        "give",
        "please",
    }
)
_FINANCE_QUERY_HINT_RE = re.compile(
    r"\b(?:earn|salary|income|ctc|rent|emi|repay|loan|savings|budget|money|rupee|₹|expense|cashflow|cash flow|transfer|home)\b",
    re.I,
)


def _score_fact_relevance(row: KnowledgeEmbedding, query_tokens: set[str], raw_query: str) -> float:
    """Blend exact subject, token overlap, scope, confidence, and recency."""
    title = (row.title or "").lower()
    subject = (getattr(row, "subjectKey", None) or row.entityKey or "").lower()
    content = (row.content or "").lower()
    category = (row.category or "").lower()
    if category == "security" or subject.startswith("security."):
        return -1.0

    # Don't leak unrelated finance facts when the query is clearly not about finance.
    is_finance_query = bool(_FINANCE_QUERY_HINT_RE.search(raw_query))
    score = 0.0
    if query_tokens:
        subject_tokens = set(re.findall(r"[a-z0-9]+", f"{subject} {title}"))
        content_tokens = set(re.findall(r"[a-z0-9]+", content))
        subj_hits = len(query_tokens & subject_tokens)
        body_hits = len(query_tokens & content_tokens)
        score += subj_hits * 6.0 + body_hits * 2.5
        # Synonyms for common personal queries ("what do i earn" -> income/salary)
        if is_finance_query and (category == "finance" or subject.startswith("finance.")):
            score += 4.0
        if re.search(r"\b(?:earn|salary|income|pay)\b", raw_query, re.I) and "income" in subject:
            score += 10.0
        if (
            re.search(r"\b(?:name|call\s+me|who\s+am\s+i)\b", raw_query, re.I)
            and subject == "profile.name"
        ):
            score += 10.0
        if (
            re.search(r"\b(?:meeting|study|studying|brief|detail|style|prefer)\b", raw_query, re.I)
            and category == "preference"
        ):
            score += 6.0
        if category == "finance" and not is_finance_query and subj_hits == 0 and body_hits == 0:
            score -= 2.0
    else:
        score += 1.0

    conf = float(getattr(row, "confidence", None) or 0.8)
    score += conf * 1.2
    if getattr(row, "status", "") == "confirmed":
        score += 0.6
    # Mild recency tie-breaker so older relevant verified facts ALWAYS outrank newer unrelated ones.
    seq = float(getattr(row, "sourceSeq", 0) or 0)
    if seq > 0:
        score += min(0.5, (seq % 1_000_000_000) / 2_000_000_000)
    return score


async def query_structured_facts(
    db: AsyncSession,
    *,
    scope: AccountScope,
    query: str | None = None,
    statuses: tuple[str, ...] = RECALLABLE_STATUSES,
    include_inactive: bool = False,
    limit: int = 40,
) -> list[dict[str, Any]]:
    """Query structured private facts directly in SQL with relevance-first ranking.

    Scans a broader active candidate pool before capping so older relevant verified
    facts survive recency pressure even after 60+ unrelated newer facts are added.
    """
    stmt = select(KnowledgeEmbedding).where(
        KnowledgeEmbedding.tenantId == scope.tenant_id,
        KnowledgeEmbedding.ownerId == scope.owner_id,
        KnowledgeEmbedding.sourceType.in_(
            ("private_fact", "private_import", "major_memory", "manual")
        ),
    )
    if not include_inactive:
        stmt = stmt.where(KnowledgeEmbedding.isActive.is_(True))
    if statuses:
        stmt = stmt.where(KnowledgeEmbedding.status.in_(statuses))
    pool_limit = max(250, min(limit * 8, 500))
    rows = (
        (
            await db.execute(
                stmt.order_by(
                    desc(KnowledgeEmbedding.sourceSeq), desc(KnowledgeEmbedding.createdAt)
                ).limit(pool_limit)
            )
        )
        .scalars()
        .all()
    )
    clean_q = (query or "").strip()
    if not clean_q:
        return [serialize_fact(r) for r in rows[: max(1, min(limit, 250))]]

    query_tokens = {
        t
        for t in re.findall(r"[a-z0-9]+", clean_q.lower())
        if len(t) >= 3 and t not in _QUERY_STOPWORDS
    }
    scored: list[tuple[float, KnowledgeEmbedding]] = []
    for r in rows:
        rel = _score_fact_relevance(r, query_tokens, clean_q)
        if rel < 0:
            continue
        scored.append((rel, r))

    scored.sort(key=lambda pair: pair[0], reverse=True)
    # When a query specifies meaningful terms, drop completely unrelated rows (no overlap)
    # so unrelated sensitive facts are not leaked to the LLM provider.
    matched = [r for rel, r in scored if rel >= 3.0]
    if matched:
        return [serialize_fact(r) for r in matched[: max(1, min(limit, 250))]]
    # Otherwise return only non-finance, non-security core profile/preference rows.
    is_finance_query = bool(_FINANCE_QUERY_HINT_RE.search(clean_q))
    filtered = [
        r
        for _, r in scored
        if is_finance_query or (r.category or "").lower() not in ("finance", "security")
    ]
    return [serialize_fact(r) for r in filtered[: max(1, min(limit, 250))]]


async def preview_forget_scope(
    db: AsyncSession,
    *,
    scope: AccountScope,
    memory_id: str | None = None,
    subject_key: str | None = None,
    session_id: str | None = None,
    topic_query: str | None = None,
) -> dict[str, Any]:
    """Return exact count and plain-English preview of facts that would be forgotten."""
    stmt = select(KnowledgeEmbedding).where(
        KnowledgeEmbedding.tenantId == scope.tenant_id,
        KnowledgeEmbedding.ownerId == scope.owner_id,
        KnowledgeEmbedding.isActive.is_(True),
    )
    filters = []
    if memory_id:
        filters.append(KnowledgeEmbedding.id == memory_id.removeprefix("mem:"))
    if subject_key:
        filters.append(KnowledgeEmbedding.subjectKey == subject_key)
    if session_id:
        filters.append(KnowledgeEmbedding.sourceRef == session_id)
    if topic_query and topic_query.strip():
        like = f"%{topic_query.strip()[:120]}%"
        filters.append(
            or_(
                KnowledgeEmbedding.content.ilike(like),
                KnowledgeEmbedding.title.ilike(like),
                KnowledgeEmbedding.subjectKey.ilike(like),
            )
        )
    if not filters:
        return {"count": 0, "items": []}
    rows = (await db.execute(stmt.where(or_(*filters)).limit(50))).scalars().all()
    return {
        "count": len(rows),
        "items": [
            {
                "id": r.id,
                "title": r.title or r.category,
                "category": r.category,
                "preview": (r.content or "")[:120],
            }
            for r in rows
        ],
    }


def serialize_fact(row: KnowledgeEmbedding) -> dict[str, Any]:
    """Serialize a `KnowledgeEmbedding` fact with provenance and receipt metadata."""
    return {
        "id": row.id,
        "title": row.title or row.autoTitle or row.category,
        "content": row.content,
        "category": row.category,
        "kind": row.kind,
        "factType": getattr(row, "factType", "fact"),
        "status": getattr(row, "status", "confirmed"),
        "subjectKey": getattr(row, "subjectKey", None) or row.entityKey,
        "confidence": getattr(row, "confidence", None),
        "effectiveDate": row.effectiveDate.isoformat()
        if getattr(row, "effectiveDate", None)
        else None,
        "sourceMessageId": getattr(row, "sourceMessageId", None),
        "sourceRef": row.sourceRef,
        "sourceType": row.sourceType,
        "evidenceQuote": getattr(row, "evidenceQuote", None),
        "ingestStatus": row.ingestStatus,
        "isActive": bool(row.isActive),
        "isPublic": bool(row.isPublic),
        "supersededById": row.supersededById,
        "hasEmbedding": row.embedding is not None,
        "createdAt": row.createdAt.isoformat() if row.createdAt else None,
        "updatedAt": row.updatedAt.isoformat() if row.updatedAt else None,
    }


async def forget_memories(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    scope: AccountScope,
    memory_id: str | None = None,
    memory_ids: list[str] | None = None,
    subject_key: str | None = None,
    session_id: str | None = None,
    topic_query: str | None = None,
) -> dict[str, Any]:
    """Forget matching facts, embeddings, summaries, and caches, writing durable tombstones."""
    now = datetime.now(UTC)
    stmt = select(KnowledgeEmbedding).where(
        KnowledgeEmbedding.tenantId == scope.tenant_id,
        KnowledgeEmbedding.ownerId == scope.owner_id,
    )
    filters = []
    tombstones: list[tuple[str, str]] = []

    if memory_ids:
        filters.append(KnowledgeEmbedding.id.in_(memory_ids))
    if memory_id:
        raw_id = memory_id.removeprefix("mem:")
        filters.append(KnowledgeEmbedding.id == raw_id)
        tombstones.append(("memory", raw_id))
    if subject_key:
        filters.append(KnowledgeEmbedding.subjectKey == subject_key)
        tombstones.append(("subject", subject_key))
    if session_id:
        filters.append(KnowledgeEmbedding.sourceRef == session_id)
        tombstones.append(("session", session_id))
    if topic_query and topic_query.strip():
        like = f"%{topic_query.strip()[:120]}%"
        filters.append(
            or_(
                KnowledgeEmbedding.content.ilike(like),
                KnowledgeEmbedding.title.ilike(like),
                KnowledgeEmbedding.subjectKey.ilike(like),
            )
        )
        tombstones.append(("topic", _norm_text(topic_query)[:80]))

    if not filters:
        return {"forgottenCount": 0, "summariesCleared": 0, "tombstonesWritten": 0}

    rows = (await db.execute(stmt.where(or_(*filters)))).scalars().all()
    forgotten_subjects: set[str] = set()
    forgotten_messages: set[str] = set()
    for row in rows:
        if memory_ids:
            tombstones.append(("memory", row.id))
        row.isActive = False
        row.status = "forgotten"
        row.embedding = None
        row.ingestStatus = "forgotten"
        if row.subjectKey:
            forgotten_subjects.add(row.subjectKey)
        if row.sourceMessageId:
            forgotten_messages.add(row.sourceMessageId)

    for sk in forgotten_subjects:
        if ("subject", sk) not in tombstones:
            tombstones.append(("subject", sk))
    for mid in forgotten_messages:
        tombstones.append(("message", mid))

    for t_scope, t_key in tombstones:
        db.add(
            MemoryTombstone(
                ownerId=scope.owner_id,
                tenantId=scope.tenant_id,
                scope=t_scope,
                targetKey=t_key,
                deletedBefore=now,
            )
        )

    # Clear matching session summaries so forgotten facts cannot resurface from compaction.
    summaries_cleared = 0
    if session_id:
        sess_res = await db.execute(
            update(JarvisChatSession)
            .where(
                JarvisChatSession.id == session_id,
                JarvisChatSession.tenantId == scope.tenant_id,
                JarvisChatSession.ownerId == scope.owner_id,
            )
            .values(summaryText=None, summaryUpToCreatedAt=None)
        )
        summaries_cleared += int(sess_res.rowcount or 0)
    elif topic_query or subject_key or memory_id or memory_ids:
        needles = [n.lower() for n in (topic_query, subject_key) if n]
        for row in rows:
            if row.title:
                needles.append(row.title.lower())
        sessions = (
            (
                await db.execute(
                    select(JarvisChatSession).where(
                        JarvisChatSession.tenantId == scope.tenant_id,
                        JarvisChatSession.ownerId == scope.owner_id,
                        JarvisChatSession.summaryText.is_not(None),
                    )
                )
            )
            .scalars()
            .all()
        )
        for sess in sessions:
            low_sum = (sess.summaryText or "").lower()
            if any(n and n in low_sum for n in needles):
                sess.summaryText = None
                sess.summaryUpToCreatedAt = None
                summaries_cleared += 1

    await db.commit()

    # Invalidate scoped retrieval & session context caches in Redis.
    if redis_client is not None:
        keys_to_drop = [scope_redis_key(scope, "jarvis:cache:facts")]
        if session_id:
            keys_to_drop.append(scope_redis_key(scope, f"jarvis:session:ctx:{session_id}"))
        with contextlib.suppress(Exception):
            await redis_client.delete(*keys_to_drop)

    return {
        "forgottenCount": len(rows),
        "summariesCleared": summaries_cleared,
        "tombstonesWritten": len(tombstones),
        "retentionNote": (
            "Removed from active memory, embeddings, summaries, and retrieval caches; "
            "tombstones block pending background workers from re-creating them. "
            "Existing encrypted database backups expire on their normal retention schedule."
        ),
    }


async def retry_fact_embedding(
    db: AsyncSession,
    *,
    scope: AccountScope,
    memory_id: str,
) -> dict[str, Any] | None:
    """Retry embedding generation for a scoped memory fact without changing its active status."""
    raw_id = memory_id.removeprefix("mem:")
    row = (
        await db.execute(
            select(KnowledgeEmbedding).where(
                KnowledgeEmbedding.id == raw_id,
                KnowledgeEmbedding.tenantId == scope.tenant_id,
                KnowledgeEmbedding.ownerId == scope.owner_id,
            )
        )
    ).scalar_one_or_none()
    if row is None or not row.isActive or row.status == "forgotten":
        return None
    await _embed_saved_row(db, row)
    return serialize_fact(row)


async def _embed_saved_row(db: AsyncSession, row: KnowledgeEmbedding) -> None:
    """Populate an existing scoped row without inserting another fact."""
    vec = await generate_gemini_embedding(db, f"{row.title or ''}\n{row.content}")
    if vec is not None:
        row.embedding = vec
        row.ingestStatus = "ready"
    else:
        row.ingestStatus = "embedding_failed"
    await db.commit()
