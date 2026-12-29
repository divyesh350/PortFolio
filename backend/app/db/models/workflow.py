"""
File: workflow.py
Description: SQLAlchemy ORM models for v16 Wave 1 transactional external-action ledger,
             durable background task runs/steps, and prompt-free LLM usage telemetry.

Responsibilities:
    - Provide `ActionOperation` idempotency and reconciliation state for external writes.
    - Provide `DurableTaskRun` and `DurableTaskStep` DAG truth with fencing leases.
    - Provide prompt-free `LlmUsageEvent` telemetry comparing estimated vs reported tokens.

Dependencies:
    - sqlalchemy

Used by:
    - app.db.models.__init__
    - app.services.action_approval (w1-isolation)
    - app.services.usage_telemetry (w1-isolation)
    - app.services.durable_tasks (w1-durable)

Author: Divyesh
Created: 2026-12-21
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    FetchedValue,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.models.base import Base, new_id, utc_now


class ActionOperation(Base):
    """Single transactional idempotency & reconciliation ledger for external writes."""

    __tablename__ = "ActionOperation"
    __table_args__ = (
        UniqueConstraint(
            "tenantId",
            "ownerId",
            "operationKey",
            name="ActionOperation_tenant_owner_operationKey_key",
        ),
        CheckConstraint(
            "status IN ('reserved','dispatching','succeeded','failed','unknown','cancelled')",
            name="ActionOperation_status_check",
        ),
        Index("ActionOperation_status_updatedAt_idx", "status", "updatedAt"),
        Index("ActionOperation_proposalId_idx", "proposalId"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    ownerId: Mapped[str] = mapped_column("ownerId", String, nullable=False)
    operationKey: Mapped[str] = mapped_column("operationKey", String, nullable=False)
    proposalId: Mapped[str | None] = mapped_column("proposalId", String, nullable=True)
    actorId: Mapped[str] = mapped_column("actorId", String, nullable=False)
    channel: Mapped[str] = mapped_column(String, nullable=False)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    destinationKey: Mapped[str] = mapped_column("destinationKey", String, nullable=False)
    payloadHash: Mapped[str] = mapped_column("payloadHash", String, nullable=False)
    resourceVersion: Mapped[str | None] = mapped_column("resourceVersion", String, nullable=True)
    status: Mapped[str] = mapped_column(String, default="reserved", nullable=False)
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    providerReceiptId: Mapped[str | None] = mapped_column(
        "providerReceiptId", String, nullable=True
    )
    providerReceiptJson: Mapped[dict[str, Any] | None] = mapped_column(
        "providerReceiptJson", JSONB, nullable=True
    )
    reconcileCursor: Mapped[str | None] = mapped_column("reconcileCursor", String, nullable=True)
    errorCode: Mapped[str | None] = mapped_column("errorCode", String, nullable=True)
    expiresAt: Mapped[datetime | None] = mapped_column(
        "expiresAt", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )
    completedAt: Mapped[datetime | None] = mapped_column(
        "completedAt", DateTime(timezone=True), nullable=True
    )


class DurableTaskRun(Base):
    """PostgreSQL source of truth for resumable, fenced background workflows."""

    __tablename__ = "DurableTaskRun"
    __table_args__ = (
        CheckConstraint(
            "status IN ('queued','running','paused','completed','failed',"
            "'cancelled','partial','superseded')",
            name="DurableTaskRun_status_check",
        ),
        Index(
            "DurableTaskRun_tenant_owner_session_created_idx",
            "tenantId",
            "ownerId",
            "sessionId",
            "createdAt",
        ),
        Index(
            "DurableTaskRun_status_enqueue_lease_idx",
            "status",
            "enqueueConfirmedAt",
            "leaseExpiresAt",
        ),
        Index("DurableTaskRun_parentRunId_idx", "parentRunId"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    ownerId: Mapped[str] = mapped_column("ownerId", String, nullable=False)
    sessionId: Mapped[str | None] = mapped_column("sessionId", String, nullable=True)
    conversationId: Mapped[str | None] = mapped_column("conversationId", String, nullable=True)
    agentId: Mapped[str | None] = mapped_column("agentId", String, nullable=True)
    parentRunId: Mapped[str | None] = mapped_column(
        "parentRunId",
        String,
        ForeignKey("DurableTaskRun.id", ondelete="SET NULL"),
        nullable=True,
    )
    retryOfId: Mapped[str | None] = mapped_column("retryOfId", String, nullable=True)
    originRevision: Mapped[int | None] = mapped_column("originRevision", Integer, nullable=True)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    title: Mapped[str] = mapped_column(String, nullable=False)
    objectiveJson: Mapped[dict[str, Any] | None] = mapped_column(
        "objectiveJson", JSONB, nullable=True
    )
    policyJson: Mapped[dict[str, Any] | None] = mapped_column("policyJson", JSONB, nullable=True)
    idempotencyKey: Mapped[str | None] = mapped_column("idempotencyKey", String, nullable=True)
    status: Mapped[str] = mapped_column(String, default="queued", nullable=False)
    phase: Mapped[str | None] = mapped_column(String, nullable=True)
    revision: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    attempt: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    maxAttempts: Mapped[int] = mapped_column("maxAttempts", Integer, default=3, nullable=False)
    fenceToken: Mapped[int] = mapped_column("fenceToken", BigInteger, default=0, nullable=False)
    leaseOwner: Mapped[str | None] = mapped_column("leaseOwner", String, nullable=True)
    leaseExpiresAt: Mapped[datetime | None] = mapped_column(
        "leaseExpiresAt", DateTime(timezone=True), nullable=True
    )
    heartbeatAt: Mapped[datetime | None] = mapped_column(
        "heartbeatAt", DateTime(timezone=True), nullable=True
    )
    startedAt: Mapped[datetime | None] = mapped_column(
        "startedAt", DateTime(timezone=True), nullable=True
    )
    finishedAt: Mapped[datetime | None] = mapped_column(
        "finishedAt", DateTime(timezone=True), nullable=True
    )
    cancelRequestedAt: Mapped[datetime | None] = mapped_column(
        "cancelRequestedAt", DateTime(timezone=True), nullable=True
    )
    filtersJson: Mapped[dict[str, Any] | None] = mapped_column("filtersJson", JSONB, nullable=True)
    prohibitionsJson: Mapped[Any | None] = mapped_column("prohibitionsJson", JSONB, nullable=True)
    countersJson: Mapped[dict[str, Any] | None] = mapped_column(
        "countersJson", JSONB, nullable=True
    )
    resultRef: Mapped[str | None] = mapped_column("resultRef", String, nullable=True)
    lastVerifiedArtifactId: Mapped[str | None] = mapped_column(
        "lastVerifiedArtifactId", String, nullable=True
    )
    lastVerifiedAt: Mapped[datetime | None] = mapped_column(
        "lastVerifiedAt", DateTime(timezone=True), nullable=True
    )
    lastCheckpointJson: Mapped[dict[str, Any] | None] = mapped_column(
        "lastCheckpointJson", JSONB, nullable=True
    )
    errorCode: Mapped[str | None] = mapped_column("errorCode", String, nullable=True)
    errorMessage: Mapped[str | None] = mapped_column("errorMessage", Text, nullable=True)
    errorSummary: Mapped[str | None] = mapped_column("errorSummary", Text, nullable=True)
    goalVersion: Mapped[int] = mapped_column("goalVersion", Integer, default=1, nullable=False)
    planRevision: Mapped[int] = mapped_column("planRevision", Integer, default=1, nullable=False)
    originalRequestRef: Mapped[str | None] = mapped_column(
        "originalRequestRef", String, nullable=True
    )
    tagsJson: Mapped[list[str]] = mapped_column("tagsJson", JSONB, default=list, nullable=False)
    aliasesJson: Mapped[list[str]] = mapped_column(
        "aliasesJson", JSONB, default=list, nullable=False
    )
    graphVersion: Mapped[str | None] = mapped_column("graphVersion", String, nullable=True)
    checkpointVersion: Mapped[int] = mapped_column(
        "checkpointVersion", Integer, default=0, nullable=False
    )
    nextRetryAt: Mapped[datetime | None] = mapped_column(
        "nextRetryAt", DateTime(timezone=True), nullable=True
    )
    remainingBudgetJson: Mapped[dict[str, Any] | None] = mapped_column(
        "remainingBudgetJson", JSONB, nullable=True
    )
    cumulativeUsageJson: Mapped[dict[str, Any] | None] = mapped_column(
        "cumulativeUsageJson", JSONB, nullable=True
    )
    enqueueConfirmedAt: Mapped[datetime | None] = mapped_column(
        "enqueueConfirmedAt", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )

    steps: Mapped[list[DurableTaskStep]] = relationship(
        back_populates="run", cascade="all, delete-orphan"
    )


class DurableTaskStep(Base):
    """DAG step node belonging to a `DurableTaskRun` with monotonic fencing."""

    __tablename__ = "DurableTaskStep"
    __table_args__ = (
        UniqueConstraint("runId", "stepKey", name="DurableTaskStep_runId_stepKey_key"),
        CheckConstraint(
            "status IN ('pending','queued','running','completed','failed',"
            "'skipped','cancelled','unknown')",
            name="DurableTaskStep_status_check",
        ),
        Index("DurableTaskStep_runId_status_idx", "runId", "status"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    runId: Mapped[str] = mapped_column(
        "runId",
        String,
        ForeignKey("DurableTaskRun.id", ondelete="CASCADE"),
        nullable=False,
    )
    stepKey: Mapped[str] = mapped_column("stepKey", String, nullable=False)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    dependsOnJson: Mapped[list[str]] = mapped_column(
        "dependsOnJson", JSONB, default=list, nullable=False
    )
    status: Mapped[str] = mapped_column(String, default="pending", nullable=False)
    attempt: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    maxAttempts: Mapped[int] = mapped_column("maxAttempts", Integer, default=3, nullable=False)
    fenceToken: Mapped[int] = mapped_column("fenceToken", BigInteger, default=0, nullable=False)
    leaseOwner: Mapped[str | None] = mapped_column("leaseOwner", String, nullable=True)
    leaseExpiresAt: Mapped[datetime | None] = mapped_column(
        "leaseExpiresAt", DateTime(timezone=True), nullable=True
    )
    idempotencyKey: Mapped[str | None] = mapped_column("idempotencyKey", String, nullable=True)
    isSideEffect: Mapped[bool] = mapped_column(
        "isSideEffect", Boolean, default=False, nullable=False
    )
    inputJson: Mapped[dict[str, Any] | None] = mapped_column("inputJson", JSONB, nullable=True)
    outputJson: Mapped[dict[str, Any] | None] = mapped_column("outputJson", JSONB, nullable=True)
    checkpointJson: Mapped[dict[str, Any] | None] = mapped_column(
        "checkpointJson", JSONB, nullable=True
    )
    errorCode: Mapped[str | None] = mapped_column("errorCode", String, nullable=True)
    startedAt: Mapped[datetime | None] = mapped_column(
        "startedAt", DateTime(timezone=True), nullable=True
    )
    completedAt: Mapped[datetime | None] = mapped_column(
        "completedAt", DateTime(timezone=True), nullable=True
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )

    run: Mapped[DurableTaskRun] = relationship(back_populates="steps")


class JarvisDecisionEvent(Base):
    """Prompt-free decision intelligence telemetry (no user message text)."""

    __tablename__ = "JarvisDecisionEvent"
    __table_args__ = (
        Index("JarvisDecisionEvent_tenant_owner_created_idx", "tenantId", "ownerId", "createdAt"),
        Index("JarvisDecisionEvent_runId_idx", "runId"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    ownerId: Mapped[str] = mapped_column("ownerId", String, nullable=False)
    runId: Mapped[str | None] = mapped_column("runId", String, nullable=True)
    purpose: Mapped[str] = mapped_column(String, nullable=False)
    provider: Mapped[str] = mapped_column(String, nullable=False)
    model: Mapped[str] = mapped_column(String, nullable=False)
    latencyMs: Mapped[int | None] = mapped_column("latencyMs", Integer, nullable=True)
    confidence: Mapped[float | None] = mapped_column("confidence", Float, nullable=True)
    selectedAgent: Mapped[str | None] = mapped_column("selectedAgent", String, nullable=True)
    fallbackReason: Mapped[str | None] = mapped_column("fallbackReason", String, nullable=True)
    cacheHit: Mapped[bool] = mapped_column("cacheHit", Boolean, default=False, nullable=False)
    shadowDisagreement: Mapped[bool] = mapped_column(
        "shadowDisagreement", Boolean, default=False, nullable=False
    )
    inputTokens: Mapped[int | None] = mapped_column("inputTokens", Integer, nullable=True)
    outputTokens: Mapped[int | None] = mapped_column("outputTokens", Integer, nullable=True)
    status: Mapped[str] = mapped_column(String, default="ok", nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class LlmUsageEvent(Base):
    """Prompt-free per-call LLM telemetry comparing estimated vs reported usage.

    Security invariant: MUST NEVER include prompt, message, or completion text columns.
    """

    __tablename__ = "LlmUsageEvent"
    __table_args__ = (
        Index("LlmUsageEvent_tenant_owner_created_idx", "tenantId", "ownerId", "createdAt"),
        Index("LlmUsageEvent_taskRunId_idx", "taskRunId"),
        Index("LlmUsageEvent_runId_idx", "runId"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    ownerId: Mapped[str] = mapped_column("ownerId", String, nullable=False)
    taskRunId: Mapped[str | None] = mapped_column("taskRunId", String, nullable=True)
    runId: Mapped[str | None] = mapped_column("runId", String, nullable=True)
    surface: Mapped[str] = mapped_column(String, default="chat", nullable=False)
    provider: Mapped[str] = mapped_column(String, nullable=False)
    model: Mapped[str] = mapped_column(String, nullable=False)
    promptTokensEst: Mapped[int | None] = mapped_column("promptTokensEst", Integer, nullable=True)
    promptTokensActual: Mapped[int | None] = mapped_column(
        "promptTokensActual", Integer, nullable=True
    )
    completionTokensActual: Mapped[int | None] = mapped_column(
        "completionTokensActual", Integer, nullable=True
    )
    costMicrosEst: Mapped[int | None] = mapped_column("costMicrosEst", Integer, nullable=True)
    costMicrosActual: Mapped[int | None] = mapped_column("costMicrosActual", Integer, nullable=True)
    costUsdEstimate: Mapped[float | None] = mapped_column("costUsdEstimate", Float, nullable=True)
    droppedHistoryCount: Mapped[int] = mapped_column(
        "droppedHistoryCount", Integer, default=0, nullable=False
    )
    droppedToolCount: Mapped[int] = mapped_column(
        "droppedToolCount", Integer, default=0, nullable=False
    )
    latencyMs: Mapped[int | None] = mapped_column("latencyMs", Integer, nullable=True)
    rateLimitReason: Mapped[str | None] = mapped_column("rateLimitReason", String, nullable=True)
    status: Mapped[str] = mapped_column(String, default="ok", nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class JarvisEventJournal(Base):
    """Scoped monotonic event journal powering replayable Last-Event-ID SSE streams."""

    __tablename__ = "JarvisEventJournal"
    __table_args__ = (
        Index("JarvisEventJournal_scope_seq_idx", "tenantId", "ownerId", "seq"),
        Index("JarvisEventJournal_scope_run_seq_idx", "tenantId", "ownerId", "runId", "seq"),
        Index("JarvisEventJournal_occurredAt_idx", "occurredAt"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    seq: Mapped[int] = mapped_column(
        BigInteger, server_default=FetchedValue(), unique=True, nullable=False
    )
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    ownerId: Mapped[str] = mapped_column("ownerId", String, nullable=False)
    runId: Mapped[str | None] = mapped_column("runId", String, nullable=True)
    taskId: Mapped[str | None] = mapped_column("taskId", String, nullable=True)
    conversationId: Mapped[str | None] = mapped_column("conversationId", String, nullable=True)
    eventType: Mapped[str] = mapped_column("eventType", String, nullable=False)
    payloadJson: Mapped[dict[str, Any]] = mapped_column(
        "payloadJson", JSONB, default=dict, nullable=False
    )
    occurredAt: Mapped[datetime] = mapped_column(
        "occurredAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class JarvisOutboxEvent(Base):
    """Transactional outbox ensuring ARQ task enqueue never drops or duplicates."""

    __tablename__ = "JarvisOutboxEvent"
    __table_args__ = (
        Index("JarvisOutboxEvent_status_available_idx", "status", "availableAt"),
        Index("JarvisOutboxEvent_scope_agg_idx", "tenantId", "ownerId", "aggregateId"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    ownerId: Mapped[str] = mapped_column("ownerId", String, nullable=False)
    aggregateType: Mapped[str] = mapped_column("aggregateType", String, nullable=False)
    aggregateId: Mapped[str] = mapped_column("aggregateId", String, nullable=False)
    jobName: Mapped[str] = mapped_column("jobName", String, nullable=False)
    payloadJson: Mapped[dict[str, Any]] = mapped_column(
        "payloadJson", JSONB, default=dict, nullable=False
    )
    idempotencyKey: Mapped[str] = mapped_column(
        "idempotencyKey", String, unique=True, nullable=False
    )
    status: Mapped[str] = mapped_column(String, default="pending", nullable=False)
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    availableAt: Mapped[datetime] = mapped_column(
        "availableAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    claimedBy: Mapped[str | None] = mapped_column("claimedBy", String, nullable=True)
    leaseExpiresAt: Mapped[datetime | None] = mapped_column(
        "leaseExpiresAt", DateTime(timezone=True), nullable=True
    )
    lastError: Mapped[str | None] = mapped_column("lastError", Text, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    processedAt: Mapped[datetime | None] = mapped_column(
        "processedAt", DateTime(timezone=True), nullable=True
    )


class JarvisEvidenceRecord(Base):
    """Immutable server-owned source proofs linked to run outputs and leads."""

    __tablename__ = "JarvisEvidenceRecord"
    __table_args__ = (
        Index("JarvisEvidenceRecord_scope_run_idx", "tenantId", "ownerId", "runId"),
        Index("JarvisEvidenceRecord_expiresAt_idx", "expiresAt"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    ownerId: Mapped[str] = mapped_column("ownerId", String, nullable=False)
    runId: Mapped[str] = mapped_column("runId", String, nullable=False)
    taskId: Mapped[str | None] = mapped_column("taskId", String, nullable=True)
    toolCallId: Mapped[str | None] = mapped_column("toolCallId", String, nullable=True)
    provider: Mapped[str | None] = mapped_column(String, nullable=True)
    sourceKind: Mapped[str] = mapped_column("sourceKind", String, nullable=False)
    sourceTitle: Mapped[str] = mapped_column("sourceTitle", String, nullable=False)
    sourceUrl: Mapped[str | None] = mapped_column("sourceUrl", Text, nullable=True)
    observedAt: Mapped[datetime] = mapped_column(
        "observedAt", DateTime(timezone=True), nullable=False
    )
    excerpt: Mapped[str | None] = mapped_column(Text, nullable=True)
    fieldIdsJson: Mapped[list[str]] = mapped_column(
        "fieldIdsJson", JSONB, default=list, nullable=False
    )
    contentHash: Mapped[str] = mapped_column("contentHash", String, nullable=False)
    expiresAt: Mapped[datetime | None] = mapped_column(
        "expiresAt", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class JarvisAgentConfig(Base):
    """Scoped specialist or custom agent configuration bounded by owner permissions."""

    __tablename__ = "JarvisAgentConfig"
    __table_args__ = (
        UniqueConstraint("tenantId", "ownerId", "slug", name="JarvisAgentConfig_scope_slug_key"),
        Index("JarvisAgentConfig_scope_enabled_idx", "tenantId", "ownerId", "isEnabled"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    ownerId: Mapped[str] = mapped_column("ownerId", String, nullable=False)
    slug: Mapped[str] = mapped_column(String, nullable=False)
    name: Mapped[str] = mapped_column(String, nullable=False)
    purpose: Mapped[str] = mapped_column(Text, nullable=False)
    instructions: Mapped[str] = mapped_column(Text, default="", nullable=False)
    allowedCapabilitiesJson: Mapped[list[str]] = mapped_column(
        "allowedCapabilitiesJson", JSONB, default=list, nullable=False
    )
    memoryScope: Mapped[str] = mapped_column(
        "memoryScope", String, default="owner_shared", nullable=False
    )
    preferredModelMode: Mapped[str] = mapped_column(
        "preferredModelMode", String, default="auto", nullable=False
    )
    browserProfileId: Mapped[str | None] = mapped_column("browserProfileId", String, nullable=True)
    scheduleRef: Mapped[str | None] = mapped_column("scheduleRef", String, nullable=True)
    isEnabled: Mapped[bool] = mapped_column("isEnabled", Boolean, default=True, nullable=False)
    isBuiltin: Mapped[bool] = mapped_column("isBuiltin", Boolean, default=False, nullable=False)
    version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class RoutineOccurrence(Base):
    """Unique per-schedule occurrence dedupe ledger for durable cron routines."""

    __tablename__ = "RoutineOccurrence"
    __table_args__ = (
        Index(
            "RoutineOccurrence_scope_sched_idx",
            "tenantId",
            "ownerId",
            "scheduleId",
            "scheduledForUtc",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column("tenantId", String, nullable=False)
    ownerId: Mapped[str] = mapped_column("ownerId", String, nullable=False)
    scheduleId: Mapped[str] = mapped_column("scheduleId", String, nullable=False)
    occurrenceKey: Mapped[str] = mapped_column("occurrenceKey", String, unique=True, nullable=False)
    scheduledForUtc: Mapped[datetime] = mapped_column(
        "scheduledForUtc", DateTime(timezone=True), nullable=False
    )
    status: Mapped[str] = mapped_column(String, default="pending", nullable=False)
    runId: Mapped[str | None] = mapped_column("runId", String, nullable=True)
    errorCode: Mapped[str | None] = mapped_column("errorCode", String, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    finishedAt: Mapped[datetime | None] = mapped_column(
        "finishedAt", DateTime(timezone=True), nullable=True
    )
