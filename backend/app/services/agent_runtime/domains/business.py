"""
File: business.py
Description: Mezudion business lead verification and draft-pitch capability adapter (AF-17, AF-18).

Responsibilities:
    - Validate local leads through `evidence.validate_leads()` so `no_site_found` requires
      at least two distinct independent website checks.
    - Draft personalized pitches strictly from verified highlights; never send outreach.

Dependencies:
    - app.services.agent_runtime.{contracts,evidence}

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from app.services.agent_runtime.contracts import EvidenceRef, LeadCandidate
from app.services.agent_runtime.evidence import validate_leads


def verify_business_candidates(
    candidates: list[LeadCandidate],
    evidence_by_id: dict[str, EvidenceRef],
) -> list[LeadCandidate]:
    """Enforce >=2 independent checks for `no_site_found` and strip unsupported contacts."""
    return validate_leads(candidates, evidence_by_id)


def render_pitch_draft(
    business_name: str,
    verified_highlights: list[str],
    *,
    tone: str = "concise_consultative",
) -> dict[str, object]:
    """Build a review-only outreach draft strictly grounded in verified highlights."""
    clean_highlights = [h.strip() for h in verified_highlights if h.strip()][:5]
    body_points = (
        "\n".join(f"- {h}" for h in clean_highlights)
        if clean_highlights
        else "- Local visibility & online booking presence opportunity"
    )
    return {
        "businessName": business_name.strip(),
        "tone": tone,
        "status": "draft_only_not_sent",
        "draft": (
            f"Hi {business_name.strip()} team,\n\n"
            f"Noticed a few quick opportunities for your online presence:\n{body_points}\n\n"
            "Would you be open to a short 10-minute walkthrough?"
        ),
    }
