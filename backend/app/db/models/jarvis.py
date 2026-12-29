"""
File: jarvis.py
Description: SQLAlchemy ORM models for JARVIS Brain, Chat, Proposals, Settings,
             Browser Automation, and Knowledge Base (single-user).

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    Enum,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    event,
    inspect,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.models.base import (
    Base,
    VectorType,
    current_owner_id,
    current_tenant_id,
    new_id,
    utc_now,
)

_SCOPED_NON_QUARANTINED = text(
    '"tenantId" IS NOT NULL AND "ownerId" IS NOT NULL AND "quarantineReason" IS NULL'
)


class PersonaConfig(Base):
    """PersonaConfig table (`PersonaConfig`)."""

    __tablename__ = "PersonaConfig"
    __table_args__ = (
        Index("PersonaConfig_isActive_idx", "isActive"),
        Index(
            "PersonaConfig_tenant_owner_version_key",
            "tenantId",
            "ownerId",
            "version",
            unique=True,
            postgresql_where=_SCOPED_NON_QUARANTINED,
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    systemPrompt: Mapped[str] = mapped_column("systemPrompt", Text, nullable=False)
    changeSummary: Mapped[str] = mapped_column("changeSummary", Text, nullable=False)
    isActive: Mapped[bool] = mapped_column("isActive", Boolean, default=True, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class KnowledgeEmbedding(Base):
    """KnowledgeEmbedding table (`KnowledgeEmbedding`, locked 768d pgvector)."""

    __tablename__ = "KnowledgeEmbedding"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    ownerId: Mapped[str] = mapped_column("ownerId", String, default="default", nullable=False)
    tenantId: Mapped[str] = mapped_column("tenantId", String, default="default", nullable=False)
    title: Mapped[str | None] = mapped_column(String, nullable=True)
    autoTitle: Mapped[str | None] = mapped_column("autoTitle", String, nullable=True)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    category: Mapped[str] = mapped_column(String, nullable=False)
    kind: Mapped[str] = mapped_column(
        Enum("fact", "preference", "goal", "state", name="MemoryKind", create_type=False),
        default="fact",
        nullable=False,
    )
    factType: Mapped[str] = mapped_column("factType", String, default="fact", nullable=False)
    status: Mapped[str] = mapped_column("status", String, default="confirmed", nullable=False)
    subjectKey: Mapped[str | None] = mapped_column("subjectKey", String, nullable=True)
    confidence: Mapped[float | None] = mapped_column("confidence", Float, nullable=True)
    effectiveDate: Mapped[datetime | None] = mapped_column(
        "effectiveDate", DateTime(timezone=True), nullable=True
    )
    sourceMessageId: Mapped[str | None] = mapped_column("sourceMessageId", String, nullable=True)
    sourceSeq: Mapped[int | None] = mapped_column("sourceSeq", BigInteger, nullable=True)
    evidenceQuote: Mapped[str | None] = mapped_column("evidenceQuote", Text, nullable=True)
    expiresAt: Mapped[datetime | None] = mapped_column(
        "expiresAt", DateTime(timezone=True), nullable=True
    )
    entityKey: Mapped[str | None] = mapped_column("entityKey", String, nullable=True)
    sourceType: Mapped[str] = mapped_column("sourceType", String, default="chat", nullable=False)
    sourceRef: Mapped[str | None] = mapped_column("sourceRef", String, nullable=True)
    b2ObjectKey: Mapped[str | None] = mapped_column("b2ObjectKey", String, nullable=True)
    embeddingVersion: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    embeddingError: Mapped[str | None] = mapped_column(Text)
    embeddingAttempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    embeddingRetryAt: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ingestStatus: Mapped[str] = mapped_column(
        "ingestStatus", String, default="ready", nullable=False
    )
    domain: Mapped[str | None] = mapped_column("domain", String, nullable=True)
    canonicalKey: Mapped[str | None] = mapped_column("canonicalKey", String, nullable=True)
    normalizedValue: Mapped[str | None] = mapped_column("normalizedValue", Text, nullable=True)
    supersedesId: Mapped[str | None] = mapped_column("supersedesId", String, nullable=True)
    evidenceRef: Mapped[str | None] = mapped_column("evidenceRef", String, nullable=True)
    sensitivity: Mapped[str] = mapped_column(
        "sensitivity", String, default="normal", nullable=False
    )
    visibility: Mapped[str] = mapped_column("visibility", String, default="private", nullable=False)
    isPublic: Mapped[bool] = mapped_column("isPublic", Boolean, default=False, nullable=False)
    embeddingModel: Mapped[str] = mapped_column(
        "embeddingModel", String, default="gemini-embedding-2", nullable=False
    )
    dimensions: Mapped[int] = mapped_column(Integer, default=768, nullable=False)
    isActive: Mapped[bool] = mapped_column("isActive", Boolean, default=True, nullable=False)
    supersededById: Mapped[str | None] = mapped_column("supersededById", String, nullable=True)
    embedding: Mapped[list[float] | None] = mapped_column(VectorType(768), nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


@event.listens_for(KnowledgeEmbedding, "before_insert")
@event.listens_for(KnowledgeEmbedding, "before_update")
def _track_embedding(mapper: Any, connection: Any, row: KnowledgeEmbedding) -> None:
    state = inspect(row)
    if row.isActive is False or row.ingestStatus == "forgotten":
        return
    if row.embedding is not None and (state.pending or state.attrs.embedding.history.has_changes()):
        row.embeddingVersion = 2
        row.embeddingError = None
        row.embeddingRetryAt = None
        row.embeddingAttempts = 0
        row.ingestStatus = "ready"
    elif row.embedding is None and row.ingestStatus in (None, "ready", "embedding_failed"):
        row.ingestStatus = "embedding_failed"
        row.embeddingError = row.embeddingError or "No vector returned. Retry pending."


class MemoryTombstone(Base):
    """Durable deletion tombstones preventing late workers from resurrecting forgotten facts."""

    __tablename__ = "MemoryTombstone"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    ownerId: Mapped[str] = mapped_column("ownerId", String, default="default", nullable=False)
    tenantId: Mapped[str] = mapped_column("tenantId", String, default="default", nullable=False)
    scope: Mapped[str] = mapped_column(String, nullable=False)
    targetKey: Mapped[str] = mapped_column("targetKey", String, nullable=False)
    deletedBefore: Mapped[datetime] = mapped_column(
        "deletedBefore", DateTime(timezone=True), default=utc_now, nullable=False
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class JarvisChatSession(Base):
    """JarvisChatSession table (`JarvisChatSession`)."""

    __tablename__ = "JarvisChatSession"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    ownerId: Mapped[str] = mapped_column("ownerId", String, default="default", nullable=False)
    tenantId: Mapped[str] = mapped_column("tenantId", String, default="default", nullable=False)
    title: Mapped[str] = mapped_column(String, default="New Chat", nullable=False)
    agentId: Mapped[str] = mapped_column("agentId", String, default="auto", nullable=False)
    pinned: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    archived: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    isTemporary: Mapped[bool] = mapped_column("isTemporary", Boolean, default=False, nullable=False)
    memoryEnabled: Mapped[bool] = mapped_column(
        "memoryEnabled", Boolean, default=True, nullable=False
    )
    summaryText: Mapped[str | None] = mapped_column("summaryText", Text, nullable=True)
    summaryUpToCreatedAt: Mapped[datetime | None] = mapped_column(
        "summaryUpToCreatedAt", DateTime(timezone=True), nullable=True
    )
    contextJson: Mapped[dict[str, Any] | None] = mapped_column("contextJson", JSONB, nullable=True)
    listeningStateJson: Mapped[dict[str, Any] | None] = mapped_column(
        "listeningStateJson", JSONB, nullable=True
    )
    activeTaskRunId: Mapped[str | None] = mapped_column(
        "activeTaskRunId",
        String,
        ForeignKey("DurableTaskRun.id", ondelete="SET NULL"),
        nullable=True,
    )
    lastMessageAt: Mapped[datetime] = mapped_column(
        "lastMessageAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class JarvisMessage(Base):
    """JarvisMessage table (`JarvisMessage`)."""

    __tablename__ = "JarvisMessage"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default=current_tenant_id, nullable=False
    )
    ownerId: Mapped[str] = mapped_column(
        "ownerId", String, default=current_owner_id, nullable=False
    )
    sessionId: Mapped[str | None] = mapped_column(
        "sessionId",
        String,
        ForeignKey("JarvisChatSession.id", ondelete="CASCADE"),
        nullable=True,
    )
    role: Mapped[str] = mapped_column(String, nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    metadataJson: Mapped[dict[str, Any] | None] = mapped_column("metadata", JSONB, nullable=True)
    clientTurnId: Mapped[str | None] = mapped_column("clientTurnId", String, nullable=True)
    memoryStatus: Mapped[str | None] = mapped_column("memoryStatus", String, nullable=True)
    memoryReceiptJson: Mapped[dict[str, Any] | None] = mapped_column(
        "memoryReceiptJson", JSONB, nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class ConversationSummary(Base):
    """Source-linked rolling conversation compaction cache (AF-12)."""

    __tablename__ = "ConversationSummary"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str] = mapped_column(
        "tenantId", String, default=current_tenant_id, nullable=False
    )
    ownerId: Mapped[str] = mapped_column(
        "ownerId", String, default=current_owner_id, nullable=False
    )
    sessionId: Mapped[str] = mapped_column("sessionId", String, nullable=False)
    projectTag: Mapped[str | None] = mapped_column("projectTag", String, nullable=True)
    version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    coveredStartSeq: Mapped[int] = mapped_column("coveredStartSeq", Integer, default=0)
    coveredEndSeq: Mapped[int] = mapped_column("coveredEndSeq", Integer, default=0)
    coveredStartMsgId: Mapped[str | None] = mapped_column(
        "coveredStartMsgId", String, nullable=True
    )
    coveredEndMsgId: Mapped[str | None] = mapped_column("coveredEndMsgId", String, nullable=True)
    coveredMessageIdsJson: Mapped[list[str]] = mapped_column(
        "coveredMessageIdsJson", JSONB, default=list, nullable=False
    )
    summaryText: Mapped[str] = mapped_column("summaryText", Text, nullable=False)
    decisionsJson: Mapped[list[str]] = mapped_column(
        "decisionsJson", JSONB, default=list, nullable=False
    )
    constraintsJson: Mapped[list[str]] = mapped_column(
        "constraintsJson", JSONB, default=list, nullable=False
    )
    correctionsJson: Mapped[list[str]] = mapped_column(
        "correctionsJson", JSONB, default=list, nullable=False
    )
    openQuestionsJson: Mapped[list[str]] = mapped_column(
        "openQuestionsJson", JSONB, default=list, nullable=False
    )
    entitiesJson: Mapped[list[str]] = mapped_column(
        "entitiesJson", JSONB, default=list, nullable=False
    )
    taskIdsJson: Mapped[list[str]] = mapped_column(
        "taskIdsJson", JSONB, default=list, nullable=False
    )
    artifactIdsJson: Mapped[list[str]] = mapped_column(
        "artifactIdsJson", JSONB, default=list, nullable=False
    )
    sourceHash: Mapped[str] = mapped_column("sourceHash", String, nullable=False)
    supersededById: Mapped[str | None] = mapped_column("supersededById", String, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )


class JarvisExecutionRun(Base):
    """Persisted Neural Core execution run across chat, skills, schedules, browser, and vault."""

    __tablename__ = "JarvisExecutionRun"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    ownerId: Mapped[str] = mapped_column("ownerId", String, default="default", nullable=False)
    tenantId: Mapped[str] = mapped_column("tenantId", String, default="default", nullable=False)
    sessionId: Mapped[str | None] = mapped_column("sessionId", String, nullable=True)
    triggerType: Mapped[str] = mapped_column("triggerType", String, nullable=False)
    triggerRefId: Mapped[str | None] = mapped_column("triggerRefId", String, nullable=True)
    title: Mapped[str] = mapped_column(String, nullable=False)
    status: Mapped[str] = mapped_column(String, default="running", nullable=False)
    activeRegion: Mapped[str | None] = mapped_column("activeRegion", String, nullable=True)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    latencyMs: Mapped[int | None] = mapped_column("latencyMs", Integer, nullable=True)
    startedAt: Mapped[datetime] = mapped_column(
        "startedAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    endedAt: Mapped[datetime | None] = mapped_column(
        "endedAt", DateTime(timezone=True), nullable=True
    )

    events: Mapped[list[JarvisToolCallEvent]] = relationship(
        back_populates="run", cascade="all, delete-orphan"
    )


class JarvisToolCallEvent(Base):
    """Individual Neural Core step / tool call event streamed over SSE."""

    __tablename__ = "JarvisToolCallEvent"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    runId: Mapped[str] = mapped_column(
        "runId", ForeignKey("JarvisExecutionRun.id", ondelete="CASCADE"), nullable=False
    )
    sequence: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    eventType: Mapped[str] = mapped_column("eventType", String, nullable=False)
    regionId: Mapped[str] = mapped_column("regionId", String, nullable=False)
    toolId: Mapped[str | None] = mapped_column("toolId", String, nullable=True)
    toolName: Mapped[str | None] = mapped_column("toolName", String, nullable=True)
    orbitId: Mapped[str | None] = mapped_column("orbitId", String, nullable=True)
    status: Mapped[str] = mapped_column(String, default="ok", nullable=False)
    summary: Mapped[str] = mapped_column(String, nullable=False)
    payloadJson: Mapped[dict[str, Any] | None] = mapped_column("payloadJson", JSONB, nullable=True)
    latencyMs: Mapped[int | None] = mapped_column("latencyMs", Integer, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )

    run: Mapped[JarvisExecutionRun] = relationship(back_populates="events")


class JarvisProposal(Base):
    """JarvisProposal table (`JarvisProposal`)."""

    __tablename__ = "JarvisProposal"
    __table_args__ = (
        Index(
            "JarvisProposal_tenant_owner_operationKey_key",
            "tenantId",
            "ownerId",
            "operationKey",
            unique=True,
            postgresql_where=text('"operationKey" IS NOT NULL'),
        ),
        Index(
            "JarvisProposal_destinationKey_idx",
            "tenantId",
            "ownerId",
            "destinationKey",
        ),
        Index(
            "JarvisProposal_sessionId_idx",
            "tenantId",
            "ownerId",
            "sessionId",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    ownerId: Mapped[str] = mapped_column("ownerId", String, default="default", nullable=False)
    tenantId: Mapped[str] = mapped_column("tenantId", String, default="default", nullable=False)
    actorId: Mapped[str | None] = mapped_column("actorId", String, nullable=True)
    sessionId: Mapped[str | None] = mapped_column("sessionId", String, nullable=True)
    destinationKey: Mapped[str | None] = mapped_column("destinationKey", String, nullable=True)
    operationKey: Mapped[str | None] = mapped_column("operationKey", String, nullable=True)
    resourceVersion: Mapped[str | None] = mapped_column("resourceVersion", String, nullable=True)
    revision: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    invalidatedReason: Mapped[str | None] = mapped_column(
        "invalidatedReason", String, nullable=True
    )
    approvedAt: Mapped[datetime | None] = mapped_column(
        "approvedAt", DateTime(timezone=True), nullable=True
    )
    decidedBy: Mapped[str | None] = mapped_column("decidedBy", String, nullable=True)
    source: Mapped[str] = mapped_column(String, nullable=False)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    summary: Mapped[str] = mapped_column(Text, nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    originalPayload: Mapped[dict[str, Any] | None] = mapped_column(
        "originalPayload", JSONB, nullable=True
    )
    draftJson: Mapped[dict[str, Any] | None] = mapped_column("draftJson", JSONB, nullable=True)
    payloadHash: Mapped[str] = mapped_column("payloadHash", String, nullable=False)
    executionReceipt: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    status: Mapped[str] = mapped_column(String, default="pending", nullable=False)
    expiresAt: Mapped[datetime] = mapped_column(
        "expiresAt", DateTime(timezone=True), nullable=False
    )
    resolvedAt: Mapped[datetime | None] = mapped_column(
        "resolvedAt", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class JarvisWorkflowThread(Base):
    """Server-issued LangGraph thread mapping. Clients never supply thread ids."""

    __tablename__ = "JarvisWorkflowThread"
    __table_args__ = (
        Index("JarvisWorkflowThread_proposal_idx", "tenantId", "ownerId", "proposalId"),
        Index("JarvisWorkflowThread_session_idx", "tenantId", "ownerId", "sessionId"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    threadId: Mapped[str] = mapped_column("threadId", String, unique=True, nullable=False)
    tenantId: Mapped[str] = mapped_column("tenantId", String, default="default", nullable=False)
    ownerId: Mapped[str] = mapped_column("ownerId", String, default="default", nullable=False)
    sessionId: Mapped[str | None] = mapped_column("sessionId", String, nullable=True)
    proposalId: Mapped[str] = mapped_column("proposalId", String, nullable=False)
    workflowVersion: Mapped[str] = mapped_column("workflowVersion", String, nullable=False)
    status: Mapped[str] = mapped_column(String, default="paused", nullable=False)
    decisionId: Mapped[str | None] = mapped_column("decisionId", String, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class JarvisSettings(Base):
    """Per-account JarvisSettings table (retains legacy `id='singleton'` compatibility)."""

    __tablename__ = "JarvisSettings"
    __table_args__ = (
        Index(
            "JarvisSettings_tenant_owner_key",
            "tenantId",
            "ownerId",
            unique=True,
            postgresql_where=_SCOPED_NON_QUARANTINED,
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default="singleton")
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    activeVoiceProvider: Mapped[str] = mapped_column(
        "activeVoiceProvider", String, default="edge", nullable=False
    )
    activeVoiceId: Mapped[str | None] = mapped_column("activeVoiceId", String, nullable=True)
    voiceCallAutoSend: Mapped[bool] = mapped_column(
        "voiceCallAutoSend", Boolean, default=True, nullable=False
    )
    modelPreferences: Mapped[dict[str, Any] | None] = mapped_column(
        "modelPreferences", JSONB, nullable=True
    )
    orchestrationMode: Mapped[str] = mapped_column(
        "orchestrationMode", String, default="auto", nullable=False
    )
    maxParallelAgents: Mapped[int] = mapped_column(
        "maxParallelAgents", Integer, default=4, nullable=False
    )
    ragTopK: Mapped[int] = mapped_column("ragTopK", Integer, default=4, nullable=False)
    murfMonthlyCharCap: Mapped[int] = mapped_column(
        "murfMonthlyCharCap", Integer, default=100000, nullable=False
    )
    reserveMurfForLiveCall: Mapped[bool] = mapped_column(
        "reserveMurfForLiveCall", Boolean, default=False, nullable=False
    )
    pairedEdgeVoiceId: Mapped[str] = mapped_column(
        "pairedEdgeVoiceId", String, default="en-IN-NeerjaNeural", nullable=False
    )
    systemJobStates: Mapped[dict[str, Any] | None] = mapped_column(
        "systemJobStates", JSONB, nullable=True
    )
    jobScoutConfig: Mapped[dict[str, Any] | None] = mapped_column(
        "jobScoutConfig", JSONB, nullable=True
    )
    preferredAddress: Mapped[str | None] = mapped_column("preferredAddress", String, nullable=True)
    assistantName: Mapped[str] = mapped_column(
        "assistantName", String, default="JARVIS", nullable=False
    )
    googleCalendarSyncId: Mapped[str | None] = mapped_column(
        "googleCalendarSyncId", String, nullable=True
    )
    googleConnectedEmail: Mapped[str | None] = mapped_column(
        "googleConnectedEmail", String, nullable=True
    )
    browserlessRegion: Mapped[str | None] = mapped_column(
        "browserlessRegion", String, default="lon"
    )
    browserSessionMinutes: Mapped[int | None] = mapped_column(
        "browserSessionMinutes", Integer, default=10
    )
    browserMonthlyUnitCap: Mapped[int | None] = mapped_column(
        "browserMonthlyUnitCap", Integer, default=15000
    )
    browserKillSwitch: Mapped[bool] = mapped_column(
        "browserKillSwitch", Boolean, default=False, nullable=False
    )
    browserProviderStrategy: Mapped[str] = mapped_column(
        "browserProviderStrategy", String, default="smart", nullable=False
    )
    browserLaunchDefault: Mapped[str] = mapped_column(
        "browserLaunchDefault", String, default="ask", nullable=False
    )
    placesAuthMode: Mapped[str | None] = mapped_column("placesAuthMode", String, default="api_key")
    googleCloudProjectId: Mapped[str | None] = mapped_column(
        "googleCloudProjectId", String, nullable=True
    )
    behaviorStyleTone: Mapped[str] = mapped_column(
        "behaviorStyleTone", String, default="efficient", nullable=False
    )
    behaviorWarmth: Mapped[str] = mapped_column(
        "behaviorWarmth", String, default="default", nullable=False
    )
    behaviorEnthusiasm: Mapped[str] = mapped_column(
        "behaviorEnthusiasm", String, default="default", nullable=False
    )
    behaviorEmoji: Mapped[str] = mapped_column(
        "behaviorEmoji", String, default="default", nullable=False
    )
    behaviorVisualAnswers: Mapped[str] = mapped_column(
        "behaviorVisualAnswers", String, default="default", nullable=False
    )
    behaviorHeadersLists: Mapped[str] = mapped_column(
        "behaviorHeadersLists", String, default="default", nullable=False
    )
    commandCenterLayoutJson: Mapped[dict[str, Any] | None] = mapped_column(
        "commandCenterLayoutJson", JSONB, nullable=True
    )
    dashboardTimezonesJson: Mapped[Any] = mapped_column(
        "dashboardTimezonesJson",
        JSONB,
        default=lambda: ["Asia/Kolkata", "UTC", "America/Los_Angeles"],
        nullable=False,
    )
    pinnedMicroAppsJson: Mapped[Any] = mapped_column(
        "pinnedMicroAppsJson", JSONB, default=list, nullable=False
    )
    vaultRouterEnabled: Mapped[bool] = mapped_column(
        "vaultRouterEnabled", Boolean, default=True, nullable=False
    )
    voiceEngineMode: Mapped[str] = mapped_column(
        "voiceEngineMode", String, default="classic", nullable=False
    )
    liveVoiceStandbySec: Mapped[int] = mapped_column(
        "liveVoiceStandbySec", Integer, default=25, nullable=False
    )
    runtimePreset: Mapped[str] = mapped_column(
        "runtimePreset", String, default="auto", nullable=False
    )
    wikiAutoCompileEnabled: Mapped[bool] = mapped_column(
        "wikiAutoCompileEnabled", Boolean, default=True, nullable=False
    )
    tier1FastReadsEnabled: Mapped[bool] = mapped_column(
        "tier1FastReadsEnabled", Boolean, default=True, nullable=False
    )
    llmRotationPolicy: Mapped[str] = mapped_column(
        "llmRotationPolicy", String, default="free_first_best", nullable=False
    )
    agentModelOverrides: Mapped[dict[str, Any] | None] = mapped_column(
        "agentModelOverrides", JSONB, nullable=True
    )
    gmailMonitorEnabled: Mapped[bool] = mapped_column(
        "gmailMonitorEnabled", Boolean, default=False, nullable=False
    )
    gmailPollMinutes: Mapped[int] = mapped_column(
        "gmailPollMinutes", Integer, default=15, nullable=False
    )
    requireApprovalForCrud: Mapped[bool] = mapped_column(
        "requireApprovalForCrud", Boolean, default=True, nullable=False
    )
    defaultBrowserProvider: Mapped[str] = mapped_column(
        "defaultBrowserProvider", String, default="ask", nullable=False
    )
    primaryTimezone: Mapped[str] = mapped_column(
        "primaryTimezone", String, default="Asia/Kolkata", nullable=False
    )
    quietHoursEnabled: Mapped[bool] = mapped_column(
        "quietHoursEnabled", Boolean, default=False, nullable=False
    )
    quietHoursStart: Mapped[str] = mapped_column(
        "quietHoursStart", String, default="22:00", nullable=False
    )
    quietHoursEnd: Mapped[str] = mapped_column(
        "quietHoursEnd", String, default="08:00", nullable=False
    )
    proactiveBriefingEnabled: Mapped[bool] = mapped_column(
        "proactiveBriefingEnabled", Boolean, default=True, nullable=False
    )
    proactiveBriefingTime: Mapped[str] = mapped_column(
        "proactiveBriefingTime", String, default="08:30", nullable=False
    )
    proactiveOverdueNudgeEnabled: Mapped[bool] = mapped_column(
        "proactiveOverdueNudgeEnabled", Boolean, default=True, nullable=False
    )
    proactiveJobFollowupEnabled: Mapped[bool] = mapped_column(
        "proactiveJobFollowupEnabled", Boolean, default=True, nullable=False
    )
    proactiveTelegramEnabled: Mapped[bool] = mapped_column(
        "proactiveTelegramEnabled", Boolean, default=False, nullable=False
    )
    skillLearningEnabled: Mapped[bool] = mapped_column(
        "skillLearningEnabled", Boolean, default=False, nullable=False
    )
    editableApprovalsEnabled: Mapped[bool] = mapped_column(
        "editableApprovalsEnabled", Boolean, default=True, nullable=False
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class BrowserSession(Base):
    """BrowserSession table (`BrowserSession`)."""

    __tablename__ = "BrowserSession"
    __table_args__ = (
        Index(
            "BrowserSession_tenant_owner_status_idx",
            "tenantId",
            "ownerId",
            "status",
            "startedAt",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    provider: Mapped[str] = mapped_column(String, nullable=False)
    providerUsed: Mapped[str | None] = mapped_column("provider_used", String, nullable=True)
    site: Mapped[str] = mapped_column(String, nullable=False)
    sourceUrl: Mapped[str | None] = mapped_column("sourceUrl", String, nullable=True)
    targetUrl: Mapped[str | None] = mapped_column("targetUrl", String, nullable=True)
    mode: Mapped[str | None] = mapped_column(String, nullable=True)
    sessionKind: Mapped[str] = mapped_column(
        "sessionKind", String, default="general", nullable=False
    )
    obsidianNotePath: Mapped[str | None] = mapped_column(
        "obsidian_note_path", String, nullable=True
    )
    executionMode: Mapped[str | None] = mapped_column("executionMode", String, default="cdp")
    externalSessionId: Mapped[str | None] = mapped_column(
        "externalSessionId", String, nullable=True
    )
    jobApplicationId: Mapped[str | None] = mapped_column("jobApplicationId", String, nullable=True)
    costMicros: Mapped[int | None] = mapped_column("costMicros", Integer, nullable=True)
    siteConnectionId: Mapped[str | None] = mapped_column("siteConnectionId", String, nullable=True)
    status: Mapped[str] = mapped_column(String, nullable=False)
    stage: Mapped[str | None] = mapped_column(String, nullable=True)
    profileName: Mapped[str | None] = mapped_column("profileName", String, nullable=True)
    planProposalId: Mapped[str | None] = mapped_column("planProposalId", String, nullable=True)
    submitProposalId: Mapped[str | None] = mapped_column("submitProposalId", String, nullable=True)
    lastScreenshotKey: Mapped[str | None] = mapped_column(
        "lastScreenshotKey", String, nullable=True
    )
    proofKey: Mapped[str | None] = mapped_column("proofKey", String, nullable=True)
    errorKind: Mapped[str | None] = mapped_column("errorKind", String, nullable=True)
    unitsEstimate: Mapped[int | None] = mapped_column("unitsEstimate", Integer, nullable=True)
    stepLogJson: Mapped[Any | None] = mapped_column("stepLogJson", JSONB, nullable=True)
    fieldSummaryJson: Mapped[Any | None] = mapped_column("fieldSummaryJson", JSONB, nullable=True)
    startedAt: Mapped[datetime] = mapped_column(
        "startedAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    endedAt: Mapped[datetime | None] = mapped_column(
        "endedAt", DateTime(timezone=True), nullable=True
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class BrowserSiteConfig(Base):
    """Account-scoped BrowserSiteConfig table (surrogate `id` PK replaces `site` PK)."""

    __tablename__ = "BrowserSiteConfig"
    __table_args__ = (
        Index(
            "BrowserSiteConfig_tenant_owner_site_key",
            "tenantId",
            "ownerId",
            "site",
            unique=True,
            postgresql_where=_SCOPED_NON_QUARANTINED,
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    site: Mapped[str] = mapped_column(String, nullable=False)
    mode: Mapped[str] = mapped_column(String, default="off", nullable=False)
    dailyCap: Mapped[int] = mapped_column("dailyCap", Integer, default=5, nullable=False)
    provider: Mapped[str] = mapped_column(String, default="browserless", nullable=False)
    profileName: Mapped[str | None] = mapped_column("profileName", String, nullable=True)
    riskAckAt: Mapped[datetime | None] = mapped_column(
        "riskAckAt", DateTime(timezone=True), nullable=True
    )
    autoPausedAt: Mapped[datetime | None] = mapped_column(
        "autoPausedAt", DateTime(timezone=True), nullable=True
    )
    autoPauseReason: Mapped[str | None] = mapped_column("autoPauseReason", String, nullable=True)
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class BrowserProviderConfig(Base):
    """BrowserProviderConfig table (`BrowserProviderConfig`)."""

    __tablename__ = "BrowserProviderConfig"
    __table_args__ = (
        Index("BrowserProviderConfig_provider_idx", "provider"),
        Index(
            "BrowserProviderConfig_tenant_owner_provider_key",
            "tenantId",
            "ownerId",
            "provider",
            unique=True,
            postgresql_where=_SCOPED_NON_QUARANTINED,
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    provider: Mapped[str] = mapped_column(String, nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    priority: Mapped[int] = mapped_column(Integer, default=100, nullable=False)
    monthlyBudgetMicros: Mapped[int] = mapped_column(
        "monthlyBudgetMicros", Integer, default=5000000, nullable=False
    )
    spentMicros: Mapped[int] = mapped_column("spentMicros", Integer, default=0, nullable=False)
    monthKey: Mapped[str | None] = mapped_column("monthKey", String, nullable=True)
    lastLatencyMs: Mapped[int | None] = mapped_column("lastLatencyMs", Integer, nullable=True)
    lastFailureAt: Mapped[datetime | None] = mapped_column(
        "lastFailureAt", DateTime(timezone=True), nullable=True
    )
    breakerUntil: Mapped[datetime | None] = mapped_column(
        "breakerUntil", DateTime(timezone=True), nullable=True
    )
    failureCount: Mapped[int] = mapped_column("failureCount", Integer, default=0, nullable=False)
    metadataJson: Mapped[Any | None] = mapped_column("metadataJson", JSONB, nullable=True)
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class SiteConnection(Base):
    """SiteConnection table (`SiteConnection`)."""

    __tablename__ = "SiteConnection"
    __table_args__ = (
        Index("SiteConnection_site_idx", "site"),
        Index(
            "SiteConnection_tenant_owner_site_key",
            "tenantId",
            "ownerId",
            "site",
            unique=True,
            postgresql_where=_SCOPED_NON_QUARANTINED,
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    site: Mapped[str] = mapped_column(String, nullable=False)
    loginState: Mapped[str] = mapped_column(
        "loginState", String, default="unconfigured", nullable=False
    )
    authMode: Mapped[str] = mapped_column("authMode", String, default="none", nullable=False)
    accountLabel: Mapped[str | None] = mapped_column("accountLabel", String, nullable=True)
    providerName: Mapped[str | None] = mapped_column("providerName", String, nullable=True)
    profileName: Mapped[str | None] = mapped_column("profileName", String, nullable=True)
    lastVerifiedAt: Mapped[datetime | None] = mapped_column(
        "lastVerifiedAt", DateTime(timezone=True), nullable=True
    )
    expiresAt: Mapped[datetime | None] = mapped_column(
        "expiresAt", DateTime(timezone=True), nullable=True
    )
    lastHealthCheckAt: Mapped[datetime | None] = mapped_column(
        "lastHealthCheckAt", DateTime(timezone=True), nullable=True
    )
    lastError: Mapped[str | None] = mapped_column("lastError", Text, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class SessionVaultEntry(Base):
    """SessionVaultEntry table (`SessionVaultEntry`)."""

    __tablename__ = "SessionVaultEntry"
    __table_args__ = (
        Index(
            "SessionVaultEntry_tenant_owner_site_idx",
            "tenantId",
            "ownerId",
            "site",
            "revokedAt",
            "expiresAt",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    site: Mapped[str] = mapped_column(String, nullable=False)
    siteConnectionId: Mapped[str | None] = mapped_column("siteConnectionId", String, nullable=True)
    domainFilter: Mapped[str] = mapped_column("domainFilter", String, nullable=False)
    encryptedPayload: Mapped[str] = mapped_column("encryptedPayload", Text, nullable=False)
    iv: Mapped[str] = mapped_column(String, nullable=False)
    authTag: Mapped[str] = mapped_column("authTag", String, nullable=False)
    cookieCount: Mapped[int] = mapped_column("cookieCount", Integer, default=0, nullable=False)
    payloadBytes: Mapped[int] = mapped_column("payloadBytes", Integer, default=0, nullable=False)
    expiresAt: Mapped[datetime] = mapped_column(
        "expiresAt", DateTime(timezone=True), nullable=False
    )
    revokedAt: Mapped[datetime | None] = mapped_column(
        "revokedAt", DateTime(timezone=True), nullable=True
    )
    lastUsedAt: Mapped[datetime | None] = mapped_column(
        "lastUsedAt", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class ProviderSecret(Base):
    """AES-256-GCM encrypted API key vault managed from Settings.

    Ownership invariant:
    - Account-scoped keys carry non-null `(tenantId, ownerId)` and `isGlobalFallback=False`.
    - Explicit operator global fallbacks carry `ownerId IS NULL` and `isGlobalFallback=True`.
    - Quarantined legacy rows carry `ownerId IS NULL`, `isGlobalFallback=False`, and
      a non-null `quarantineReason`.
    """

    __tablename__ = "ProviderSecret"
    __table_args__ = (
        Index("ProviderSecret_category_idx", "category"),
        Index(
            "ProviderSecret_tenant_owner_keyName_key",
            "tenantId",
            "ownerId",
            "keyName",
            unique=True,
            postgresql_where=_SCOPED_NON_QUARANTINED,
        ),
        Index(
            "ProviderSecret_global_fallback_keyName_key",
            "keyName",
            unique=True,
            postgresql_where=text(
                '"ownerId" IS NULL AND "isGlobalFallback" = true AND "quarantineReason" IS NULL'
            ),
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    isGlobalFallback: Mapped[bool] = mapped_column(
        "isGlobalFallback", Boolean, default=False, nullable=False
    )
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    keyName: Mapped[str] = mapped_column("keyName", String, nullable=False)
    category: Mapped[str] = mapped_column(String, nullable=False)
    label: Mapped[str] = mapped_column(String, nullable=False)
    encryptedValue: Mapped[str] = mapped_column("encryptedValue", Text, nullable=False)
    iv: Mapped[str] = mapped_column(String, nullable=False)
    authTag: Mapped[str] = mapped_column("authTag", String, nullable=False)
    lastFour: Mapped[str] = mapped_column("lastFour", String, nullable=False)
    isActive: Mapped[bool] = mapped_column("isActive", Boolean, default=True, nullable=False)
    lastTestedAt: Mapped[datetime | None] = mapped_column(
        "lastTestedAt", DateTime(timezone=True), nullable=True
    )
    lastTestStatus: Mapped[str | None] = mapped_column("lastTestStatus", String, nullable=True)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class GoogleOAuthCredential(Base):
    """Encrypted Google Workspace OAuth tokens scoped per account & Google `sub`."""

    __tablename__ = "GoogleOAuthCredential"
    __table_args__ = (
        Index(
            "GoogleOAuthCredential_tenant_owner_status_idx",
            "tenantId",
            "ownerId",
            "accountStatus",
        ),
        Index(
            "GoogleOAuthCredential_tenant_owner_provider_key",
            "tenantId",
            "ownerId",
            "providerAccountId",
            unique=True,
            postgresql_where=text(
                '"tenantId" IS NOT NULL AND "ownerId" IS NOT NULL '
                'AND "providerAccountId" IS NOT NULL AND "quarantineReason" IS NULL'
            ),
        ),
        Index(
            "GoogleOAuthCredential_tenant_owner_email_key",
            "tenantId",
            "ownerId",
            text('lower("email")'),
            unique=True,
            postgresql_where=_SCOPED_NON_QUARANTINED,
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    providerAccountId: Mapped[str | None] = mapped_column(
        "providerAccountId", String, nullable=True
    )
    accountStatus: Mapped[str] = mapped_column(
        "accountStatus", String, default="active", nullable=False
    )
    lastCapabilityCheckAt: Mapped[datetime | None] = mapped_column(
        "lastCapabilityCheckAt", DateTime(timezone=True), nullable=True
    )
    capabilitySnapshotJson: Mapped[dict[str, Any] | None] = mapped_column(
        "capabilitySnapshotJson", JSONB, nullable=True
    )
    reconnectReason: Mapped[str | None] = mapped_column("reconnectReason", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    email: Mapped[str] = mapped_column(String, nullable=False)
    scopes: Mapped[list[str]] = mapped_column(ARRAY(String), default=list, nullable=False)
    encryptedAccessToken: Mapped[str] = mapped_column("encryptedAccessToken", Text, nullable=False)
    accessIv: Mapped[str] = mapped_column("accessIv", String, nullable=False)
    accessTag: Mapped[str] = mapped_column("accessTag", String, nullable=False)
    encryptedRefreshToken: Mapped[str | None] = mapped_column(
        "encryptedRefreshToken", Text, nullable=True
    )
    refreshIv: Mapped[str | None] = mapped_column("refreshIv", String, nullable=True)
    refreshTag: Mapped[str | None] = mapped_column("refreshTag", String, nullable=True)
    expiresAt: Mapped[datetime | None] = mapped_column(
        "expiresAt", DateTime(timezone=True), nullable=True
    )
    gmailHistoryId: Mapped[str | None] = mapped_column("gmailHistoryId", String, nullable=True)
    lastGmailSyncAt: Mapped[datetime | None] = mapped_column(
        "lastGmailSyncAt", DateTime(timezone=True), nullable=True
    )
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class GmailTriageItem(Base):
    """Metadata-only Gmail triage item scoped to an account & Google credential."""

    __tablename__ = "GmailTriageItem"
    __table_args__ = (
        Index(
            "GmailTriageItem_tenant_owner_cred_idx",
            "tenantId",
            "ownerId",
            "googleCredentialId",
            "receivedAt",
        ),
        Index(
            "GmailTriageItem_scope_cred_msg_key",
            "tenantId",
            "ownerId",
            "googleCredentialId",
            "gmailMessageId",
            unique=True,
            postgresql_where=text(
                '"tenantId" IS NOT NULL AND "ownerId" IS NOT NULL '
                'AND "googleCredentialId" IS NOT NULL AND "quarantineReason" IS NULL'
            ),
        ),
        Index(
            "GmailTriageItem_scope_msg_nocred_key",
            "tenantId",
            "ownerId",
            "gmailMessageId",
            unique=True,
            postgresql_where=text(
                '"tenantId" IS NOT NULL AND "ownerId" IS NOT NULL '
                'AND "googleCredentialId" IS NULL AND "quarantineReason" IS NULL'
            ),
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    googleCredentialId: Mapped[str | None] = mapped_column(
        "googleCredentialId",
        String,
        ForeignKey("GoogleOAuthCredential.id", ondelete="SET NULL"),
        nullable=True,
    )
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    gmailMessageId: Mapped[str] = mapped_column("gmailMessageId", String, nullable=False)
    threadId: Mapped[str | None] = mapped_column("threadId", String, nullable=True)
    sender: Mapped[str] = mapped_column(String, nullable=False)
    subject: Mapped[str] = mapped_column(String, nullable=False)
    snippet: Mapped[str | None] = mapped_column(Text, nullable=True)
    receivedAt: Mapped[datetime] = mapped_column(
        "receivedAt", DateTime(timezone=True), nullable=False
    )
    urgency: Mapped[str] = mapped_column(String, default="fyi", nullable=False)
    requiresAttention: Mapped[bool] = mapped_column(
        "requiresAttention", Boolean, default=False, nullable=False
    )
    aiSummary: Mapped[str | None] = mapped_column("aiSummary", Text, nullable=True)
    suggestedAction: Mapped[str | None] = mapped_column("suggestedAction", Text, nullable=True)
    proposalId: Mapped[str | None] = mapped_column("proposalId", String, nullable=True)
    status: Mapped[str] = mapped_column(String, default="unread", nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class CandidateApplyProfile(Base):
    """Account-scoped candidate profile used by Job Applier browser automation."""

    __tablename__ = "CandidateApplyProfile"
    __table_args__ = (
        Index(
            "CandidateApplyProfile_tenant_owner_key",
            "tenantId",
            "ownerId",
            unique=True,
            postgresql_where=_SCOPED_NON_QUARANTINED,
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    fullName: Mapped[str] = mapped_column("fullName", String, default="", nullable=False)
    email: Mapped[str] = mapped_column(String, default="", nullable=False)
    phone: Mapped[str] = mapped_column(String, default="", nullable=False)
    location: Mapped[str] = mapped_column(String, default="", nullable=False)
    linkedinUrl: Mapped[str | None] = mapped_column("linkedinUrl", String, nullable=True)
    githubUrl: Mapped[str | None] = mapped_column("githubUrl", String, nullable=True)
    portfolioUrl: Mapped[str | None] = mapped_column("portfolioUrl", String, nullable=True)
    yearsExperience: Mapped[int | None] = mapped_column("yearsExperience", Integer, nullable=True)
    currentTitle: Mapped[str | None] = mapped_column("currentTitle", String, nullable=True)
    noticePeriod: Mapped[str | None] = mapped_column("noticePeriod", String, nullable=True)
    expectedSalary: Mapped[str | None] = mapped_column("expectedSalary", String, nullable=True)
    workAuthorization: Mapped[str | None] = mapped_column(
        "workAuthorization", String, nullable=True
    )
    targetRoles: Mapped[list[str]] = mapped_column(
        "targetRoles", ARRAY(String), default=list, nullable=False
    )
    preferredLocations: Mapped[list[str]] = mapped_column(
        "preferredLocations", ARRAY(String), default=list, nullable=False
    )
    workModes: Mapped[list[str]] = mapped_column(
        "workModes",
        ARRAY(String),
        default=lambda: ["remote", "hybrid", "onsite"],
        nullable=False,
    )
    skills: Mapped[list[str]] = mapped_column(ARRAY(String), default=list, nullable=False)
    targetSalaryMin: Mapped[int | None] = mapped_column("targetSalaryMin", Integer, nullable=True)
    targetSalaryCurrency: Mapped[str] = mapped_column(
        "targetSalaryCurrency", String, default="INR", nullable=False
    )
    customAnswersJson: Mapped[Any | None] = mapped_column("customAnswersJson", JSONB, nullable=True)
    version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )


class JobApplication(Base):
    """Tracked job discovery, draft answers, approval, and follow-up pipeline."""

    __tablename__ = "JobApplication"
    __table_args__ = (
        Index(
            "JobApplication_tenant_owner_dedupeHash_key",
            "tenantId",
            "ownerId",
            "dedupeHash",
            unique=True,
            postgresql_where=_SCOPED_NON_QUARANTINED,
        ),
        Index(
            "JobApplication_tenant_owner_status_idx",
            "tenantId",
            "ownerId",
            "status",
            "updatedAt",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    tenantId: Mapped[str | None] = mapped_column("tenantId", String, nullable=True)
    ownerId: Mapped[str | None] = mapped_column("ownerId", String, nullable=True)
    quarantineReason: Mapped[str | None] = mapped_column("quarantineReason", String, nullable=True)
    company: Mapped[str] = mapped_column(String, nullable=False)
    role: Mapped[str] = mapped_column(String, nullable=False)
    source: Mapped[str] = mapped_column(String, default="discovery", nullable=False)
    jobUrl: Mapped[str | None] = mapped_column("jobUrl", String, nullable=True)
    canonicalUrl: Mapped[str | None] = mapped_column("canonicalUrl", String, nullable=True)
    dedupeHash: Mapped[str] = mapped_column("dedupeHash", String, nullable=False)
    location: Mapped[str | None] = mapped_column(String, nullable=True)
    workMode: Mapped[str | None] = mapped_column("workMode", String, nullable=True)
    salaryRange: Mapped[str | None] = mapped_column("salaryRange", String, nullable=True)
    postingDate: Mapped[datetime | None] = mapped_column(
        "postingDate", DateTime(timezone=True), nullable=True
    )
    lastCheckedAt: Mapped[datetime | None] = mapped_column(
        "lastCheckedAt", DateTime(timezone=True), nullable=True
    )
    salaryStatus: Mapped[str | None] = mapped_column("salaryStatus", String, nullable=True)
    monthlyMinInr: Mapped[int | None] = mapped_column("monthlyMinInr", Integer, nullable=True)
    annualMinInr: Mapped[int | None] = mapped_column("annualMinInr", Integer, nullable=True)
    matchScore: Mapped[int] = mapped_column("matchScore", Integer, default=0, nullable=False)
    matchReasonsJson: Mapped[Any] = mapped_column(
        "matchReasonsJson", JSONB, default=list, nullable=False
    )
    descriptionSnippet: Mapped[str | None] = mapped_column(
        "descriptionSnippet", Text, nullable=True
    )
    draftAnswersJson: Mapped[Any | None] = mapped_column("draftAnswersJson", JSONB, nullable=True)
    coverNote: Mapped[str | None] = mapped_column("coverNote", Text, nullable=True)
    resumeVersion: Mapped[int | None] = mapped_column("resumeVersion", Integer, nullable=True)
    status: Mapped[str] = mapped_column(String, default="discovered", nullable=False)
    browserSessionId: Mapped[str | None] = mapped_column("browserSessionId", String, nullable=True)
    proposalId: Mapped[str | None] = mapped_column("proposalId", String, nullable=True)
    appliedAt: Mapped[datetime | None] = mapped_column(
        "appliedAt", DateTime(timezone=True), nullable=True
    )
    followUpAt: Mapped[datetime | None] = mapped_column(
        "followUpAt", DateTime(timezone=True), nullable=True
    )
    lastFollowUpNotifiedAt: Mapped[datetime | None] = mapped_column(
        "lastFollowUpNotifiedAt", DateTime(timezone=True), nullable=True
    )
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    historyJson: Mapped[Any] = mapped_column("historyJson", JSONB, default=list, nullable=False)
    createdAt: Mapped[datetime] = mapped_column(
        "createdAt", DateTime(timezone=True), default=utc_now, nullable=False
    )
    updatedAt: Mapped[datetime] = mapped_column(
        "updatedAt", DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )
