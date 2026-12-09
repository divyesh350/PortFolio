"""
File: v11.py
Description: JARVIS v11 SQLAlchemy ORM models (`ObsidianNoteIndex`, `LlmUsageDailySummary`,
             `CandidateApplyProfile`).

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, Float, Integer, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base, new_id, utc_now


class ObsidianNoteIndex(Base):
    """Tracks SHA-256 hashes & metadata of indexed Markdown files under `/vault`."""

    __tablename__ = "ObsidianNoteIndex"
    __table_args__ = (
        UniqueConstraint(
            "tenantId",
            "relative_path",
            name="ObsidianNoteIndex_tenantId_relative_path_key",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    relativePath: Mapped[str] = mapped_column("relative_path", String, nullable=False)
    folder: Mapped[str] = mapped_column(String, nullable=False)
    title: Mapped[str] = mapped_column(String, nullable=False)
    contentHash: Mapped[str] = mapped_column("content_hash", String, nullable=False)
    frontmatterJson: Mapped[dict[str, Any] | None] = mapped_column(
        "frontmatter_json", JSONB, nullable=True
    )
    tags: Mapped[list[str]] = mapped_column(ARRAY(String), default=list, nullable=False)
    wikilinks: Mapped[list[str]] = mapped_column(ARRAY(String), default=list, nullable=False)
    isPublic: Mapped[bool] = mapped_column("is_public", Boolean, default=False, nullable=False)
    chunkCount: Mapped[int] = mapped_column("chunk_count", Integer, default=0, nullable=False)
    lastIndexedAt: Mapped[datetime] = mapped_column(
        "last_indexed_at", DateTime(timezone=True), default=utc_now, nullable=False
    )
    createdAt: Mapped[datetime] = mapped_column(
        "created_at", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updated_at", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class LlmUsageDailySummary(Base):
    """Rolled-up daily telemetry enabling 14-day pruning of raw `LlmUsageLog` rows."""

    __tablename__ = "LlmUsageDailySummary"
    __table_args__ = (
        UniqueConstraint(
            "tenantId",
            "date_ist",
            "provider",
            "model",
            "surface",
            name="LlmUsageDailySummary_tenant_date_provider_model_surface_key",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", nullable=False, index=True
    )
    dateIst: Mapped[str] = mapped_column("date_ist", String, nullable=False)
    provider: Mapped[str] = mapped_column(String, nullable=False)
    model: Mapped[str] = mapped_column(String, nullable=False)
    surface: Mapped[str] = mapped_column(String, nullable=False)
    requestCount: Mapped[int] = mapped_column("request_count", Integer, default=0, nullable=False)
    inputTokens: Mapped[int] = mapped_column("input_tokens", Integer, default=0, nullable=False)
    outputTokens: Mapped[int] = mapped_column("output_tokens", Integer, default=0, nullable=False)
    errorCount: Mapped[int] = mapped_column("error_count", Integer, default=0, nullable=False)
    avgLatencyMs: Mapped[int] = mapped_column("avg_latency_ms", Integer, default=0, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "created_at", DateTime(timezone=True), default=utc_now, nullable=False
    )


class CandidateApplyProfile(Base):
    """Single source of truth for job-application screening answers & resume hydration."""

    __tablename__ = "CandidateApplyProfile"

    id: Mapped[str] = mapped_column(String, primary_key=True, default="default")
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default="default", unique=True, nullable=False
    )
    fullName: Mapped[str | None] = mapped_column("full_name", String, nullable=True)
    email: Mapped[str | None] = mapped_column(String, nullable=True)
    totalExperienceYears: Mapped[float | None] = mapped_column(
        "total_experience_years", Float, nullable=True
    )
    currentRole: Mapped[str | None] = mapped_column("current_role", String, nullable=True)
    currentCompany: Mapped[str | None] = mapped_column("current_company", String, nullable=True)
    primarySkills: Mapped[list[str]] = mapped_column(
        "primary_skills", ARRAY(String), default=list, nullable=False
    )
    highestEducation: Mapped[str | None] = mapped_column("highest_education", String, nullable=True)
    topProjectsSummary: Mapped[str | None] = mapped_column(
        "top_projects_summary", Text, nullable=True
    )
    currentCtcInr: Mapped[int | None] = mapped_column("current_ctc_inr", Integer, nullable=True)
    expectedCtcMinInr: Mapped[int | None] = mapped_column(
        "expected_ctc_min_inr", Integer, nullable=True
    )
    expectedCtcTargetInr: Mapped[int | None] = mapped_column(
        "expected_ctc_target_inr", Integer, nullable=True
    )
    variableBonusNotes: Mapped[str | None] = mapped_column(
        "variable_bonus_notes", Text, nullable=True
    )
    isCtcNegotiable: Mapped[bool | None] = mapped_column(
        "is_ctc_negotiable", Boolean, nullable=True
    )
    noticePeriodDays: Mapped[int | None] = mapped_column(
        "notice_period_days", Integer, nullable=True
    )
    isServingNotice: Mapped[bool | None] = mapped_column(
        "is_serving_notice", Boolean, nullable=True
    )
    earliestJoiningDate: Mapped[str | None] = mapped_column(
        "earliest_joining_date", String, nullable=True
    )
    currentCity: Mapped[str | None] = mapped_column("current_city", String, nullable=True)
    preferredLocations: Mapped[list[str]] = mapped_column(
        "preferred_locations", ARRAY(String), default=list, nullable=False
    )
    willingToRelocate: Mapped[bool | None] = mapped_column(
        "willing_to_relocate", Boolean, nullable=True
    )
    workMode: Mapped[str | None] = mapped_column("work_mode", String, nullable=True)
    workAuth: Mapped[str | None] = mapped_column("work_auth", String, nullable=True)
    requiresVisaSponsorship: Mapped[bool | None] = mapped_column(
        "requires_visa_sponsorship", Boolean, nullable=True
    )
    phone: Mapped[str | None] = mapped_column(String, nullable=True)
    linksJson: Mapped[dict[str, Any] | None] = mapped_column("links_json", JSONB, nullable=True)
    narrativeBankJson: Mapped[dict[str, Any] | None] = mapped_column(
        "narrative_bank_json", JSONB, nullable=True
    )
    customQaOverridesJson: Mapped[dict[str, Any] | None] = mapped_column(
        "custom_qa_overrides_json", JSONB, nullable=True
    )
    completenessScore: Mapped[int] = mapped_column(
        "completeness_score", Integer, default=0, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updated_at", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )
