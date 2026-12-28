"""SQLAlchemy models for JARVIS Skills Deck and unified Artifacts pipeline (single-user)."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.models.base import Base, current_owner_id, current_tenant_id, new_id, utc_now


class JarvisSkill(Base):
    __tablename__ = "JarvisSkill"
    __table_args__ = (
        Index("JarvisSkill_isPinnedToDeck_idx", "isPinnedToDeck"),
        Index(
            "JarvisSkill_tenant_owner_slug_key",
            "tenantId",
            "ownerId",
            "slug",
            unique=True,
            postgresql_where=text(
                '"tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL'
            ),
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    slug: Mapped[str] = mapped_column(String, nullable=False)
    name: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    category: Mapped[str] = mapped_column(String, default="ops", nullable=False)
    vaultPath: Mapped[str] = mapped_column("vaultPath", String, nullable=False)
    referenceFilesJson: Mapped[Any] = mapped_column(
        "referenceFilesJson", JSONB, default=list, nullable=False
    )
    defaultModel: Mapped[str] = mapped_column(
        "defaultModel", String, default="auto", nullable=False
    )
    defaultEffort: Mapped[str] = mapped_column(
        "defaultEffort", String, default="medium", nullable=False
    )
    outputKind: Mapped[str] = mapped_column(
        "outputKind", String, default="markdown", nullable=False
    )
    requiresApproval: Mapped[bool] = mapped_column(
        "requiresApproval", Boolean, default=False, nullable=False
    )
    isPinnedToDeck: Mapped[bool] = mapped_column(
        "isPinnedToDeck", Boolean, default=True, nullable=False
    )
    isSystemTemplate: Mapped[bool] = mapped_column(
        "isSystemTemplate", Boolean, default=False, nullable=False
    )
    lastRunAt: Mapped[datetime | None] = mapped_column(
        "lastRunAt", DateTime(timezone=True), nullable=True
    )
    lastRunStatus: Mapped[str | None] = mapped_column("lastRunStatus", String, nullable=True)
    lifecycleStage: Mapped[str] = mapped_column(
        "lifecycleStage", String, default="testing", nullable=False
    )
    testSuccessCount: Mapped[int] = mapped_column(
        "testSuccessCount", Integer, default=0, nullable=False
    )
    testFixCount: Mapped[int] = mapped_column("testFixCount", Integer, default=0, nullable=False)
    lastTestedAt: Mapped[datetime | None] = mapped_column(
        "lastTestedAt", DateTime(timezone=True), nullable=True
    )
    discoveredFrom: Mapped[str | None] = mapped_column("discoveredFrom", String, nullable=True)
    currentVersionId: Mapped[str | None] = mapped_column("currentVersionId", String, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )

    runs: Mapped[list[JarvisSkillRun]] = relationship(back_populates="skill")
    versions: Mapped[list[SkillVersion]] = relationship(back_populates="skill")


class JarvisSkillRun(Base):
    __tablename__ = "JarvisSkillRun"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default=current_tenant_id, nullable=False
    )
    ownerId: Mapped[str] = mapped_column(
        "ownerId", String, default=current_owner_id, nullable=False
    )
    skillId: Mapped[str] = mapped_column(
        "skillId", ForeignKey("JarvisSkill.id", ondelete="CASCADE"), nullable=False
    )
    triggerSource: Mapped[str] = mapped_column("triggerSource", String, nullable=False)
    modelRequested: Mapped[str] = mapped_column("modelRequested", String, nullable=False)
    modelUsed: Mapped[str | None] = mapped_column("modelUsed", String, nullable=True)
    providerUsed: Mapped[str | None] = mapped_column("providerUsed", String, nullable=True)
    effortLevel: Mapped[str] = mapped_column("effortLevel", String, nullable=False)
    inputParamsJson: Mapped[Any | None] = mapped_column("inputParamsJson", JSONB, nullable=True)
    status: Mapped[str] = mapped_column(String, default="running", nullable=False)
    summaryText: Mapped[str | None] = mapped_column("summaryText", Text, nullable=True)
    executionTrace: Mapped[Any | None] = mapped_column("executionTrace", JSONB, nullable=True)
    artifactId: Mapped[str | None] = mapped_column("artifactId", String, nullable=True)
    errorDiagnostic: Mapped[Any | None] = mapped_column("errorDiagnostic", JSONB, nullable=True)
    latencyMs: Mapped[int | None] = mapped_column("latencyMs", Integer, nullable=True)
    totalTokens: Mapped[int | None] = mapped_column("totalTokens", Integer, nullable=True)
    skillVersionId: Mapped[str | None] = mapped_column("skillVersionId", String, nullable=True)
    startedAt: Mapped[datetime] = mapped_column(
        "startedAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    completedAt: Mapped[datetime | None] = mapped_column(
        "completedAt", DateTime(timezone=True), nullable=True
    )

    skill: Mapped[JarvisSkill] = relationship(back_populates="runs")


class SkillVersion(Base):
    __tablename__ = "SkillVersion"
    __table_args__ = (
        UniqueConstraint("skillId", "version", name="SkillVersion_skillId_version_key"),
        CheckConstraint(
            "status IN ('draft','candidate','active','retired')",
            name="SkillVersion_status_check",
        ),
        Index("SkillVersion_tenant_owner_skill_idx", "tenantId", "ownerId", "skillId"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    skillId: Mapped[str] = mapped_column(
        "skillId", ForeignKey("JarvisSkill.id", ondelete="CASCADE"), nullable=False
    )
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    ownerId: Mapped[str] = mapped_column("ownerId", String, nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    instructionsHash: Mapped[str] = mapped_column("instructionsHash", String, nullable=False)
    manifest: Mapped[Any] = mapped_column(JSONB, default=dict, nullable=False)
    parentVersionId: Mapped[str | None] = mapped_column("parentVersionId", String, nullable=True)
    status: Mapped[str] = mapped_column(String, default="draft", nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )

    skill: Mapped[JarvisSkill] = relationship(back_populates="versions")


class LearningEpisode(Base):
    __tablename__ = "LearningEpisode"
    __table_args__ = (
        Index("LearningEpisode_tenant_owner_created_idx", "tenantId", "ownerId", "createdAt"),
        Index("LearningEpisode_runId_idx", "runId"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    ownerId: Mapped[str] = mapped_column("ownerId", String, nullable=False)
    skillId: Mapped[str | None] = mapped_column("skillId", String, nullable=True)
    skillVersionId: Mapped[str | None] = mapped_column("skillVersionId", String, nullable=True)
    runId: Mapped[str] = mapped_column("runId", String, nullable=False)
    outcome: Mapped[str] = mapped_column(String, nullable=False)
    evidenceRefs: Mapped[Any] = mapped_column("evidenceRefs", JSONB, default=list, nullable=False)
    feedback: Mapped[str | None] = mapped_column(Text, nullable=True)
    retentionUntil: Mapped[datetime | None] = mapped_column(
        "retentionUntil", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class EvaluationResult(Base):
    __tablename__ = "EvaluationResult"
    __table_args__ = (
        Index("EvaluationResult_tenant_owner_created_idx", "tenantId", "ownerId", "createdAt"),
        Index("EvaluationResult_candidateVersionId_idx", "candidateVersionId"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    ownerId: Mapped[str] = mapped_column("ownerId", String, nullable=False)
    datasetVersion: Mapped[str] = mapped_column("datasetVersion", String, nullable=False)
    candidateVersionId: Mapped[str] = mapped_column("candidateVersionId", String, nullable=False)
    metrics: Mapped[Any] = mapped_column(JSONB, default=dict, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class JarvisArtifact(Base):
    __tablename__ = "JarvisArtifact"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    ownerId: Mapped[str] = mapped_column("ownerId", String, default="default", nullable=False)
    tenantId: Mapped[str] = mapped_column("tenantId", String, default="default", nullable=False)
    title: Mapped[str] = mapped_column(String, nullable=False)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    sourceType: Mapped[str] = mapped_column("sourceType", String, nullable=False)
    sourceRefId: Mapped[str | None] = mapped_column("sourceRefId", String, nullable=True)
    tagsJson: Mapped[Any] = mapped_column("tagsJson", JSONB, default=list, nullable=False)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    contentText: Mapped[str | None] = mapped_column("contentText", Text, nullable=True)
    sizeBytes: Mapped[int] = mapped_column("sizeBytes", Integer, default=0, nullable=False)
    b2ObjectKey: Mapped[str | None] = mapped_column("b2ObjectKey", String, nullable=True)
    obsidianPath: Mapped[str | None] = mapped_column("obsidianPath", String, nullable=True)
    isPinnedApp: Mapped[bool] = mapped_column("isPinnedApp", Boolean, default=False, nullable=False)
    isArchived: Mapped[bool] = mapped_column("isArchived", Boolean, default=False, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )
